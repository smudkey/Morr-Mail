"""Persist the reviewed selection and each batch's side effects in the same database."""

import io
import json
import os
import re
import sqlite3
import zipfile

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from . import assets
from .mail import read
from .store import check, db, find, log, now, save, uid
from .sync import generation

router = APIRouter()
actions = {
    "read": ("seen", True),
    "unread": ("seen", False),
    "archive": ("box", "archive"),
    "trash": ("box", "trash"),
    "inbox": ("box", "inbox"),
    "star": ("star", True),
    "tag": ("tags", None),
}
exports = {"eml", "files"}


class Scope(BaseModel):
    q: str = ""
    account: str = ""
    box: str = "all"
    unread: bool = False
    files: bool = False
    after: int = 0
    before: int = 0
    label: str = ""


class Preview(BaseModel):
    scope: Scope
    action: str
    tag: str = ""
    exclude: list[str] = []


def where(
    q="",
    account="",
    box="all",
    unread=False,
    files=False,
    after=0,
    before=0,
    label="",
    *,
    page_db=None,
):
    terms = ["kind='mail'", "not deleted"]
    args = []
    if label:
        check(isinstance(label, str) and len(label) <= 512, "标签格式不正确")
        terms.append(
            """exists(select 1 from json_each('[' ||replace(json_quote(replace(coalesce(json_extract(doc,'$.tags'),''),'，',',')),',','","')||']') where trim(value)=?)"""
        )
        args.append(label.strip())
    selective = False
    if q.strip():
        phrase = q.strip()
        matcher, value = (
            ("words match ?", '"' + phrase.replace('"', '""') + '"')
            if len(phrase) >= 3 and os.getenv("MORR_PLATFORM") != "android"
            else ("instr(lower(content),lower(?))>0", phrase)
        )
        if matcher.startswith("instr") and not re.search("[A-Za-z]", phrase):
            matcher = "instr(content,?)>0"
        selective = True
        if page_db is not None:
            # One scan for both the page and its total. TEMP is private to this request.
            page_db.execute("create temp table hits(id text primary key) without rowid")
            hits = page_db.execute(
                f"insert or ignore into hits select id from words where {matcher}",
                (value,),
            )
            selective = hits.rowcount < 1000
            terms.append("id in hits")
        else:
            terms.append(f"id in (select id from words where {matcher})")
            args.append(value)
    for field, v, op in [
        ("account", account, "="),
        ("box", box if box not in ("star", "all") else "", "="),
        ("date", after, ">="),
        ("date", before, "<"),
    ]:
        if v:
            terms.append(f"json_extract(doc,'$.{field}'){op}?")
            args.append(v)
    if box == "star":
        terms.append("json_extract(doc,'$.star')=1")
    if unread:
        terms.append("coalesce(json_extract(doc,'$.seen'),0)=0")
    if files:
        terms.append("json_array_length(doc,'$.files')>0")
    # Drive text searches by matching IDs, not by scanning every mail in by_kind.
    source = "records"
    if selective:
        terms[0] = "+kind='mail'"
    elif box not in ("all", "star", ""):
        source += " indexed by mail_by_box"
    elif not account:
        source += " indexed by by_received"
    sql = " from " + source + " where " + " and ".join(terms)

    return sql, args


def fetch(c, key):
    job = c.execute("select * from mail_jobs where id=?", (key,)).fetchone()
    check(job, "任务不存在", 404)
    return dict(job)


def summary(c, key, offset=0, issues=False):
    job = fetch(c, key)
    job["scope"] = json.loads(job["scope"])
    job["counts"] = dict(
        c.execute(
            "select state,count(*) from job_entries where job=? group by state", (key,)
        )
    )
    job["total"] = sum(job["counts"].values())
    job["stale"] = job.pop("epoch") != generation(c)
    job["volumes"] = [
        dict(r)
        for r in c.execute(
            "select volume,count(*) as count,sum(size) as bytes from job_entries where job=? and volume>0 group by volume order by volume",
            (key,),
        )
    ]
    if offset >= 0:
        extra = " and state in ('conflict','failed','undoConflict')" if issues else ""
        job["items"] = [
            dict(row)
            for row in c.execute(
                "select mid,subject,sender,state,rev from job_entries where job=?"
                + extra
                + " order by rowid limit 30 offset ?",
                (key, offset),
            )
        ]
    return job


