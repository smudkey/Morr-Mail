import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from cryptography.fernet import Fernet
from fastapi import HTTPException

VERSION = "0.1.0-alpha.28"
ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get("NAS_DATA", ROOT / "data"))


def uid():
    return secrets.token_hex(16)


def now():
    return int(time.time() * 1000)


def check(ok, reason, status=400):
    if not ok:
        raise HTTPException(status, reason)


@contextmanager
def db(write=False):
    c = sqlite3.connect(DATA / "mail.db", timeout=10)
    c.row_factory = sqlite3.Row
    try:
        if write:
            c.execute("BEGIN IMMEDIATE")
        yield c
        c.commit()
    finally:
        c.close()


def init():
    DATA.mkdir(parents=True, exist_ok=True)
    key = DATA / "device.key"
    if not key.exists():
        check(not (DATA / "mail.db").exists(), "缺少原始 device.key")
        with os.fdopen(
            os.open(key, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
        ) as f:
            f.write(Fernet.generate_key())
    with db() as c:
        check(
            c.execute("pragma user_version").fetchone()[0] <= 9,
            "数据库版本较新，请使用对应版本的 NAS Mail",
            409,
        )
        current_version = c.execute("pragma user_version").fetchone()[0]
        migrate_uploads = not c.execute(
            "select 1 from sqlite_master where type='table' and name='standalone_uploads'"
        ).fetchone()
        c.executescript("""
        pragma journal_mode=WAL;
        create table if not exists records(
        id text primary key, kind text not null, rev integer not null,
        updated integer, doc text not null, deleted integer default 0);
        create index if not exists by_kind on records(kind,deleted,updated);
        create index if not exists mail_by_box on records(json_extract(doc,'$.box'),json_extract(doc,'$.date') desc,id) where kind='mail' and not deleted;
        create index if not exists mail_sent_id on records(json_extract(doc,'$.account'),json_extract(doc,'$.messageId')) where kind='mail' and not deleted and json_extract(doc,'$.box')='sent';
        create table if not exists vault(id text primary key, value blob);
        create table if not exists blobs(hash text primary key, content blob);
        create table if not exists folder_marks(account text, folder text, generation text,high integer, primary key(account,folder));
        create table if not exists locations(account text, folder text, generation text, uid int, mid text,
        primary key(account,folder,generation,uid));
        create table if not exists deliveries(id text primary key, draft text, rev int, state text, due int, payload text, result text, unique(draft,rev));
        create table if not exists agent_plans(id text primary key,digest text,expires integer,payload text,result text);
        create table if not exists invoice_edits(id text primary key,rev integer,doc text);
        create table if not exists versions(draft text,rev int,at int,doc text,primary key(draft,rev));
        create table if not exists devices(id text primary key,name text,proof text,created int,seen int);
        create table if not exists document_queue(id text primary key,mid text,hash text,name text,epoch text,state text,detail text,updated integer,pages integer,unique(mid,hash));
        create table if not exists web_push(device text primary key,seq integer,state text,updated integer);
        create table if not exists file_text(hash text primary key,content text,engine text);
        create table if not exists receipts_seen(rule text,mid text,primary key(rule,mid));
        create table if not exists metrics(id integer primary key autoincrement,route text,at int,elapsed real,status int);
        create table if not exists receipt(intent text primary key,results text,retry_id text);
        create table if not exists standalone_uploads(hash text primary key);
        create table if not exists partial_files(hash text,idx int,content blob,updated int,primary key(hash,idx));
        create table if not exists model_meter(slot text,day text,account text,action text,requests integer default 0,
            input_chars integer default 0,output_chars integer default 0,failed integer default 0,attachments integer default 0,
            primary key(slot,day,account,action));
        create table if not exists model_health(slot text primary key,rev integer,checked integer,issue text,detail text,retry integer);
        create table if not exists model_cache(slot text,day text,cache_key text primary key,created integer,response text);
        create table if not exists model_cost(slot text,day text,account text,action text,price real default 0,hits integer default 0,primary key(slot,day,account,action));
        create table if not exists usage(slot text,day text,n int,primary key(slot,day));

        
        """)
        from .threads import migrate

        migrate(c)
        c.executescript("""
        create table if not exists sync_meta(id integer primary key check(id=1),epoch text not null);
        insert or ignore into sync_meta values(1,lower(hex(randomblob(16))));
        create table if not exists changes(seq integer primary key autoincrement,rid text,kind text,rev int,deleted int);
        create table if not exists archive_examples(mid text primary key,account text,address text,at int);
        create table if not exists pst_batches(id text primary key,digest text unique,name text,created int,state text,skipped int,errors int,duplicates int,complete int);
        create table if not exists pst_issues(batch text,folder text,name text,reason text);
        create index if not exists pst_issues_batch on pst_issues(batch);
        create table if not exists pst_entries(batch text,id text,folder text,hash text,subject text,sender text,date text,body text,raw blob,primary key(batch,id));
        create table if not exists shelf_sources(folder text,name text,hash text,mid text,subject text,at int,primary key(folder,name,mid));
        create table if not exists mail_jobs(id text primary key,epoch text,created integer,state text,action text,tag text,scope text,excluded int);
        create table if not exists job_entries(job text,mid text,rev int,subject text,sender text,state text default 'pending',original text,after_rev int,volume int default 0,size int default 0,primary key(job,mid));
        create index if not exists progress on job_entries(job,state);
        create table if not exists operations(op text primary key,fingerprint text not null,receipt text not null);
        create trigger if not exists track_writes after insert on records begin
            insert into changes(rid,kind,rev,deleted) values(new.id,new.kind,new.rev,new.deleted);
            delete from changes where seq=last_insert_rowid()-20000;
        end;
        create index if not exists event_series on records(json_extract(doc,'$.series')) where kind='event';
        """)
        if os.getenv("MORR_PLATFORM") == "android":
            # Phone builds don't require the optional SQLite trigram extension.
            c.execute(
                "create table if not exists words(id text primary key,content text)"
            )
        else:
            c.execute(
                "create virtual table if not exists words using fts5(id unindexed,content, tokenize='trigram')"
            )
        if current_version < 5:
            from .calendar import upgrade

            c.execute("begin immediate")
            upgrade(c)
        if migrate_uploads:
            # Recover pre-existing independent draft uploads, never promote a mailbox reference.
            c.execute("""insert or ignore into standalone_uploads
                select json_extract(f.value,'$.hash') from records d,json_each(d.doc,'$.files') f
                where d.kind='draft' and not d.deleted and coalesce(json_extract(f.value,'$.originId'),'')=''
                and json_extract(f.value,'$.hash') not in (
                  select json_extract(doc,'$.raw') from records where kind='mail' and json_extract(doc,'$.raw') is not null
                  union select json_extract(j.value,'$.hash') from records m,json_each(m.doc,'$.files') j where m.kind='mail' and json_extract(j.value,'$.hash') is not null)""")
        c.execute("pragma user_version=9")
        c.execute(
            "update deliveries set state='unknown',result='提交途中中断，请核对已发送' where state='sending'"
        )


def secret(c, id, value=None):
    f = Fernet((DATA / "device.key").read_bytes())
    if value is not None:
        c.execute(
            "insert or replace into vault values(?,?)", (id, f.encrypt(value.encode()))
        )
    else:
        row = c.execute("select value from vault where id=?", (id,)).fetchone()
        return f.decrypt(row[0]).decode() if row else ""


def decode(row):
    return dict(
        json.loads(row["doc"]),
        id=row["id"],
        kind=row["kind"],
        rev=row["rev"],
        updated=row["updated"],
    )


def find(c, id, kind=None):
    r = c.execute("select * from records where id=? and not deleted", (id,)).fetchone()
    if r and (not kind or r["kind"] == kind):
        return decode(r)


def get(c, id, kind=None):
    obj = find(c, id, kind)
    check(obj, "记录不存在或已移除", 404)
    return obj


def items(c, kind):
    return [
        decode(r)
        for r in c.execute(
            "select * from records where kind=? and not deleted order by updated desc",
            (kind,),
        )
    ]


def save(c, kind, obj, deleted=False, *, reindex=True):
    data = obj.copy()
    id = data.pop("id", None) or uid()
    rev = data.pop("rev", 0)
    data.pop("kind", None)
    data.pop("updated", None)
    old = c.execute(
        "select rev,kind,deleted,doc from records where id=?", (id,)
    ).fetchone()
    check(
        (not old and not rev)
        or (old and old[0] == rev and old[1] == kind and not old[2]),
        "内容已更新，请刷新后核对两个版本",
        412,
    )
    t = now()
    if kind == "mail":
        if data.get("done"):
            # Read/star edits must not move a completed item to a new day.
            data.setdefault("doneAt", t)
        else:
            data.pop("doneAt", None)
    c.execute(
        "insert or replace into records values(?,?,?,?,?,?)",
        (id, kind, rev + 1, t, json.dumps(data, ensure_ascii=False), deleted),
    )
    if (
        kind == "draft"
        and not deleted
        and not data.get("locked")
        and not data.get("rsvp")
    ):
        c.execute(
            "insert into versions values(?,?,?,?)",
            (id, rev + 1, t, json.dumps(data, ensure_ascii=False)),
        )
        c.execute(
            "delete from versions where draft=? and rev not in (select rev from versions where draft=? order by rev desc limit 25)",
            (id, id),
        )
    if kind == "mail" and (
        not old
        or deleted
        or (reindex and search_content(data) != search_content(json.loads(old["doc"])))
    ):
        if old:
            c.execute("delete from words where id=?", (id,))
        if not deleted:
            index_mail(c, id, data)
    return dict(data, id=id, rev=rev + 1, kind=kind, updated=t)


def log(c, title, source=""):
    save(c, "activity", {"title": title, "source": source})


def search_content(data):
    return " ".join(
        str(data.get(k, ""))
        for k in (
            "sender",
            "address",
            "subject",
            "body",
            "note",
            "to",
            "files",
            "summary",
            "tags",
            "category",
        )
    )


def index_mail(c, id, data):
    c.execute("insert into words values(?,?)", (id, search_content(data)))
