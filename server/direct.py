"""An explicitly paired Android device may take over one account's send queue."""

import base64
import json
from email import policy

from fastapi import APIRouter, Request

from . import followup, mail, threads
from .store import check, db, get, log, now, save

router = APIRouter()


@router.post("/direct/{account}/transfer")
def transfer(account: str, d: dict, request: Request):
    device = getattr(request.state, "device", None)
    with db(True) as c:
        a = get(c, account, "account")
        check(
            d.get("confirmed") is True and d.get("rev") == a["rev"],
            "账号状态已变化，请重新确认",
            409,
        )
        check(a["id"] != "local" and not a.get("oauth"), "仅支持普通远程邮箱")
        check(
            not c.execute(
                "select 1 from deliveries where state in ('hold','sending','unknown') and json_extract(payload,'$.account')=?",
                (account,),
            ).fetchone(),
            "尚有待发或结果未知的投递，请先核对发件箱",
            409,
        )
        if d.get("take") is True:
            check(
                device
                and a.get("canSend")
                and not a.get("disabled")
                and not a.get("directOwner"),
                "请从已配对设备申请独占发送权",
                409,
            )
            a["directOwner"] = device
        else:
            check(d.get("take") is False and a.get("directOwner"), "未启用直连")
            a["directOwner"] = ""
        log(c, "发送权已切换至" + ("配对设备" if a["directOwner"] else "NAS"))
        return save(c, "account", a)


def owned(c, key, device, state):
    row = c.execute("select * from deliveries where id=?", (key,)).fetchone()
    check(
        row and row["state"] == state and row["due"] <= now(), "尚未到期或已经处理", 409
    )
    d = json.loads(row["payload"])
    a = get(c, d["account"], "account")
    check(
        device and device == d.get("directOwner") == a.get("directOwner"),
        "请在指定设备上处理",
        403,
    )
    return row, d, a


@router.post("/direct/{key}/claim")
def claim(key: str, request: Request, options: dict | None = None):
    with db(True) as c:
        _, d, a = owned(c, key, getattr(request.state, "device", None), "hold")
        check(
            a.get("canSend") and not a.get("disabled") and not a.get("oauth"),
            "请先撤销并重新连接",
            409,
        )
        check(
            mail.verified_sources(c, d)
            and d["senderProfile"]
            == [a.get(k) for k in ("alias", "displayName", "replyAddress")]
            and (
                not d.get("source")
                or threads.context(c, d["source"])["version"] == d.get("contextVersion")
            ),
            "身份或往来已变化，请撤销并核对",
            409,
        )
        msg, people = mail.message(c, a, d)
        raw = msg.as_bytes(policy=policy.SMTP)
        check(len(raw) <= 8 * 1024**2, "直连邮件过大，请撤销后交还 NAS 发送")
        d["claimedAt"] = now()
        if (options or {}).get("reserve") is True:
            check(
                not d.get("expense")
                and not d.get("citations")
                and not d.get("source")
                and not d.get("files"),
                "离线直发只支持独立文本邮件",
            )
            d["offlineUntil"] = d["claimedAt"] + 12 * 3600000
        d["claimedRaw"] = mail.blob(c, raw, "direct.eml")["hash"]
        d["claimedPeople"] = people
        c.execute(
            "update deliveries set state='unknown',result='设备已领取，等待确认',payload=? where id=?",
            (json.dumps(d), key),
        )
        return {
            "offlineUntil": d.get("offlineUntil", 0),
            "claimedAt": d["claimedAt"],
            "address": a["address"],
            "host": a["smtp"],
            "port": a["smtpPort"],
            "people": people,
            "mime": base64.b64encode(raw).decode(),
        }


@router.post("/direct/{key}/receipt")
def receipt(key: str, result: dict, request: Request):
    with db(True) as c:
        _, d, a = owned(c, key, getattr(request.state, "device", None), "unknown")
        check(d.get("claimedAt"), "设备未领取", 409)
        outcome = result.get("outcome")
        check(outcome in ("accepted", "failed", "unknown"), "无效结果")
        if outcome == "unknown":
            return {"state": "unknown"}
        draft = get(c, d["id"], "draft")
        if outcome == "accepted":
            people = d["claimedPeople"]
            unchanged = d.get("source") and threads.context(c, d["source"])[
                "version"
            ] == d.get("contextVersion")
            mid = mail.ingest(
                c, mail.read(c, d["claimedRaw"]), a["id"], "sent", True, d.get("source")
            )
            if unchanged:
                save(c, "mail", dict(get(c, d["source"], "mail"), done=True))
            c.execute(
                "insert into receipt values(?,?,null)",
                (
                    key,
                    json.dumps(
                        [{"address": x, "accepted": True, "code": 250} for x in people]
                    ),
                ),
            )
            followup.start(c, d, mid, people)
        save(c, "draft", dict(draft, locked=None), outcome == "accepted")
        c.execute(
            "update deliveries set state=?,result=? where id=?",
            (
                outcome,
                "设备 SMTP 已接受"
                if outcome == "accepted"
                else "设备未提交，已恢复草稿",
                key,
            ),
        )
        return {"state": outcome}
