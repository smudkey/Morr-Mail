import io
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import zipfile
from contextlib import asynccontextmanager

from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import (
    agent,
    assets,
    automatic,
    caldav,
    calendar,
    calendars,
    copies,
    desktop,
    direct,
    documents,
    expenses,
    folders,
    followup,
    history,
    host,
    invoices,
    jobs,
    library,
    life,
    mail,
    mailbox_local,
    models,
    oauth,
    offline,
    outcomes,
    push,
    replies,
    research,
    resources,
    rules,
    sample,
    shelf,
    studio,
    threads,
    transfers,
    voice,
    webpush,
)
from . import sync as replication
from .store import (
    ROOT,
    VERSION,
    check,
    db,
    decode,
    find,
    get,
    index_mail,
    init,
    items,
    log,
    now,
    save,
    secret,
    uid,
)

logger = logging.getLogger(__name__)


def work(stop):
    next_sync = 0
    next_rules = 0
    while not stop.wait(1):
        try:
            mail.deliver()
            if now() >= next_rules:
                next_rules = now() + 60000
                rules.tick()
            ready_ids = set(mail.due_arrivals())
            if now() >= next_sync:
                next_sync = now() + 180000
                with db() as c:
                    accounts = items(c, "account")
                for a in accounts:
                    if (
                        a["id"] != "local"
                        and not a.get("paused")
                        and a["id"] not in mail.busy
                    ):
                        ready_ids.add(a["id"])
            for account_id in ready_ids:
                threading.Thread(
                    target=mail.sync, args=(account_id,), daemon=True
                ).start()
        except Exception as exc:  # noqa: BLE001 - keep the only delivery loop alive
            logger.warning("后台作业异常：%s", type(exc).__name__)
            try:
                with db(True) as c:
                    log(c, "后台作业异常，请检查发件箱与同步状态")
            except sqlite3.Error:
                logger.warning("本次后台作业状态未能写入数据库")
            stop.wait(10)


@asynccontextmanager
async def startup(app):
    init()
    with db(True) as c:
        sample.seed(c)
    stop = threading.Event()
    worker = threading.Thread(target=work, args=(stop,), daemon=True)
    if not os.getenv("NAS_NO_WORKER"):
        worker.start()
        if os.getenv("NAS_CALDAV_URL"):
            threading.Thread(target=caldav.monitor, args=(stop,), daemon=True).start()
        if webpush.contact():
            threading.Thread(target=webpush.monitor, args=(stop,), daemon=True).start()
        threading.Thread(target=push.monitor, args=(stop,), daemon=True).start()
        threading.Thread(target=automatic.worker, args=(stop,), daemon=True).start()
        threading.Thread(target=models.monitor, args=(stop,), daemon=True).start()
        threading.Thread(target=documents.worker, args=(stop,), daemon=True).start()
        threading.Thread(target=jobs.worker, args=(stop,), daemon=True).start()
    yield
    stop.set()


app = FastAPI(lifespan=startup, docs_url=None, redoc_url=None, openapi_url=None)
native = "https://nasmail.localhost"
ios_origin = "capacitor://nasmail.localhost"


@app.middleware("http")
async def access(r: Request, call_next):
    if r.url.path.startswith("/api/"):
        host = r.headers.get("host", "")
        origin = r.headers.get("origin")
        token = os.getenv("NAS_TOKEN", "")
        if origin and origin not in (
            "http://" + host,
            "https://" + host,
            native,
            ios_origin,
        ):
            return JSONResponse({"detail": "来源不匹配"}, 403)
        if os.getenv("MORR_PLATFORM") == "windows":
            proof = os.getenv("MORR_SESSION", "")
            if not proof or not secrets.compare_digest(
                r.headers.get("x-morr-app", "").encode(), proof.encode()
            ):
                return JSONResponse({"detail": "请从 Morr Mail 窗口使用本机邮箱"}, 403)
        if token:
            if not secrets.compare_digest(
                r.headers.get("authorization", "").encode(),
                ("Bearer " + token).encode(),
            ):
                auth = r.headers.get("authorization", "")
                r.state.device = (
                    studio.verified(auth.removeprefix("Bearer "))
                    if auth.startswith("Bearer ")
                    else None
                )
                if not r.state.device:
                    return JSONResponse({"detail": "请使用 NAS 配对码登录"}, 401)
        elif (
            r.url.hostname not in ("127.0.0.1", "localhost", "testserver")
            or r.client.host not in ("127.0.0.1", "::1", "testclient")
            or origin in (native, ios_origin)
        ):
            return JSONResponse({"detail": "远程访问请先在 NAS 设置 NAS_TOKEN"}, 401)
    started = time.perf_counter()
    resp = await call_next(r)
    route = getattr(r.scope.get("route"), "path", "")
    if route.startswith("/api/v1/") and route != "/api/v1/ops":
        try:
            with db() as c:
                c.execute("pragma busy_timeout=100")
                c.execute(
                    "insert into metrics(route,at,elapsed,status) values(?,?,?,?)",
                    (
                        route,
                        now(),
                        (time.perf_counter() - started) * 1000,
                        resp.status_code,
                    ),
                )
                c.execute("delete from metrics where id<=last_insert_rowid()-2000")
        except sqlite3.Error:
            logger.debug("指标写入暂不可用")
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    if r.url.path == "/oauth/callback":
        resp.headers["Referrer-Policy"] = "no-referrer"
        r.scope["query_string"] = b""
    if r.url.path.startswith("/api/") or r.url.path == "/oauth/callback":
        resp.headers["Cache-Control"] = "no-store"
    return resp


