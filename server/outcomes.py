"""Delivery history, read-only sent-folder verification, and retry protection."""

import imaplib
import json
import re
from email import policy
from email.parser import BytesHeaderParser
from email.utils import parseaddr

from fastapi import APIRouter, HTTPException

from . import oauth
from .store import check, db, get, now

router = APIRouter()


def exclude_previous(c, d, envelope):
    key = d.get("retryOf")
    visited = set()
    while key:
        check(key not in visited, "投递历史异常", 409)
        visited.add(key)
        row = c.execute(
            """select results,json_extract(payload,'$.retryOf') from receipt
           join deliveries on deliveries.id=receipt.intent where intent=?""",
            (key,),
        ).fetchone()
        check(row, "找不到原始投递结果", 409)
        accepted = {
            r["address"].casefold() for r in json.loads(row[0]) if r["accepted"]
        }
        check(not accepted.intersection(envelope), "包含已经接受的地址，请先移除", 409)
        key = row[1]


def report(people, rejected):
    result = []
    for person in people:
        code = rejected[person][0] if person in rejected else 250
        result.append(
            {
                "address": person,
                "accepted": person not in rejected,
                "code": code,
                "reason": "accepted"
                if person not in rejected
                else "temporary"
                if 400 <= code < 500
                else "permanent"
                if 500 <= code < 600
                else "other",
            }
        )
    return result


def match(d, mid, author):
    return bool(
        d.get("wireId")
        and mid == d["wireId"]
        and author
        and author.casefold()
        == (d.get("senderAlias") or d.get("wireFrom", "")).casefold()
    )


def found_copy(c, account, mid):
    m = get(c, mid, "mail")
    if not m.get("messageId"):
        return
    for row in c.execute(
        """select id,payload from deliveries where state='unknown'
        and json_extract(payload,'$.account')=? and json_extract(payload,'$.wireId')=?""",
        (account, m["messageId"]),
    ).fetchall():
        data = json.loads(row["payload"])
        if match(data, m["messageId"], m["address"]):
            data["sentEvidence"] = {"at": now(), "mail": mid, "found": True}
            c.execute(
                "update deliveries set payload=? where id=?",
                (json.dumps(data), row["id"]),
            )


def lookup(conn, folder, d):
    wire = '"' + folder.replace("\\", "\\\\").replace('"', '\\"') + '"'
    ok, _ = conn.select(wire, readonly=True)
    check(ok == "OK", "已发送目录不可读，请检查目录映射", 409)
    mid = d.get("wireId", "")
    check(re.fullmatch(r"<[A-Za-z0-9._+@-]+>", mid), "请手动核对邮件编号", 409)
    ok, rows = conn.uid("search", None, "HEADER", "Message-ID", '"' + mid + '"')
    check(
        ok == "OK" and rows and isinstance(rows[0], bytes), "查询失败，请稍后核对", 409
    )
    for uid in rows[0].split()[:10]:
        ok, parts = conn.uid(
            "fetch", uid.decode("ascii"), "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID FROM)])"
        )
        check(ok == "OK", "暂时无法读取已发邮件头", 409)
        raw = next((x[1] for x in parts if isinstance(x, tuple)), None)
        check(raw, "请手动核对已发邮件", 409)
        headers = BytesHeaderParser(policy=policy.default).parsebytes(raw)
        if match(
            d,
            str(headers.get("Message-ID", "")),
            parseaddr(str(headers.get("From", "")))[1],
        ):
            return True
    return False


@router.post("/send-intents/{key}/verify")
def verify(key: str):
    from . import mail

    with db() as c:
        row = c.execute(
            "select payload from deliveries where id=? and state='unknown'", (key,)
        ).fetchone()
        check(row, "该投递已经处理", 409)
        d = json.loads(row[0])
        a = get(c, d["account"], "account")
        folder = a.get("mapping", {}).get("sent")
        check(
            folder and not a.get("disabled") and not a.get("paused"),
            "请在邮箱设置中启用已发送目录并恢复收信",
            409,
        )
        d.setdefault("wireFrom", a["address"])
    try:
        with mail.imap(a, oauth.credential(a)) as conn:
            found = lookup(conn, folder, d)
    except (imaplib.IMAP4.error, OSError, EOFError, ValueError):
        raise HTTPException(503, "未能核对服务商已发送目录，请稍后再试") from None
    with db(True) as c:
        current = c.execute(
            "select payload from deliveries where id=? and state='unknown'", (key,)
        ).fetchone()
        check(current, "投递状态已变化，请刷新", 409)
        data = json.loads(current[0])
        check(
            get(c, a["id"], "account")["rev"] == a["rev"],
            "账号状态已变化，请刷新后重试",
            409,
        )
        if not data.get("sentEvidence", {}).get("found"):
            data["sentEvidence"] = {"at": now(), "found": found}
            c.execute(
                "update deliveries set payload=? where id=?", (json.dumps(data), key)
            )
        return data["sentEvidence"]