@router.post("/jobs")
def preview(d: Preview):
    check(d.action in actions or d.action in exports, "请选择操作")
    if d.action == "tag":
        check(
            0 < len(d.tag.strip()) <= 60 and not any(s in d.tag for s in ",，\r\n"),
            "请输入单个标签（最多60字）",
        )
    sql, args = where(
        **(d.scope.model_dump() if hasattr(d.scope, "model_dump") else d.scope.dict())
    )
    key = uid()
    with db(True) as c:
        c.execute(
            "delete from job_entries where job in(select id from mail_jobs where state='preview' and created<?)",
            (now() - 900000,),
        )
        c.execute(
            "delete from mail_jobs where state='preview' and created<?",
            (now() - 900000,),
        )
        exclude = set(d.exclude)
        rows = c.execute(
            "select id,rev,substr(json_extract(doc,'$.subject'),1,180),substr(json_extract(doc,'$.sender'),1,100)"
            + sql
            + " order by json_extract(doc,'$.date') desc,id limit 10001",
            args,
        ).fetchall()
        check(len(rows) <= 10000, "最多1万封，请收窄查询范围")
        entries = [(key, *r) for r in rows if r[0] not in exclude]
        check(entries, "未匹配邮件或已全部排除")
        c.execute(
            "insert into mail_jobs values(?,?,?,?,?,?,?,?)",
            (
                key,
                generation(c),
                now(),
                "preview",
                d.action,
                d.tag.strip(),
                (
                    d.scope.model_dump_json()
                    if hasattr(d.scope, "model_dump_json")
                    else d.scope.json()
                ),
                len(rows) - len(entries),
            ),
        )
        c.executemany(
            "insert into job_entries(job,mid,rev,subject,sender) values(?,?,?,?,?)",
            entries,
        )
        return summary(c, key)


@router.get("/jobs")
def history():
    with db() as c:
        c.execute("begin")
        return [
            summary(c, r[0], -1)
            for r in c.execute(
                "select id from mail_jobs where state<>'preview' order by state in ('running','undoing','paused') desc,created desc limit 30"
            )
        ]


@router.get("/jobs/{key}")
def detail(key: str, offset: int = 0, issues: bool = False):
    with db() as c:
        c.execute("begin")
        return summary(c, key, max(offset, 0), issues)


@router.post("/jobs/{key}/{command}")
def control(key: str, command: str, options: dict | None = None):
    with db(True) as c:
        job = fetch(c, key)
        state = job["state"]
        check(job["epoch"] == generation(c), "恢复前的任务仅供查阅", 409)
        if command == "start" and state == "preview":
            check(now() - job["created"] < 900000, "预览已超时，请重新预览", 409)
            exclude = (options or {}).get("exclude", [])
            check(
                isinstance(exclude, list)
                and len(exclude) <= 10000
                and all(isinstance(x, str) for x in exclude),
                "排除项无效",
            )
            if exclude:
                removed = c.executemany(
                    "delete from job_entries where job=? and mid=?",
                    [(key, x) for x in exclude],
                ).rowcount
                check(
                    c.execute(
                        "select 1 from job_entries where job=?", (key,)
                    ).fetchone(),
                    "已排除全部邮件",
                )
                c.execute(
                    "update mail_jobs set excluded=excluded+? where id=?",
                    (removed, key),
                )
            state = "running"
        elif command == "pause" and state == "running":
            state = "paused"
        elif command == "resume" and state == "paused":
            state = "running"
        elif command == "retry" and state == "done":
            check(
                c.execute(
                    "update job_entries set state='pending' where job=? and state='failed'",
                    (key,),
                ).rowcount,
                "无失败项",
            )
            state = "running"
        elif (
            command == "undo"
            and state in ("done", "paused")
            and job["action"] in actions
        ):
            c.execute(
                "update job_entries set state='skipped' where job=? and state='pending'",
                (key,),
            )
            state = "undoing"
        else:
            raise HTTPException(409, "任务状态已变化，请刷新")
        c.execute("update mail_jobs set state=? where id=?", (state, key))
        log(
            c,
            "批量任务 "
            + key[:8]
            + " · "
            + {
                "start": "确认执行",
                "pause": "暂停",
                "resume": "继续",
                "retry": "重试失败项",
                "undo": "开始撤销",
            }[command],
        )
        return summary(c, key)


def refs(m, action):
    return (
        m["files"]
        if action == "files"
        else [{"name": "original.eml", "hash": m["raw"]}]
    )


