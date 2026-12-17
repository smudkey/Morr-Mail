"""Preview PST files as independent, read-only archives. Never run inbox actions."""

import hashlib
import json
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from email import policy
from email.errors import MessageError
from email.parser import BytesParser
from pathlib import Path

from bs4 import BeautifulSoup
from fastapi import APIRouter, UploadFile
from fastapi.responses import Response

from . import store
from .store import check, db, now, uid

router = APIRouter()
LIMIT = 128 * 1024**2


def convert(src, dest):
    cmd = shutil.which("readpst")
    check(cmd, "NAS 未安装 readpst，请安装 pst-utils 或先转为 MBOX", 503)
    try:
        job = subprocess.run(
            [cmd, "-q", "-j", "1", "-e", "-o", str(dest), str(src)],
            capture_output=True,
            timeout=42,
            check=False,
        )
        return job.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        check(False, "转换失败或超时，请尝试较小的 PST", 422)


def summarize(c, key):
    row = c.execute("select * from pst_batches where id=?", (key,)).fetchone()
    check(row, "档案不存在", 404)
    folders = [
        dict(x)
        for x in c.execute(
            "select folder,count(*) as count from pst_entries where batch=? group by folder order by folder",
            (key,),
        )
    ]
    issues = [
        dict(x)
        for x in c.execute(
            "select folder,name,reason from pst_issues where batch=? order by rowid limit 100",
            (key,),
        )
    ]
    return {
        **dict(row),
        "issues": issues,
        "folders": folders,
        "total": sum(x["count"] for x in folders),
    }


@router.get("/pst")
def history():
    with db() as c:
        return {
            "available": bool(shutil.which("readpst")),
            "free": shutil.disk_usage(store.DATA).free,
            "items": [
                summarize(c, x[0])
                for x in c.execute("select id from pst_batches order by created desc")
            ],
        }


def parse(path):
    raw = path.read_bytes()
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    if not any(msg.get(k) for k in ("from", "to", "subject", "date", "message-id")):
        raise ValueError("invalid mail")
    part = msg.get_body(preferencelist=("plain", "html"))
    text = part.get_content() if part else ""
    if part and part.get_content_type() == "text/html":
        text = BeautifulSoup(text, "html.parser").get_text(" ", strip=True)
    return (
        hashlib.sha256(raw).hexdigest(),
        str(msg.get("subject", "无主题")),
        str(msg.get("from", "")),
        str(msg.get("date", "")),
        text[:120000],
        raw,
    )