app.add_middleware(
    CORSMiddleware,
    allow_origins=[native, ios_origin],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def bad(r, e):
    return JSONResponse({"detail": "请求格式不正确"}, 422)


@app.get("/health/live")
def health():
    return {"ok": True, "version": VERSION}


@app.get("/health/ready")
def ready():
    with db() as c:
        c.execute("select id from records where kind='account' limit 1").fetchone()
        check(
            c.execute("pragma user_version").fetchone()[0] == 9, "数据库尚未就绪", 503
        )
    return {"ok": True, "version": VERSION}


api = "/api/v1"
app.include_router(calendars.router, prefix=api)
app.include_router(caldav.router, prefix=api)
app.include_router(webpush.router, prefix=api)
app.include_router(copies.router, prefix=api)
app.include_router(desktop.router, prefix=api)
app.include_router(direct.router, prefix=api)
app.include_router(oauth.redirect)
app.include_router(mailbox_local.router, prefix=api)
app.include_router(outcomes.router, prefix=api)
app.include_router(oauth.router, prefix=api)
app.include_router(library.router, prefix=api)
app.include_router(life.router, prefix=api)
app.include_router(host.router, prefix=api)
app.include_router(history.router, prefix=api)
app.include_router(shelf.router, prefix=api)
app.include_router(jobs.router, prefix=api)
app.include_router(documents.router, prefix=api)
app.include_router(offline.router, prefix=api)
app.include_router(studio.router, prefix=api)
app.include_router(voice.router, prefix=api)
app.include_router(rules.router, prefix=api)
app.include_router(transfers.router, prefix=api)
app.include_router(agent.router, prefix=api)
app.include_router(invoices.router, prefix=api)
app.include_router(expenses.router, prefix=api)
app.include_router(resources.router, prefix=api)
app.include_router(research.router, prefix=api)
app.include_router(replication.router, prefix=api)


@app.get(api + "/workspace")
def workspace(
    request: Request, since: int = -1, epoch: str = "", compact: bool = False
):
    with db() as c:
        c.execute("begin")
        high = threads.cursor(c)
        data = replication.snapshot(c, since, epoch)
        replication.entities(c, data, since, compact)
        sequence = dict(
            c.execute(
                "select mid,seq from conversation where mid in (select value from json_each(?))",
                (json.dumps([m["id"] for m in data["mail"]]),),
            )
        )
        for m in data["mail"]:
            m["arrival"] = sequence.get(m["id"], 0)
            m["life"] = [
                x for tab in ("行程", "账单", "订单") if (x := life.facts(m, tab))
            ]
        data["activity"] = [
            decode(r)
            for r in c.execute(
                "select * from records where kind='activity' order by updated desc limit 50"
            )
        ]
        data["deliveries"] = [
            dict(r)
            for r in c.execute(
                "select id,draft,state,due,result,receipt.results as recipients,receipt.retry_id as retryId,json_extract(payload,'$.directOwner') as directOwner,json_extract(payload,'$.offlineUntil') as offlineUntil,json_extract(payload,'$.rsvp') as rsvp,json_extract(payload,'$.hostMethod') as hostMethod,json_extract(payload,'$.answer') as answer,json_extract(payload,'$.subject') as subject,json_extract(payload,'$.wireSize') as wireSize,json_extract(payload,'$.wireId') as messageId,json_extract(payload,'$.account') as account,json_extract(payload,'$.sentEvidence') as evidence from deliveries left join receipt on deliveries.id=receipt.intent order by state in ('hold','sending','unknown') desc, due desc limit 100"
            )
        ]
        data["total"] = c.execute(
            "select count(*) from records where kind='mail' and not deleted"
        ).fetchone()[0]
        for account in data["account"]:
            account["streamStatus"] = push.status(account)
        models.dashboard(c, data)
        return dict(
            data,
            asof=now(),
            cursor=high,
            currentDevice=getattr(request.state, "device", None),
        )


@app.post(api + "/samples/clear")
def clear_samples():
    with db(True) as c:
        for kind in ("mail", "event", "task"):
            for obj in items(c, kind):
                if obj.get("sample"):
                    if kind == "mail":
                        save(c, kind, dict(obj, box="trash", done=True, sample=False))
                    else:
                        save(c, kind, obj, True)
    return {"ok": True}


@app.get(api + "/mail/{id}/thread")
def thread(id: str):
    with db() as c:
        c.execute("begin")
        return threads.context(c, id)


@app.get(api + "/notices/{kind}/{id}")
def notice(kind: str, id: str):
    check(kind in ("mail", "event"), "通知类型无效")
    with db() as c:
        c.execute("begin")
        item = get(c, id, kind)
        if kind == "mail":
            assets.available(c, item)
            check(item["box"] in ("inbox", "archive"), "原信已移除", 410)
        else:
            check(
                not item.get("cancelled") and item.get("attendance") != "DECLINED",
                "邀请已失效",
                410,
            )
            if item.get("source"):
                assets.available(c, get(c, item["source"], "mail"))
        return item


@app.get(api + "/mail/{id}")
def original(id: str):
    with db() as c:
        return get(c, id, "mail")


@app.get(api + "/search")
def search(
    q: str = "",
    limit: int = 100,
    cursor: int = 0,
    account: str = "",
    box: str = "all",
    unread: bool = False,
    files: bool = False,
    after: int = 0,
    before: int = 0,
    page: bool = False,
    oldest: bool = False,
    label: str = "",
):
    size = min(max(1, limit), 200)
    with db() as c:
        c.execute("begin")
        sql, args = jobs.where(
            q,
            account,
            box,
            unread,
            files,
            after,
            before,
            label,
            page_db=c if page else None,
        )
        rows = [
            decode(r)
            for r in c.execute(
                "select *"
                + sql
                + (
                    " order by json_extract(doc,'$.date') asc,id limit ? offset ?"
                    if oldest
                    else " order by json_extract(doc,'$.date') desc,id limit ? offset ?"
                ),
                (*args, size, max(0, cursor)),
            )
        ]
        if not page:
            return rows
        return {
            "items": rows,
            "snapshotAt": now(),
            "total": c.execute("select count(*)" + sql, args).fetchone()[0],
        }


def hostcheck(host):
    check(re.fullmatch(r"[\w.-]+", host or "", re.ASCII), "请填写有效的主机名")


def account_params(d):
    address = d.get("address")
    check(
        isinstance(address, str) and len(mail.addresses(address)) == 1, "请填写单个账号"
    )
    username = d.get("username", "")
    check(
        isinstance(username, str)
        and len(username) <= 320
        and username.isascii()
        and all(32 < ord(c) < 127 for c in username),
        "请核对登录名",
    )
    a = {"address": address.strip(), "username": username}
    for k in ("imap", "smtp"):
        host = d.get(k)
        check(isinstance(host, str), "请填写服务器地址")
        hostcheck(host.strip())
        port = d.get(k + "Port")
        check(type(port) is int and 0 < port < 65536, "端口不正确")
        mode = d.get(
            k + "Security", "tls" if k == "imap" or port == 465 else "starttls"
        )
        check(mode in ("tls", "starttls"), "请选择 SSL/TLS 或 STARTTLS")
        a.update({k: host.strip(), k + "Port": port, k + "Security": mode})
    check(isinstance(d.get("password"), str) and d["password"], "请填写邮箱授权码")
    return a


@app.post(api + "/accounts/test")
def test(d: dict):
    return mail.probe(account_params(d), d["password"])


@app.post(api + "/accounts")
def add(d: dict, bg: BackgroundTasks):
    a = account_params(d)
    epoch = oauth.login_epoch(a["address"])
    caps = mail.probe(a, d["password"])
    check(caps["imap"], "IMAP 连接失败，请检查配置、授权码和服务商设置")
    with db(True) as c:
        old = next(
            (
                x
                for x in items(c, "account")
                if x["address"].lower() == a["address"].lower()
            ),
            {},
        )
        check(old.get("id") != "local", "保留的本地地址")
        check(not old.get("directOwner"), "请先交还设备直连权")
        check(epoch == old.get("loginEpoch"), "邮箱已退出，请重新连接", 409)
        folders.reset_connection(c, old, a)
        obj = save(
            c,
            "account",
            dict(
                old,
                pushEpoch=uid(),
                **a,
                oauth="",
                signedOut=False,
                reauth=False,
                canSend=caps["smtp"],
                smtpChecked=now(),
                smtpStatus="验证通过" if caps["smtp"] else "发件验证未通过",
                receiveError="",
                status="准备同步",
                paused=False,
                disabled=False,
                mapping=old.get("mapping", {"inbox": "INBOX"})
                if old.get("imap") == a["imap"]
                else {"inbox": "INBOX"},
            ),
        )
        secret(c, obj["id"], d["password"])
        bg.add_task(mail.sync, obj["id"])
        return obj


@app.get(api + "/accounts/{id}/health")
def account_health(id: str):
    with db() as c:
        c.execute("begin")
        a = get(c, id, "account")
        row = c.execute(
            """with indexed as (select distinct id from words)
           select count(*),count(indexed.id) from records r left join indexed on indexed.id=r.id
           where r.kind='mail' and not r.deleted and json_extract(r.doc,'$.account')=?""",
            (id,),
        ).fetchone()
        stats = a.get("stats", {}).values()
        return {
            "total": row[0],
            "indexed": row[1],
            "remaining": sum(x.get("remaining", 0) for x in stats),
            "failed": sum(x.get("failed", 0) for x in stats),
            "errors": sum(bool(x.get("error")) for x in stats),
            "at": now(),
        }


@app.post(api + "/accounts/{id}/reindex")
def rebuild_missing(id: str):
    with db(True) as c:
        get(c, id, "account")
        missing = c.execute(
            """select * from records where kind='mail' and not deleted
        and json_extract(doc,'$.account')=? and id not in (select id from words where id is not null)
        limit 100""",
            (id,),
        ).fetchall()
        for row in missing:
            index_mail(c, row["id"], json.loads(row["doc"]))
    return {"repaired": len(missing)}


@app.post(api + "/accounts/{id}/smtp")
def smtp_check(id: str, d: dict):
    import smtplib

    with db() as c:
        a = get(c, id, "account")
        check(
            id != "local"
            and not a.get("disabled")
            and not a.get("reauth")
            and not a.get("directOwner"),
            "请先恢复账号并交还发送权",
            409,
        )
        check(a["rev"] == d.get("rev"), "账号已变化，请刷新", 409)
    try:
        conn = mail.smtp(a, oauth.credential(a))
        conn.close()
        allowed, status = True, "验证通过"
    except smtplib.SMTPAuthenticationError as exc:
        allowed, status = (
            (False, "授权失败，请核对发件权限")
            if exc.smtp_code >= 500
            else (a.get("canSend", False), "暂时无法验证，请稍后再试")
        )
    except (OSError, ValueError, EOFError):
        allowed, status = (
            a.get("canSend", False),
            "连接异常，请核对网络、端口与加密方式",
        )
    with db(True) as c:
        return save(
            c, "account", dict(a, canSend=allowed, smtpChecked=now(), smtpStatus=status)
        )


@app.post(api + "/accounts/{id}/identities")
def remember_identity(id: str, body: dict):
    with db(True) as c:
        a = get(c, id, "account")
        check(a["rev"] == body.get("rev"), "邮箱已更新，请重新选择", 409)
        check(a.get("canSend") and not a.get("disabled"), "此邮箱不能发送")
        recipient = body.get("recipient")
        check(
            isinstance(recipient, str)
            and len(recipient) <= 320
            and re.fullmatch(r"[^\s,;<>@]+@[^\s,;<>@]+", recipient),
            "请核对收件人地址",
        )
        recipient = recipient.casefold()
        identity = body.get("identity")
        prefs = dict(a.get("preferredFrom", {}))
        if identity:
            check(identity in (a.get("alias"), a["address"]), "发件身份已变更")
            prefs[recipient] = identity
        else:
            prefs.pop(recipient, None)
        check(len(prefs) <= 200, "每个邮箱最多记住 200 个联系人")
        return save(c, "account", dict(a, preferredFrom=prefs))


@app.post(api + "/drafts/sources")
def draft_sources(body: dict):
    with db() as c:
        return mail.source_check(c, body)


def impact(c, a):
    aid = a["id"]
    entries = c.execute(
        """
    select id,kind,rev,json_array_length(doc,'$.files') n, json_extract(doc,'$.note') is not null and length(json_extract(doc,'$.note'))>0 noted
    from records where not deleted and kind in ('mail','rule','profile','recipientGroup','draft') and json_extract(doc,'$.account')=? order by id""",
        (aid,),
    ).fetchall()
    queued = c.execute(
        "select id,state from deliveries where state in ('hold','sending','unknown') and json_extract(payload,'$.account')=? order by id",
        (aid,),
    ).fetchall()
    import hashlib

    digest = hashlib.sha256(
        json.dumps(
            [
                a["rev"],
                [(x["id"], x["rev"]) for x in entries],
                [tuple(x) for x in queued],
            ]
        ).encode()
    ).hexdigest()
    return {
        **{
            k: sum(r["kind"] == k for r in entries)
            for k in ("mail", "profile", "recipientGroup", "rule", "draft")
        },
        "files": sum(x["n"] or 0 for x in entries if x["kind"] == "mail"),
        "notes": sum(x["noted"] for x in entries if x["kind"] == "mail"),
        "blocked": sum(x["state"] != "hold" for x in queued),
        "holds": sum(x["state"] == "hold" for x in queued),
        "version": digest,
    }


@app.get(api + "/accounts/{id}/impact")
def account_impact(id: str):
    with db() as c:
        c.execute("begin")
        return impact(c, get(c, id, "account"))


@app.post(api + "/accounts/{id}/manage")
def manage(id: str, d: dict, bg: BackgroundTasks):
    check(id != "local", "本地邮箱不支持此操作")
    with db(True) as c:
        a = get(c, id, "account")
        check(not a.get("disabled"), "请重新保存邮箱授权码")
        check(a["rev"] == d.get("rev"), "设置已变化，请刷新后重试", 412)
        action = d["action"]
        check(not a.get("reauth") or action == "disable", "请先重新授权", 409)
        if action == "mapping":
            a["mapping"] = folders.validate(d.get("mapping"), a.get("catalog", []))
            a["stats"] = {}
        elif action == "push":
            check(type(d.get("enabled")) is bool, "请确认是否启用监听")
            a.update(push=d["enabled"], pushEpoch=uid())
        elif action == "pause":
            a.update(paused=True, status="已暂停收信")
        elif action == "resume":
            a.update(paused=False, status="准备同步")
        elif action == "disable":
            discard = d.get("discard", [])
            check(
                isinstance(discard, list)
                and all(x in ("rule", "profile", "recipientGroup") for x in discard),
                "请选择有效的留存范围",
            )
            if discard or "version" in d:
                check(
                    impact(c, a)["version"] == d.get("version"),
                    "邮箱内容或投递状态已变化，请重新预览",
                    409,
                )
            for kind in ("rule", "profile", "recipientGroup"):
                for item in items(c, kind):
                    if item.get("account") != id:
                        continue
                    if kind in discard:
                        save(c, kind, item, True)
                    elif kind == "rule" and item.get("enabled"):
                        save(c, kind, dict(item, enabled=False))
            pending = c.execute(
                """select id,state from deliveries where state in ('hold','sending','unknown') and json_extract(payload,'$.account')=?""",
                (id,),
            ).fetchall()
            check(
                all(r["state"] == "hold" for r in pending),
                "请先核对正在投递或结果未知的发件记录",
                409,
            )
            for r in pending:
                mail.cancel(c, r["id"])
            c.execute("delete from vault where id=?", (id,))
            c.execute(
                """delete from document_queue where mid in (select id from records where kind='mail' and json_extract(doc,'$.account')=?)""",
                (id,),
            )
            a.update(
                paused=True,
                directOwner="",
                loginEpoch=uid(),
                disabled=True,
                canSend=False,
                routes={},
                backups={},
                styles={},
                preferredFrom={},
                allowText=False,
                policyRev=a.get("policyRev", 0) + 1,
                status="已停用 · 只保留历史资料",
            )
        else:
            raise HTTPException(400, "未知账号操作")
        if not a.get("paused") and action != "push":
            bg.add_task(mail.sync, id)
        return save(c, "account", a)


@app.post(api + "/accounts/{id}/sync")
def sync(id: str, bg: BackgroundTasks):
    with db() as c:
        get(c, id, "account")
    if id != "local":
        bg.add_task(mail.sync, id)
    return {"ok": True}


@app.post(api + "/uploads")
def upload(file: UploadFile):
    raw = file.file.read(26 * 1024 * 1024)
    check(len(raw) <= 25 * 1024 * 1024, "单文件上限为 25 MB")
    with db(True) as c:
        resources.validate_size(c, len(raw))
        return assets.register(c, mail.blob(c, raw, file.filename or "附件"))


@app.post(api + "/import")
def load_eml(file: UploadFile):
    raw = file.file.read(26 * 1024 * 1024)
    check(
        len(raw) <= 25 * 1024 * 1024 and b":" in raw[:5000],
        "请导入不超过 25MB 的 EML 文件",
    )
    with db(True) as c:
        return get(c, mail.ingest(c, raw, "local"))


@app.get(api + "/files/{hash}")
def file(hash: str, mid: str = ""):
    with db() as c:
        assets.require(c, hash, mid, raw=True)
        return Response(
            mail.read(c, hash),
            media_type="application/octet-stream",
            headers={"Content-Disposition": "attachment"},
        )


@app.post(api + "/exports")
def export(d: dict):
    buf = io.BytesIO()
    manifest = []
    with db() as c, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for id in set(d["ids"]):
            m = get(c, id, "mail")
            assets.available(c, m)
            for n, f in enumerate(
                [{"name": "original.eml", "hash": m["raw"]}] + m["files"]
            ):
                name = id + "/" + str(n) + "-" + f["name"]
                z.writestr(name, mail.read(c, f["hash"]))
                manifest.append({"path": name, "sha256": f["hash"]})
            if d.get("notes"):
                z.writestr(id + "/note.txt", m.get("note", ""))
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return Response(buf.getvalue(), media_type="application/zip")


@app.put(api + "/records/{kind}/{id}")
def change(kind: str, id: str, d: dict):
    fields = {
        "profile": "account addresses company project",
        "recipientGroup": "account addresses title",
        "task": "title source due done lane person eventId deskNote deskFile deskDevice promiseRef repeatDays remindAfter",
        "event": "title start end place url offset details cancelled source eventType",
        "collection": "title members note expires",
        "rule": "title sender phrase account effect enabled expires weekday exactSender level",
        "template": "title body subject",
        "minutes": "title eventId body",
        "draft": "to cc bcc subject body account files source sourceRev follow followHours switchConfirmed contextVersion contextCursor rich schedule scheduleZone scheduleWall senderAlias signature questions skippedQuestions citations sourceCheck",
        "mail": "seen star note box done snooze tags priority category",
        "account": "routes backups allowText displayName signature alias replyAddress color reminderOffset accountGroup",
    }
    check(kind in fields and re.fullmatch("[a-zA-Z0-9-]{1,80}", id), "不支持此操作")
    with db(True) as c:
        prev = find(c, id, kind)
        check(prev or not d.get("rev"), "此版本已移除，请复制为新记录", 412)
        if kind in ("mail", "account"):
            check(prev, "记录已移除", 404)
        check(not (prev or {}).get("locked"), "已提交发件箱，无法修改", 409)
        obj = dict(prev or {}, id=id, rev=d.get("rev", 0))
        obj.update({k: d[k] for k in fields[kind].split() if k in d})
        if kind == "event" and prev:
            check(not host.in_flight(c, id), "会议通知投递中或结果待核对", 409)
            check(
                not (prev.get("guests") and (d.get("delete") or d.get("cancelled"))),
                "请先向参会人发出取消通知",
                409,
            )
        if kind == "event" and prev and prev.get("calUid"):
            check(not prev.get("cancelled"), "会议已取消", 409)
            check(not d.get("delete"), "外部邀请请使用出席状态管理")
            check(
                type(obj.get("offset")) is int and -1 <= obj["offset"] <= 10080,
                "提醒时间无效",
            )
            return save(
                c,
                "event",
                dict(
                    prev,
                    rev=obj["rev"],
                    offset=obj["offset"],
                    extraOffsets=[],
                    reminderDevice="",
                ),
            )
        if d.get("delete"):
            check(
                kind
                in (
                    "draft",
                    "task",
                    "event",
                    "collection",
                    "rule",
                    "template",
                    "minutes",
                    "profile",
                    "recipientGroup",
                ),
                "不能移除此记录",
            )
            check(prev, "已移除", 404)
            if kind == "event" and "seq" in obj:
                obj["cancelled"] = True
            else:
                return save(c, kind, obj, True)
        if kind == "mail":
            check(
                obj["box"] in ("inbox", "archive", "trash", "sent", "remoteDraft"),
                "未知文件夹",
            )
        if kind == "collection":
            members = obj.setdefault("members", [])
            check(
                isinstance(members, list)
                and len(members) <= 2000
                and all(
                    isinstance(k, str)
                    and re.fullmatch(r"[a-zA-Z0-9-]{1,80}/(?:mail|[a-f0-9]{64})", k)
                    for k in members
                ),
                "无效资料引用或超过 2000 项",
            )
            obj["members"] = list(dict.fromkeys(members))
            prior = (prev or {}).get("refs", {})
            refs = {}
            for key in obj["members"]:
                if key in prior:
                    refs[key] = prior[key]
                    continue
                mid, h = key.split("/")
                m = get(c, mid, "mail")
                if h != "mail":
                    library.source(c, mid, h)
                refs[key] = {
                    "subject": m["subject"],
                    "account": m["account"],
                    "sender": m["sender"],
                    "rev": m["rev"],
                    "date": m["date"],
                    "raw": m["raw"],
                }
            obj["refs"] = refs
        if kind == "rule":
            for key in ("sender", "phrase", "title", "account"):
                check(isinstance(obj.get(key, ""), str), "规则文本格式不正确")
                obj[key] = obj.get(key, "").strip()
            check(obj["sender"] or obj["phrase"], "请填写发件人或关键词")
            obj["title"] = obj["title"] or obj["sender"] or obj["phrase"]
            check(type(obj.get("enabled", False)) is bool, "规则开关格式不正确")
            check(
                obj.get("effect")
                in (
                    "star",
                    "mute",
                    "archive",
                    "desktop",
                    "watch",
                    "priority",
                    "digest",
                    "invoice",
                    "translation",
                ),
                "未知规则",
            )
            check(type(obj.get("exactSender", False)) is bool, "请核对匹配选项")
            automatic.authorize(c, obj, d)
            rules.configure(obj, prev)
        if kind == "mail" and "priority" in d:
            check(type(d["priority"]) is int and -1 <= d["priority"] <= 3, "优先级无效")
            if prev.get("priority") != obj["priority"]:
                rules.priority_trail(obj, prev.get("priority"), "手动调整")
        if kind in ("profile", "recipientGroup"):
            check(
                isinstance(obj.get("account"), str)
                and (not prev or prev["account"] == obj["account"]),
                "不能跨邮箱合并",
            )
            account = get(c, obj["account"], "account")
            check(not account.get("disabled"), "邮箱已停用", 409)
            addresses = obj.get("addresses")
            check(
                isinstance(addresses, list)
                and 1 <= len(addresses) <= (100 if kind == "recipientGroup" else 20)
                and all(
                    isinstance(x, str) and len(x) <= 320 and len(mail.addresses(x)) == 1
                    for x in addresses
                ),
                "请检查联系人地址",
            )
            obj["addresses"] = list(
                dict.fromkeys(x.strip().casefold() for x in addresses)
            )
        if kind == "recipientGroup":
            name = obj.get("title")
            check(
                isinstance(name, str)
                and 1 <= len(name.strip()) <= 60
                and name.isprintable(),
                "群组名称限 1 至 60 字",
            )
            obj["title"] = name.strip()
            check(
                not any(
                    g["id"] != id
                    and g["account"] == obj["account"]
                    and g["title"].casefold() == obj["title"].casefold()
                    for g in items(c, kind)
                ),
                "此邮箱已有同名群组",
                409,
            )
        if kind == "profile":
            check(
                all(
                    isinstance(obj.get(k, ""), str) and len(obj.get(k, "")) <= 120
                    for k in ("company", "project")
                ),
                "公司和项目最多120字",
            )
            for profile in items(c, "profile"):
                if profile["id"] != id and profile["account"] == obj["account"]:
                    check(
                        not set(obj["addresses"]).intersection(profile["addresses"]),
                        "此地址已归入其他档案，请先拆分",
                        409,
                    )
        if kind == "minutes":
            check(isinstance(obj.get("eventId"), str), "请选择关联日程")
            event = get(c, obj["eventId"], "event")
            check(not prev or prev["eventId"] == event["id"], "不能更换纪要的会议", 409)
            check(
                isinstance(obj.get("body"), str)
                and 0 < len(obj["body"].strip()) <= 64000,
                "请填写纪要，最多64000字",
            )
            if not prev:
                check(
                    not c.execute(
                        "select 1 from records where kind='minutes' and not deleted and json_extract(doc,'$.eventId')=?",
                        (event["id"],),
                    ).fetchone(),
                    "会议已有纪要，请刷新后合并版本",
                    409,
                )
            obj["title"] = event["title"]
        if kind == "task":
            check(
                not prev or obj.get("source") == prev.get("source"), "不能更换关联原信"
            )
            followup.initialize(c, obj)
        if kind == "draft":
            check(
                type(obj.get("followHours", 24)) is int
                and 1 <= obj.get("followHours", 24) <= 720,
                "请设置1至720小时的跟进时间",
            )
            for field in ("to", "cc", "bcc", "subject", "body"):
                obj.setdefault(field, "")
            obj.setdefault("files", [])
            get(c, obj.get("account"), "account")
            for k in ["subject", "to", "cc", "bcc"]:
                check(not re.search("[\r\n]", obj.get(k, "")), "标题或地址中包含换行")
            size = 0
            for f in obj.get("files", []):
                assets.require(c, f["hash"], f.get("originId", ""))
                row = c.execute(
                    "select length(content) from blobs where hash=?", (f["hash"],)
                ).fetchone()
                check(row, "附件缺失")
                size += row[0]
            check(size <= 25 * 1024 * 1024, "附件合计超过 25MB")
        if kind in ("task", "event", "collection"):
            check(obj.get("title", "").strip(), "请填写标题")
        if kind == "event":
            check(
                obj.get("eventType", "meeting") in ("meeting", "appointment", "travel"),
                "未知日程类型",
            )
            if prev and prev.get("place", "") != obj.get("place", ""):
                obj["previousPlace"] = prev.get("place", "")
            if prev and prev.get("start") != obj.get("start"):
                obj["previousStart"] = prev.get("start")
            if prev and obj.get("offset") != prev.get("offset"):
                obj.update(extraOffsets=[], reminderDevice="")
            check(
                isinstance(obj.get("start"), int) and isinstance(obj.get("end"), int),
                "请填写日期和时间",
            )
            check(obj["end"] > obj["start"], "结束时间应晚于开始时间")
            try:
                return calendar.personal(c, obj, d)
            except (TypeError, ValueError, OverflowError, OSError):
                raise HTTPException(400, "请检查日程时区和起止时间")
        if kind == "account":
            group = obj.get("accountGroup", "")
            check(
                isinstance(group, str)
                and len(group) <= 30
                and not re.search(r"[\r\n]", group),
                "分组名称最多30字",
            )
            obj["accountGroup"] = group.strip()
            if obj.get("alias") != prev.get("alias"):
                obj["preferredFrom"] = {
                    k: v
                    for k, v in prev.get("preferredFrom", {}).items()
                    if v == obj["address"]
                }
            check(
                type(obj.get("reminderOffset", 15)) is int
                and obj.get("reminderOffset", 15)
                in (-1, 0, 1, 5, 10, 15, 30, 60, 1440),
                "默认提醒无效",
            )
            for k in ("alias", "replyAddress"):
                if obj.get(k):
                    check(len(mail.addresses(obj[k])) == 1, "只支持一个地址")
            if obj.get("displayName"):
                check(
                    not re.search("[\\r\\n]", obj["displayName"]), "显示名称不可含换行"
                )
            check(not obj.get("disabled"), "邮箱已停用", 409)
            if obj.get("alias") != prev.get("alias") and prev.get("styles"):
                obj["styles"] = {
                    k: v for k, v in prev["styles"].items() if k == prev["address"]
                }
                obj["policyRev"] = prev.get("policyRev", 0) + 1
            if any(
                obj.get(k) != prev.get(k) for k in ("allowText", "routes", "backups")
            ):
                obj["policyRev"] = prev.get("policyRev", 0) + 1
            check(isinstance(obj.get("allowText", False), bool), "授权格式不正确")
            models.policy(c, obj)
        saved = save(c, kind, obj)
        if kind == "mail" and prev["box"] != saved["box"]:
            rules.observe(c, saved, prev)
            agent.manual(c, [(prev, saved)])
        return saved


@app.post(api + "/batch")
def batch(d: dict):
    check(0 < len(d["items"]) <= 200, "每批最多 200 封")
    with db(True) as c:
        changes = [change_inside(c, r) for r in d["items"]]
        agent.manual(c, changes)
        return [saved for _, saved in changes]


def change_inside(c, d):
    m = get(c, d["id"], "mail")
    check(d["box"] in ("inbox", "archive", "trash"), "不能移到此目录")
    saved = save(c, "mail", dict(m, rev=d["rev"], box=d["box"]))
    rules.observe(c, saved, m)
    return m, saved


@app.post(api + "/events/{id}/respond")
def respond(id: str, d: dict):
    with db(True) as c:
        return calendar.respond(c, id, d)


@app.post(api + "/send-intents")
def send(d: dict):
    check(d.get("confirmed") is True, "请确认收件人与内容")
    with db(True) as c:
        return mail.queue(c, d["id"], d["rev"])


@app.post(api + "/send-intents/{id}/cancel")
def cancel(id: str):
    with db(True) as c:
        return mail.cancel(c, id)


@app.post(api + "/send-intents/{id}/review")
def review(id: str, d: dict):
    with db(True) as c:
        row = c.execute(
            "select * from deliveries where id=? and state='unknown'", (id,)
        ).fetchone()
        check(row, "该记录已处理", 409)
        payload = json.loads(row["payload"])
        check(
            not payload.get("offlineUntil") or now() > payload["offlineUntil"] + 120000,
            "设备仍有离线发送权，请等到期后再核对",
            409,
        )
        check(
            now() - payload.get("claimedAt", 0) > 120000,
            "设备可能仍在投递，请等待两分钟后核对",
            409,
        )
        draft = get(c, row["draft"], "draft")
        sent = d.get("sent")
        check(
            sent or not json.loads(row["payload"]).get("sentEvidence", {}).get("found"),
            "已发现已发副本，不能按未发恢复草稿",
            409,
        )
        check(isinstance(sent, bool), "请先核对")
        if sent:
            calendar.record_answer(c, draft)
        save(c, "draft", dict(draft, locked=None), sent or bool(draft.get("rsvp")))
        c.execute(
            "update deliveries set state=?,result=? where id=?",
            (
                "reviewed",
                "人工核对已发"
                if sent
                else (
                    "已核对未发，请从日程重新答复"
                    if draft.get("rsvp")
                    else "人工核对未发，已恢复草稿"
                ),
                id,
            ),
        )
        return {"ok": True}


app.include_router(models.router, prefix=api)
app.include_router(replies.router, prefix=api)

if os.getenv("NAS_DEMO_SESSION") == "1":
    from .workday import advance

    app.post(api + "/demo/advance")(advance)


if (ROOT / "dist").exists():
    app.mount("/", StaticFiles(directory=ROOT / "dist", html=True))
