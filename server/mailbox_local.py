"""Account-scoped logout and device-only cleanup. No IMAP mutation."""

import hashlib
import json

from fastapi import APIRouter

from . import mail, oauth, sync
from .store import check, db, get, now, save, uid

router = APIRouter()


def fingerprint(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


@router.post("/accounts/{id}/logout")
def logout(id: str, d: dict):
    check(id != "local", "本地邮箱无需登录")
    confirm = d.get("confirm") is True
    with db(confirm) as c:
        if not confirm:
            c.execute("begin")
        a = get(c, id, "account")
        check(not a.get("disabled"), "此邮箱已退出或停用", 409)
        check(not a.get("directOwner"), "请先交还设备直连权", 409)
        pending = c.execute(
            """select id,state from deliveries where state in ('hold','sending','unknown')
            and json_extract(payload,'$.account')=? order by id""",
            (id,),
        ).fetchall()
        plan = {
            "holds": sum(r["state"] == "hold" for r in pending),
            "blocked": sum(r["state"] != "hold" for r in pending),
            "version": fingerprint(
                sync.generation(c), id, a["rev"], [tuple(r) for r in pending]
            ),
        }
        if not confirm:
            return plan
        check(
            d.get("version") == plan["version"], "邮箱或发件箱已变化，请重新确认", 409
        )
        check(not plan["blocked"], "请先核对正在发送或结果未知的发件记录", 409)
        for row in pending:
            mail.cancel(c, row["id"])
        c.execute("delete from vault where id=?", (id,))
        a.update(
            signedOut=True,
            loginEpoch=uid(),
            disabled=True,
            paused=True,
            canSend=False,
            reauth=False,
            receiveError="",
            status="已退出 · 保留历史邮件",
            pushEpoch=uid(),
        )
        save(c, "account", a)
    return {"ok": True, "cancelled": plan["holds"]}


def selection(c, account, days, refs):
    # Only messages with an IMAP UID are downloads. Local-only sent copies,
    # imports and documents referenced by user work are not disposable.
    c.execute("create temp table keep(ref text primary key) without rowid")
    c.executemany("insert or ignore into keep values(?)", ((x,) for x in refs))
    c.execute("""insert or ignore into keep select j.atom from records r, json_tree(r.doc) j
        where not r.deleted and r.kind not in ('mail','activity','account','model','meta')
        and j.type='text' and length(j.atom) in (32,64)""")
    c.execute("""insert or ignore into keep select substr(j.value,1,instr(j.value,'/')-1)
        from records r,json_each(r.doc,'$.members') j where r.kind='collection' and not r.deleted""")
    c.execute("insert or ignore into keep select mid from shelf_sources")
    c.execute("""insert or ignore into keep select mid from job_entries e join mail_jobs j on e.job=j.id
                  where j.state in ('running','undoing','paused','preview')""")
    c.execute("""insert or ignore into keep select j.atom from versions v,json_tree(v.doc) j
        where j.type='text' and length(j.atom) in (32,64)""")
    c.execute("""insert or ignore into keep select j.atom from deliveries d,json_tree(d.payload) j
        where j.type='text' and length(j.atom) in (32,64)""")
    c.execute(
        "create temp table targets(id text primary key,rev integer,raw text) without rowid"
    )
    c.execute(
        """insert into targets
        select id,rev,json_extract(doc,'$.raw') from records
        where kind='mail' and not deleted and json_extract(doc,'$.account')=?
        and id in (select mid from locations where account=? and mid is not null)
        and (?=0 or json_extract(doc,'$.date')<?)""",
        (account, account, days, now() - days * 86400000),
    )
    total = c.execute("select count(*) from targets").fetchone()[0]
    c.execute("""delete from targets where id in keep or raw in keep or id in (
        select r.id from targets t join records r on t.id=r.id
        where coalesce(json_extract(doc,'$.note'),'')<>'' or coalesce(json_extract(doc,'$.tags'),'')<>''
        or json_extract(doc,'$.star') or json_extract(doc,'$.snooze')>0
        or exists(select 1 from json_each(doc,'$.files') j where json_extract(j.value,'$.hash') in keep)
        )""")
    c.execute("create temp table candidates(hash text primary key) without rowid")
    c.execute("insert or ignore into candidates select raw from targets")
    c.execute("""insert or ignore into candidates select json_extract(f.value,'$.hash')
        from targets t join records r on r.id=t.id,json_each(r.doc,'$.files') f""")
    size = c.execute(
        "select coalesce(sum(length(content)),0) from blobs where hash in candidates"
    ).fetchone()[0]
    return total, size


def remove(c, account):
    from .library import retained_files

    # Retain remote UID markers so a normal sync will not immediately redownload.
    c.execute(
        "update locations set mid=null where account=? and mid in targets_ids",
        (account,),
    )
    for table, col in (
        ("words", "id"),
        ("review_keys", "mid"),
        ("document_queue", "mid"),
        ("archive_examples", "mid"),
        ("receipts_seen", "mid"),
        ("conversation", "mid"),
        ("records", "id"),
    ):
        c.execute(f"delete from {table} where {col} in targets_ids")
    c.execute(
        """delete from message_keys where account=? and group_id not in
        (select group_id from conversation where account=?)""",
        (account, account),
    )
    c.execute("delete from candidates where hash in standalone_uploads")
    c.execute("""delete from candidates where hash in (select json_extract(j.value,'$.hash')
         from records r,json_each(r.doc,'$.files') j where r.kind='mail')""")
    c.executemany(
        "delete from candidates where hash=?", ((h,) for h in retained_files(c))
    )
    c.execute("delete from file_text where hash in candidates")
    c.execute("delete from blobs where hash in candidates")
    # One invalidation forces the next workspace refresh to refill the 500-mail window.
    c.execute(
        "insert into changes(rid,kind,rev,deleted) values(?,'mail',0,1)", (uid(),)
    )
    c.execute("delete from changes where seq<=last_insert_rowid()-20000")


@router.post("/accounts/{id}/downloads")
def downloads(id: str, d: dict):
    check(oauth.standalone(), "网页端仅可整理浏览器快照", 403)
    check(id != "local", "本地导入不是已下载邮件")
    days = d.get("days", 0)
    check(type(days) is int and days in (0, 30, 90), "请选择清理时段")
    refs = d.get("keep", [])
    check(
        isinstance(refs, list)
        and len(refs) <= 50000
        and all(isinstance(x, str) and len(x) <= 256 for x in refs),
        "请核对本机引用",
    )
    cached = d.get("cached", [])
    check(
        isinstance(cached, list)
        and len(cached) <= 50000
        and all(isinstance(x, str) and len(x) <= 256 for x in cached),
        "请核对本机缓存",
    )
    confirm = d.get("confirm") is True
    with db(confirm or d.get("restore") is True) as c:
        if not confirm and not d.get("restore"):
            c.execute("begin")
        a = get(c, id, "account")
        if d.get("restore") is True:
            check(not a.get("disabled"), "请先重新登录", 409)
            c.execute("delete from locations where account=? and mid is null", (id,))
            a.pop("clearedDownloads", None)
            save(c, "account", a)
            return {"ok": True}
        total, size = selection(c, id, days, refs)
        digest = hashlib.sha256(
            fingerprint(sync.generation(c), id, a["rev"], days).encode()
        )
        count = 0
        for row in c.execute("select id,rev from targets order by id"):
            digest.update(fingerprint(*row).encode())
            count += 1
        plan = {
            "count": count,
            "protected": total - count,
            "bytes": size,
            "version": digest.hexdigest(),
        }
        if not confirm:
            return plan
        check(
            count and d.get("version") == plan["version"],
            "清理范围已变化，请重新预览",
            409,
        )
        c.execute("create temp view targets_ids as select id from targets")
        remove(c, id)
        plan["discard"] = [
            r[0]
            for r in c.execute(
                "select value from json_each(?) where value in targets_ids or value in candidates",
                (json.dumps(cached),),
            )
        ]
        a.update(clearedDownloads=True, stats={})
        save(c, "account", a)
        return plan