@router.post("/pst")
def scan(file: UploadFile):
    check((file.filename or "").lower().endswith(".pst"), "请选择 PST 文件")
    length = file.size
    check(length and length <= LIMIT, "支持 128 MB 以内的 PST")
    check(
        shutil.disk_usage(store.DATA).free >= length * 6 + 64 * 1024**2, "临时空间不足"
    )
    with tempfile.TemporaryDirectory(dir=store.DATA) as tmp:
        base = Path(tmp).resolve()
        src = base / "source.pst"
        dest = base / "converted"
        dest.mkdir()
        with src.open("wb") as stream:
            shutil.copyfileobj(file.file, stream)
        with src.open("rb") as stream:
            check(stream.read(4) == b"!BDN", "未识别 PST 文件头")
            stream.seek(0)
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        with db() as c:
            previous = c.execute(
                "select id from pst_batches where digest=?", (digest,)
            ).fetchone()
            if previous:
                return summarize(c, previous[0])
        complete = convert(src, dest)
        skipped = errors = duplicates = size = 0
        issues = []
        key = uid()
        with closing(sqlite3.connect(base / "stage.db")) as staging:
            staging.execute(
                "create table incoming(batch,id,folder,hash unique,subject,sender,date,body,raw)"
            )
            for i, path in enumerate(dest.rglob("*")):
                check(i < 10000, "档案超过 1 万个条目，请拆分")
                if not path.is_file() or path.resolve() != path:
                    continue
                folder = path.parent.relative_to(dest).as_posix()
                if path.suffix.casefold() != ".eml":
                    reason = {".ics": "日历条目", ".vcf": "联系人条目"}.get(
                        path.suffix.casefold(), "非邮件条目"
                    )
                    issues.append((key, folder, path.name, reason))
                    skipped += 1
                    continue
                size += path.stat().st_size
                check(size <= LIMIT * 2, "展开后邮件超过256MB，请拆分")
                if path.stat().st_size > 25 * 1024**2:
                    issues.append((key, folder, path.name, "邮件超过25MB"))
                    skipped += 1
                    continue
                try:
                    data = parse(path)
                except (
                    ValueError,
                    TypeError,
                    LookupError,
                    UnicodeError,
                    MessageError,
                    AttributeError,
                ):
                    issues.append((key, folder, path.name, "邮件内容无法解析"))
                    errors += 1
                    continue
                if not staging.execute(
                    "insert or ignore into incoming values(?,?,?,?,?,?,?,?,?)",
                    (key, uid(), folder, *data),
                ).rowcount:
                    issues.append((key, folder, path.name, "内容重复，保留首份"))
                    duplicates += 1
            check(
                staging.execute("select 1 from incoming").fetchone(),
                "未提取到可读邮件，可能已损坏、加密或不兼容",
                422,
            )
            with db(True) as c:
                previous = c.execute(
                    "select id from pst_batches where digest=?", (digest,)
                ).fetchone()
                if previous:
                    return summarize(c, previous[0])
                c.execute(
                    "insert into pst_batches values(?,?,?,?,?,?,?,?,?)",
                    (
                        key,
                        digest,
                        Path(file.filename).name,
                        now(),
                        "preview",
                        skipped,
                        errors,
                        duplicates,
                        complete,
                    ),
                )
                c.executemany("insert into pst_issues values(?,?,?,?)", issues)
                c.executemany(
                    "insert into pst_entries values(?,?,?,?,?,?,?,?,?)",
                    staging.execute("select * from incoming"),
                )
                return summarize(c, key)


@router.post("/pst/{key}/confirm")
def confirm(key: str, d: dict):
    with db(True) as c:
        summary = summarize(c, key)
        selected = d.get("folders")
        check(
            summary["state"] == "preview"
            and isinstance(selected, list)
            and selected
            and all(x in [r["folder"] for r in summary["folders"]] for x in selected),
            "请重新核对文件夹",
        )
        c.execute(
            "delete from pst_entries where batch=? and folder not in (select value from json_each(?))",
            (key, json.dumps(selected)),
        )
        c.execute(
            "delete from pst_issues where batch=? and folder not in (select value from json_each(?))",
            (key, json.dumps(selected)),
        )
        c.execute("update pst_batches set state='ready' where id=?", (key,))
        return summarize(c, key)


@router.delete("/pst/{key}")
def rollback(key: str):
    with db(True) as c:
        c.execute("delete from pst_issues where batch=?", (key,))
        c.execute("delete from pst_entries where batch=?", (key,))
        c.execute("delete from pst_batches where id=?", (key,))
        return {"ok": True}


@router.get("/pst/{key}")
def search(key: str, folder: str = "", q: str = "", offset: int = 0):
    with db() as c:
        rows = c.execute(
            """select id,folder,sender,date,subject,substr(body,1,400) as excerpt from pst_entries
         where batch=? and (?='' or folder=?) and instr(lower(subject||' '||sender||' '||body),lower(?))>0 order by rowid limit 51 offset ?""",
            (key, folder, folder, q, max(offset, 0)),
        ).fetchall()
        return {"items": [dict(r) for r in rows[:50]], "more": len(rows) > 50}


@router.get("/pst/{key}/eml/{id}")
def eml(key: str, id: str):
    with db() as c:
        row = c.execute(
            "select raw from pst_entries where batch=? and id=?", (key, id)
        ).fetchone()
        check(row, "未找到原信", 404)
        return Response(row[0], media_type="application/octet-stream")
