"""A small, read-only snapshot and explicit draft publication for the native reader."""

import re

from fastapi import APIRouter

from .store import check, db, decode, find, get, items, now, save
from .sync import generation

router = APIRouter()
TEXT = ("account", "subject", "to", "body")


def select(row, fields):
    return {k: row[k] for k in ("id", "rev", "updated", *fields) if k in row}


@router.get("/desktop/snapshot")
def snapshot():
    with db() as c:
        c.execute("begin")
        accounts = {a["id"]: a for a in items(c, "account") if not a.get("disabled")}
        mail = []
        for row in c.execute("""select m.* from records m join records a on a.id=json_extract(m.doc,'$.account') and a.kind='account'
            where m.kind='mail' and not m.deleted and not a.deleted and not coalesce(json_extract(a.doc,'$.disabled'),0)
            and json_extract(m.doc,'$.box') in ('inbox','archive') order by json_extract(m.doc,'$.date') desc,m.id limit 300"""):
            m = decode(row)
            mail.append(
                dict(
                    select(
                        m,
                        (
                            "account",
                            "subject",
                            "sender",
                            "address",
                            "date",
                            "seen",
                            "box",
                        ),
                    ),
                    body=m["body"][:30000],
                    partial=len(m["body"]) > 30000,
                    attachments=[f["name"] for f in m["files"]],
                )
            )
        events = [
            select(
                e, ("title", "start", "end", "place", "allDay", "startDay", "endDay")
            )
            for e in items(c, "event")
            if not e.get("cancelled")
            and e.get("attendance") != "DECLINED"
            and e.get("account", "local") in accounts
            and e.get("end", 0) > now()
        ]
        tasks = [
            select(t, ("title", "due", "person"))
            for t in items(c, "task")
            if not t.get("done")
        ]
        drafts = [
            dict(
                select(d, TEXT),
                editable=bool(
                    d.get("desktopText")
                    and not any(
                        d.get(k)
                        for k in (
                            "files",
                            "cc",
                            "bcc",
                            "source",
                            "schedule",
                            "rich",
                            "expense",
                            "citations",
                        )
                    )
                ),
                attachments=[f["name"] for f in d.get("files", [])],
            )
            for d in items(c, "draft")
            if d.get("account") in accounts
            and not d.get("locked")
            and not d.get("rsvp")
        ]
        return {
            "epoch": generation(c),
            "asof": now(),
            "accounts": [select(a, ("address", "canSend")) for a in accounts.values()],
            "mail": mail,
            "event": sorted(events, key=lambda e: e["start"])[:300],
            "task": tasks[:300],
            "draft": drafts[:300],
        }


@router.put("/desktop/drafts/{id}")
def publish(id: str, d: dict):
    check(re.fullmatch("desk-[a-f0-9]{32}", id), "无效桌面草稿")
    check(
        all(isinstance(d.get(k), str) for k in TEXT) and type(d.get("rev")) is int,
        "请核对草稿字段",
    )
    check(
        len(d["body"]) <= 120000
        and len(d["subject"]) <= 500
        and len(d["to"]) <= 2000
        and not re.search(r"[\r\n]", d["to"] + d["subject"]),
        "标题、地址或正文超出限制",
    )
    with db(True) as c:
        check(generation(c) == d.get("epoch"), "服务已恢复或切换，请另存副本", 409)
        a = get(c, d["account"], "account")
        check(not a.get("disabled") and a.get("canSend"), "邮箱不可用", 409)
        old = find(c, id, "draft")
        if old:
            check(
                old.get("desktopText")
                and old["account"] == a["id"]
                and not any(
                    old.get(k)
                    for k in (
                        "locked",
                        "files",
                        "cc",
                        "bcc",
                        "source",
                        "schedule",
                        "rich",
                        "expense",
                        "citations",
                        "rsvp",
                    )
                ),
                "草稿已变更，请另存副本",
                409,
            )
            if all(old[k] == d[k] for k in TEXT):
                return select(old, TEXT)
        base = old or {
            "id": id,
            "files": [],
            "bcc": "",
            "cc": "",
            "desktopText": True,
            "signature": a.get("signature", ""),
        }
        saved = save(c, "draft", dict(base, rev=d["rev"], **{k: d[k] for k in TEXT}))
        return select(saved, TEXT)
