"""Read-only scoped mail manifests; clients fetch only revisions they need."""

import json

from fastapi import APIRouter
from pydantic import BaseModel

from .jobs import where
from .rules import categories
from .store import check, db, decode, get, items
from .sync import generation

router = APIRouter()


class Plan(BaseModel):
    mode: str
    account: str = ""
    box: str = "all"
    after: int = 0
    before: int = 0
    collection: str = ""
    unanswered: bool = False
    limit: int = -1
    selection: list[str] = []


@router.post("/offline/plan")
def plan(p: Plan):
    check(p.mode in ("folder", "week", "project", "travel", "suggested"), "未知范围")
    check(p.limit in (-1, 0, 1, 5, 25), "附件范围无效")
    with db() as c:
        c.execute("begin")
        sql, args = where(
            account=p.account if p.mode == "folder" else "",
            box=p.box if p.mode == "folder" else "all",
            after=p.after if p.mode in ("folder", "travel") else 0,
            before=p.before if p.mode == "folder" else 0,
        )
        events = []
        selected = set()
        members = set()
        if p.mode == "week":
            events = [
                e
                for e in items(c, "event")
                if not e.get("cancelled")
                and e.get("attendance") != "DECLINED"
                and e["start"] < p.before
                and e["end"] > p.after
                and (not p.unanswered or (e.get("calUid") and not e.get("attendance")))
            ]
            selected = {e["source"] for e in events if e.get("source")}
        if p.mode == "project":
            members = set(get(c, p.collection, "collection")["members"])
            selected = {s.split("/")[0] for s in members}
        if p.mode == "suggested":
            check(0 < len(p.selection) <= 60, "请选择1至60封出行资料")
            selected = set(p.selection)
            sql += " and json_extract(doc,'$.box') in ('inbox','archive')"
            events = [
                e
                for e in items(c, "event")
                if not e.get("cancelled")
                and e.get("source") in selected
                and e.get("eventType") in ("travel", "appointment")
            ]
        if p.mode in ("week", "project", "suggested"):
            sql += " and id in (select value from json_each(?))"
            args.append(json.dumps(sorted(selected)))
        mails = []
        files = {}
        origins = {}
        disabled = {a["id"] for a in items(c, "account") if a.get("disabled")}
        total = 0
        for r in c.execute(
            "select *,length(cast(doc as blob)) as size"
            + sql
            + " order by json_extract(doc,'$.date') desc,id",
            args,
        ):
            m = decode(r)
            if p.mode == "travel" and (
                m["box"] not in ("inbox", "archive") or "行程" not in categories(m)
            ):
                continue
            mails.append(
                {
                    "id": m["id"],
                    "rev": m["rev"],
                    "subject": m["subject"],
                    "size": r["size"],
                }
            )
            total += r["size"]
            check(
                len(mails) <= 2000 and total <= 128 * 1024**2,
                "正文超过 128 MB 或 2000 封，请缩小范围",
            )
            if m["account"] in disabled:
                continue
            for f in m["files"]:
                if p.mode == "project" and m["id"] + "/" + f["hash"] not in members:
                    continue
                if p.limit == -1 or (p.limit and f["size"] <= p.limit * 1024**2):
                    files[f["hash"]] = f
                    origins[f["hash"]] = m["id"]
        return {
            "epoch": generation(c),
            "mails": mails,
            "files": list(files.values()),
            "origins": origins,
            "events": events,
            "total": total,
            "missing": len(selected - {m["id"] for m in mails}),
        }


@router.post("/offline/chunk")
def chunk(d: dict):
    refs = d.get("refs")
    check(isinstance(refs, list) and 0 < len(refs) <= 25, "每批最多25封")
    with db() as c:
        c.execute("begin")
        check(d.get("epoch") == generation(c), "服务已恢复，请重新预览", 409)
        result = []
        for ref in refs:
            m = get(c, ref["id"], "mail")
            check(m["rev"] == ref["rev"], "邮件已经更新，请重新预览", 409)
            result.append(m)
        return result
