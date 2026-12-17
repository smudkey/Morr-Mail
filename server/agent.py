"""Rule-based actions over the user's local archive. Model text never invokes actions."""

import hashlib
import json
import re

from fastapi import APIRouter

from .store import check, db, decode, find, get, now, save, uid
from .sync import generation

router = APIRouter()
SUB = re.compile(
    r"newsletter|unsubscribe|mailing list|订阅|退订|每日精选|每周精选|电子报|周报订阅|邮件简报",
    re.IGNORECASE,
)
IMPORTANT = re.compile(
    r"航班|改期|变更|取消|截止|紧急|到期|待办|付款|续费|请确认|请回复|验证码|异常登录|安全警告|发票|退款|deadline|urgent|flight|reschedul|cancelled|invoice|payment|action required",
    re.IGNORECASE,
)


def messages(c, filters, inbox=False, *, sender=""):
    terms = [
        "kind='mail'",
        "not deleted",
        "json_extract(doc,'$.box')='inbox'"
        if inbox
        else "json_extract(doc,'$.box') not in ('trash','remoteDraft','sent')",
    ]
    args = []
    if sender and sender.isascii():
        terms.append(
            "instr(lower(json_extract(doc,'$.sender')||' '||json_extract(doc,'$.address')),?)>0"
        )
        args.append(sender)
    for field, k, op in [
        ("account", "account", "="),
        ("date", "after", ">="),
        ("date", "before", "<"),
    ]:
        v = filters.get(k)
        if v:
            check(
                isinstance(v, str) if field == "account" else type(v) is int,
                "筛选条件无效",
            )
            terms.append(f"json_extract(doc,'$.{field}'){op}?")
            args.append(v)
    sql = (
        "select * from records where "
        + " and ".join(terms)
        + " order by json_extract(doc,'$.date') desc,id"
    )
    for r in c.execute(sql, args):
        yield decode(r)


def card(m):
    return {
        k: m[k]
        for k in ("id", "rev", "account", "sender", "address", "subject", "date")
    }


def protected(c):
    sources = set()
    for r in c.execute(
        """select json_extract(doc,'$.source') from records where not deleted and
      ((kind='task' and not coalesce(json_extract(doc,'$.done'),0)) or kind='draft'
       or (kind='event' and not coalesce(json_extract(doc,'$.cancelled'),0) and json_extract(doc,'$.end')>?))""",
        (now(),),
    ):
        if r[0]:
            sources.add(r[0])
    groups = {
        r[0]
        for source in sources
        for r in c.execute("select group_id from conversation where mid=?", (source,))
    }
    return sources | {
        r[0]
        for group in groups
        for r in c.execute("select mid from conversation where group_id=?", (group,))
    }


def exception(m, holds):
    reasons = []
    if m.get("star"):
        reasons.append("已加星标")
    if m["id"] in holds:
        reasons.append("关联跟进、草稿或会议")
    if m.get("snooze", 0) > now():
        reasons.append("已设稍后提醒")
    if m.get("priority", 0) > 0:
        reasons.append("重要邮件")
    match = IMPORTANT.search(m["subject"] + "\n" + m["body"])
    if match:
        reasons.append("含时间或交易信息：" + match[0])
    return "；".join(reasons)


UNDO_MS = 7 * 86400000


def archive_log(c, result, title):
    save(c, "activity", {"title": title, "source": result["id"], "archivePlan": True})


def manual(c, changes):
    rows = [
        dict(card(m), original=old["box"])
        for old, m in changes
        if old["box"] != "archive" and m["box"] == "archive"
    ]
    if not rows:
        return
    key = uid()
    at = now()
    payload = json.dumps({"action": "manual", "epoch": generation(c)})
    receipt = {
        "id": key,
        "selected": [x["id"] for x in rows],
        "items": rows,
        "at": at,
        "undone": False,
        "until": at + UNDO_MS,
        "manual": True,
    }
    c.execute(
        "insert into agent_plans(id,digest,expires,payload,result) values(?,?,?,?,?)",
        (key, uid(), at, payload, json.dumps(receipt)),
    )
    archive_log(c, receipt, f"手动归档 · {len(rows)} 封")


@router.post("/agent/plans")
def preview(d: dict):
    check(d.get("action") == "archive_subscriptions", "指令不在可执行范围")
    targets = []
    excluded = []
    more = False
    n = 0
    with db(True) as c:
        holds = protected(c)
        for m in messages(c, d, True):
            match = SUB.search(m["subject"] + "\n" + m["body"])
            if not (match or m.get("mailingList")):
                continue
            n += 1
            why = exception(m, holds)
            if why:
                if len(excluded) < 200:
                    excluded.append(dict(card(m), reason=why))
            elif len(targets) < 200:
                targets.append(
                    dict(
                        card(m),
                        reason="订阅标记："
                        + (match[0] if match else "List-Unsubscribe"),
                    )
                )
            else:
                more = True
        plan = uid()
        epoch = generation(c)
        payload = {"action": d["action"], "targets": targets, "epoch": epoch}
        encoded = json.dumps(payload, ensure_ascii=False)
        digest = hashlib.sha256(encoded.encode()).hexdigest()
        expires = now() + 300000
        c.execute(
            "delete from agent_plans where expires<? and result is null", (now(),)
        )
        if targets:
            c.execute(
                "insert into agent_plans(id,digest,expires,payload) values(?,?,?,?)",
                (plan, digest, expires, encoded),
            )
        return {
            "id": plan,
            "digest": digest,
            "expires": expires,
            "targets": targets,
            "excluded": excluded,
            "matched": n,
            "more": more,
        }


