"""Save reviewed replies together. No delivery intent is created."""

import re

from fastapi import APIRouter

from . import mail, threads
from .store import check, db, get, items, save

router = APIRouter()


@router.post("/drafts/replies")
def create_replies(request: dict):
    batch = request.get("items")
    cursor = request.get("cursor")
    check(
        isinstance(batch, list)
        and 1 <= len(batch) <= 10
        and type(cursor) is int
        and cursor >= 0,
        "请选择 1 至 10 封原信",
    )
    with db(True) as c:
        check(cursor <= threads.cursor(c), "邮箱已变化，请刷新", 409)
        own = {
            a.get(field, "").casefold()
            for a in items(c, "account")
            for field in ("address", "alias", "replyAddress")
            if a.get(field)
        }
        linked = {d.get("source") for d in items(c, "draft")}
        saved = []
        for entry in batch:
            check(
                isinstance(entry, dict) and isinstance(entry.get("source"), str),
                "缺少原信",
            )
            source = get(c, entry["source"], "mail")
            mid = source["id"]
            check(mid not in linked, "已有回复草稿，请取消勾选对应邮件后继续", 409)
            linked.add(mid)
            check(
                source["rev"] == entry.get("rev")
                and source["box"] in ("archive", "inbox"),
                "原信已变化，请重新核对",
                409,
            )
            account = get(c, source["account"], "account")
            check(
                not account.get("disabled") and account.get("canSend"),
                "账号已停用或只读",
                409,
            )
            recipients = list(
                dict.fromkeys(
                    x.casefold()
                    for x in (source.get("replyTo") or [source.get("address", "")])
                    if x and x.casefold() not in own
                )
            )
            to = ", ".join(recipients)
            check(
                to and mail.addresses(to) and to == entry.get("to"),
                "收件人已变化，请核对回复对象",
                409,
            )
            ctx = threads.context(c, mid)
            check(
                all(m["seq"] <= cursor for m in ctx["items"]),
                "会话有新回复，请重新核对",
                409,
            )
            text = entry.get("body")
            check(
                isinstance(text, str) and text.strip() and len(text) <= 64000,
                "请填写回复正文，单封最多 64000 字",
            )
            subject = "回复：" + re.sub(
                r"^(回复：|Re:\s*)+", "", source["subject"], flags=re.IGNORECASE
            )
            check(not re.search(r"[\r\n]", subject + to), "地址或主题包含换行")
            draft = save(
                c,
                "draft",
                {
                    "source": mid,
                    "sourceRev": source["rev"],
                    "account": account["id"],
                    "subject": subject,
                    "to": to,
                    "cc": "",
                    "bcc": "",
                    "body": text,
                    "signature": account.get("signature", ""),
                    "files": [],
                    "contextCursor": cursor,
                },
            )
            saved.append(draft["id"])
    return {"drafts": saved}