def process(c, job, row, undo, volume, size):
    m = find(c, row["mid"], "mail")
    if not m or m["rev"] != (row["after_rev"] if undo else row["rev"]):
        return ("undoConflict" if undo else "conflict", None, None, 0, 0)
    action = job["action"]
    if action in exports:
        files = refs(m, action)
        if not files:
            return ("skipped", None, None, 0, 0)
        length = sum(
            c.execute(
                "select length(content) from blobs where hash=?", (f["hash"],)
            ).fetchone()[0]
            for f in files
        )
        check(length <= 128 * 1024**2, "单封过大")
        if not volume or size + length > 128 * 1024**2:
            volume += 1
        return ("applied", None, None, volume, length)
    field, value = actions[action]
    old = m.get(field)
    if undo:
        value = json.loads(row["original"])
    elif action == "tag":
        tags = [
            x.strip() for x in (old or "").replace("，", ",").split(",") if x.strip()
        ]
        value = ",".join(dict.fromkeys(tags + [job["tag"]]))
        check(len(value) <= 512, "标签过长")
    if not undo and old == value:
        return ("skipped", None, None, 0, 0)
    if value is None:
        m.pop(field, None)
    else:
        m[field] = value
    changed = save(c, "mail", m, reindex=field == "tags")
    return ("undone" if undo else "applied", json.dumps(old), changed["rev"], 0, 0)


def step():
    with db() as c:
        if not c.execute(
            "select 1 from mail_jobs where state in ('running','undoing') and epoch=?",
            (generation(c),),
        ).fetchone():
            return False
    with db(True) as c:
        job = c.execute(
            "select * from mail_jobs where state in ('running','undoing') and epoch=? order by created limit 1",
            (generation(c),),
        ).fetchone()
        if not job:
            return False
        key = job["id"]
        undo = job["state"] == "undoing"
        target = "applied" if undo else "pending"
        rows = c.execute(
            "select * from job_entries where job=? and state=? order by rowid limit 200",
            (key, target),
        ).fetchall()
        volume, size = c.execute(
            "select volume,sum(size) from job_entries where job=? and volume>0 group by volume order by volume desc limit 1",
            (key,),
        ).fetchone() or (0, 0)
        for row in rows:
            c.execute("savepoint job_item")
            try:
                result = process(c, job, row, undo, volume, size)
            except (
                HTTPException,
                ValueError,
                TypeError,
                KeyError,
                sqlite3.IntegrityError,
            ):
                c.execute("rollback to job_item")
                result = ("undoConflict" if undo else "failed", None, None, 0, 0)
            finally:
                c.execute("release job_item")
            if result[3]:
                size = (size if result[3] == volume else 0) + result[4]
                volume = result[3]
            c.execute(
                "update job_entries set state=?,original=?,after_rev=?,volume=?,size=? where job=? and mid=?",
                (*result, key, row["mid"]),
            )
        if len(rows) < 200:
            c.execute(
                "update mail_jobs set state=? where id=?",
                ("undone" if undo else "done", key),
            )
            log(
                c,
                "批量任务 " + key[:8] + (" · 已完成撤销" if undo else " · 已完成处理"),
            )
    return True


def worker(stop):
    while not stop.is_set():
        try:
            busy = step()
        except sqlite3.Error:
            stop.wait(3)
            continue
        stop.wait(0.08 if busy else 1)


@router.get("/jobs/{key}/download/{volume}")
def bundle(key: str, volume: int):
    buf = io.BytesIO()
    with db() as c, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        c.execute("begin")
        job = fetch(c, key)
        check(
            job["epoch"] == generation(c)
            and job["state"] == "done"
            and job["action"] in exports
            and volume > 0,
            "任务不可下载",
            409,
        )
        manifest = []
        for row in c.execute(
            "select mid,rev from job_entries where job=? and volume=? order by rowid",
            (key, volume),
        ):
            m = find(c, row["mid"], "mail")
            check(m and m["rev"] == row["rev"], "导出对象已更新，请重新预览", 409)
            assets.available(c, m)
            for i, f in enumerate(refs(m, job["action"])):
                path = m["id"] + "/" + str(i + 1) + "-" + f["name"]
                z.writestr(path, read(c, f["hash"]))
                manifest.append(
                    {"path": path, "sha256": f["hash"], "subject": m["subject"]}
                )
        check(manifest, "未找到分卷", 404)
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False))
    return Response(buf.getvalue(), media_type="application/zip")