@router.post("/agent/plans/{id}/cancel")
def cancel(id: str):
    with db(True) as c:
        c.execute("delete from agent_plans where id=? and result is null", (id,))
    return {"ok": True}


def plan_record(c, id):
    row = c.execute("select * from agent_plans where id=?", (id,)).fetchone()
    check(row, "计划已取消或过期，请重新预览", 410)
    payload = json.loads(row["payload"])
    check(payload["epoch"] == generation(c), "NAS 已恢复，请重新预览", 409)
    return row, payload


@router.post("/agent/plans/{id}/confirm")
def confirm(id: str, d: dict):
    check(d.get("approve") is True, "请先确认操作")
    selected = d.get("selected", [])
    check(
        isinstance(selected, list)
        and selected
        and all(isinstance(k, str) for k in selected),
        "请勾选目标",
    )
    with db(True) as c:
        row, payload = plan_record(c, id)
        check(row["digest"] == d.get("digest"), "预览不一致，请刷新", 409)
        if row["result"]:
            result = json.loads(row["result"])
            check(
                sorted(selected) == sorted(result["selected"]),
                "计划已按其他选择执行",
                409,
            )
            return result
        check(row["expires"] > now(), "计划已过期，请重新预览", 410)
        targets = {x["id"]: x for x in payload["targets"]}
        check(
            len(selected) == len(set(selected)) and set(selected) <= targets.keys(),
            "选中范围超出预览",
            409,
        )
        holds = protected(c)
        changes = []
        for key in selected:
            m = get(c, key, "mail")
            check(
                m["box"] == "inbox"
                and m["rev"] == targets[key]["rev"]
                and not exception(m, holds),
                "部分目标已变化，本批未执行，请重新预览",
                409,
            )
            changes.append(m)
        done = []
        for m in changes:
            updated = save(c, "mail", dict(m, box="archive"))
            done.append(card(updated))
        result = {
            "id": id,
            "selected": selected,
            "items": done,
            "at": now(),
            "undone": False,
            "until": now() + UNDO_MS,
        }
        c.execute(
            "update agent_plans set result=? where id=?", (json.dumps(result), id)
        )
        archive_log(c, result, f"已归档 {len(done)} 封订阅邮件")
        return result


@router.get("/agent/history")
def history(plan: str = ""):
    with db() as c:
        if plan:
            row, _ = plan_record(c, plan)
            check(row["result"], "计划尚未执行", 409)
            return [json.loads(row["result"])]
        epoch = generation(c)
        return [
            json.loads(r[0])
            for r in c.execute(
                """select result from agent_plans
         where result is not null and json_extract(payload,'$.epoch')=? order by json_extract(result,'$.at') desc limit 20""",
                (epoch,),
            )
        ]


@router.post("/agent/plans/{id}/undo")
def undo(id: str):
    with db(True) as c:
        row, _ = plan_record(c, id)
        check(row["result"], "计划尚未执行", 409)
        result = json.loads(row["result"])
        if result["undone"]:
            return result
        check(not result.get("until") or result["until"] > now(), "撤销期限已过", 410)
        for item in result["items"]:
            m = find(c, item["id"], "mail")
            if not m or m["box"] != "archive" or m["rev"] != item["rev"]:
                item["outcome"] = "已变化，跳过"
            else:
                from .rules import observe

                restored = save(c, "mail", dict(m, box=item.get("original", "inbox")))
                observe(c, restored, m)
                item["outcome"] = "已恢复"
        result["undone"] = True
        c.execute(
            "update agent_plans set result=? where id=?", (json.dumps(result), id)
        )
        count = sum(i["outcome"] == "已恢复" for i in result["items"])
        archive_log(
            c, result, f"已恢复 {count} 封邮件，跳过 {len(result['items']) - count} 封"
        )
        return result


@router.post("/agent/lookup")
def lookup(d: dict):
    who = str(d.get("sender", "")).casefold().strip()
    terms = str(d.get("keywords", "")).casefold().split()
    ext = str(d.get("ext", "")).lower()
    selected = str(d.get("senderAddress", "")).strip().casefold()
    identities = {}
    result = []
    with db() as c:
        c.execute("begin")
        for m in messages(c, d, sender=selected or who):
            if selected and m["address"].casefold() != selected:
                continue
            if who not in (m["sender"] + " " + m["address"]).casefold():
                continue
            files = " ".join(f["name"] for f in m.get("files", []))
            if ext and not any(
                f["name"].lower().endswith("." + ext) for f in m["files"]
            ):
                continue
            fields = [
                ("主题", m["subject"]),
                ("附件", files),
                ("发件人", m["sender"] + " " + m["address"]),
                ("正文", m["body"]),
                ("摘要", m.get("summary", "")),
                ("备注", m.get("note", "")),
            ]
            if not all(any(t in text.casefold() for _, text in fields) for t in terms):
                continue
            if who and not selected:
                identity = m["address"].casefold()
                if identity:
                    identities.setdefault(
                        identity, {"name": m["sender"], "address": m["address"]}
                    )
                if len(identities) > 30:
                    break
                if len(result) > 100 or len(identities) > 1:
                    continue
            evidence = []
            for field, text in fields:
                for t in terms:
                    i = text.casefold().find(t)
                    if i >= 0:
                        evidence.append(field + "：" + text[max(0, i - 18) : i + 65])
                        break
                if evidence:
                    break
            result.append(
                dict(
                    card(m),
                    evidence=evidence[0] if evidence else files[:90] or m["body"][:80],
                )
            )
            if len(result) > 100 and (not who or selected):
                break
    return {
        "items": [] if len(identities) > 1 else result[:100],
        "more": len(result) > 100,
        "people": list(identities.values())[:30] if len(identities) > 1 else [],
        "morePeople": len(identities) > 30,
    }
