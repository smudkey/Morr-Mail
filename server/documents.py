"""Queue explicitly selected document references. A single worker resumes unfinished jobs."""

import logging
import sqlite3
from pathlib import Path

from fastapi import APIRouter, HTTPException

from . import library, resources
from .store import check, db, now, uid
from .sync import generation

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/documents")
def enqueue(d: dict):
    refs = d.get("files")
    check(
        isinstance(refs, list)
        and 1 <= len(refs) <= 150
        and all(
            isinstance(r, dict)
            and isinstance(r.get("mid"), str)
            and isinstance(r.get("hash"), str)
            for r in refs
        ),
        "每批请选择 1 至 150 个文件",
    )
    added = 0
    with db(True) as c:
        epoch = generation(c)
        for ref in refs:
            mid, h = ref["mid"], ref["hash"]
            f = library.source(c, mid, h)
            if Path(f["name"]).suffix.lower() not in library.DOCUMENTS:
                continue
            if c.execute(
                "select 1 from document_queue where mid=? and hash=? and state='pending' and epoch=?",
                (mid, h, epoch),
            ).fetchone():
                continue
            c.execute("delete from document_queue where mid=? and hash=?", (mid, h))
            c.execute(
                "insert into document_queue values(?,?,?,?,?,?,?,?,?)",
                (uid(), mid, h, f["name"], epoch, "pending", "", now(), 0),
            )
            added += 1
        check(
            c.execute(
                "select count(*) from document_queue where state='pending'"
            ).fetchone()[0]
            <= 300,
            "待处理文档过多，请等待当前批次完成",
        )
    return {"added": added, "skipped": len(refs) - added}


@router.get("/documents")
def status():
    with db() as c:
        rows = [
            dict(x)
            for x in c.execute("""select id,mid,hash,name,state,detail,pages from document_queue
         order by state='pending' desc,updated desc limit 400""")
        ]
        pending = sum(r["state"] == "pending" for r in rows)
        plan = resources.plan(c)
    return {
        "rows": rows,
        "pending": pending,
        "pause": resources.blocked(plan, resources.usage()) if pending else "",
    }


@router.post("/documents/cancel")
def cancel(d: dict):
    ids = d.get("ids")
    check(
        isinstance(ids, list)
        and 0 < len(ids) <= 400
        and all(isinstance(x, str) for x in ids),
        "请选择待处理项",
    )
    with db(True) as c:
        c.executemany(
            "delete from document_queue where id=? and state='pending'",
            [(key,) for key in ids],
        )
    return {"ok": True}


def step():
    with db() as c:
        row = c.execute(
            "select * from document_queue where state='pending' order by updated,rowid limit 1"
        ).fetchone()
        if not row:
            return False
        plan = resources.plan(c)
    if resources.blocked(plan, resources.usage()):
        return False
    state, detail, pages = "failed", "无法读取此文档，请打开原件核对", 0
    try:
        with db() as c:
            check(row["epoch"] == generation(c), "历史任务，请重新选择", 409)
            f = library.source(c, row["mid"], row["hash"])
            check(
                Path(f["name"]).suffix.lower() in library.DOCUMENTS, "不支持此文件格式"
            )
            cached = c.execute(
                "select content,engine from file_text where hash=?", (row["hash"],)
            ).fetchone()
            if not cached:
                raw = library.read(c, row["hash"])
        text, pages = (
            (cached[0], int(cached[1])) if cached else library.extracted(raw, f["name"])
        )
        state, detail = (
            ("done", "已建立文字索引")
            if text.strip()
            else ("empty", "未找到可读文字，请查看原件")
        )
    except HTTPException as exc:
        detail = exc.detail
    except Exception as exc:  # noqa: BLE001 - malformed documents must not stop later tasks
        logger.warning("文档处理失败：%s", type(exc).__name__)
    with db(True) as c:
        if not c.execute(
            "select 1 from document_queue where id=? and state='pending'", (row["id"],)
        ).fetchone():
            return True
        if state != "failed":
            try:
                library.source(c, row["mid"], row["hash"])
                check(row["epoch"] == generation(c), "历史任务，请重新选择", 409)
            except HTTPException as exc:
                state, detail, pages = "failed", exc.detail, 0
            else:
                c.execute(
                    "insert or ignore into file_text values(?,?,?)",
                    (row["hash"], text, pages),
                )
        c.execute(
            "update document_queue set state=?,detail=?,updated=?,pages=? where id=?",
            (state, detail, now(), pages, row["id"]),
        )
        c.execute(
            "delete from document_queue where id in (select id from document_queue where state!='pending' order by updated desc,rowid desc limit -1 offset 100)"
        )
    return True


def worker(stop):
    delay = 1
    while not stop.wait(delay):
        try:
            delay = 0.25 if step() else 3
        except sqlite3.Error:
            logger.exception("文档队列暂时不可用")
            delay = 10
