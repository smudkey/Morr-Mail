import hashlib
import imaplib
import json
import mimetypes
import re
import smtplib
import ssl
import threading
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formatdate, make_msgid, parseaddr, parsedate_to_datetime

from bs4 import BeautifulSoup

from . import assets, calendar, followup, oauth, outcomes, threads
from .calendar import instant, invitations
from .store import check, db, get, log, now, save, uid


def blob(c, content, name):
    h = hashlib.sha256(content).hexdigest()
    c.execute("insert or ignore into blobs values(?,?)", (h, content))
    return {
        "hash": h,
        "name": name.split("/")[-1].split("\\")[-1][:240] or "附件",
        "size": len(content),
    }


def read(c, h):
    r = c.execute("select content from blobs where hash=?", (h,)).fetchone()
    check(r, "文件不存在", 404)
    return r[0]


def ingest(c, raw, account, folder="inbox", seen=False, parent=None):
    ref = blob(c, raw, "original.eml")["hash"]
    old = c.execute(
        "select * from records where kind='mail' and json_extract(doc,'$.raw')=? and json_extract(doc,'$.account')=?",
        (ref, account),
    ).fetchone()
    if old:
        return old["id"]
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    if folder == "sent" and msg.get("Message-ID"):
        local = c.execute(
            """select id from records where kind='mail' and not deleted and json_extract(doc,'$.account')=?
        and json_extract(doc,'$.box')='sent' and json_extract(doc,'$.messageId')=? and json_extract(doc,'$.subject')=?""",
            (account, str(msg["Message-ID"]), str(msg.get("subject", "")) or "无主题"),
        ).fetchone()
        if local:
            return local["id"]
    name, address = parseaddr(str(msg.get("From", "")))
    part = msg.get_body(preferencelist=("plain", "html"))
    body = ""
    if part:
        try:
            body = part.get_content()
        except (LookupError, ValueError):
            body = (part.get_payload(decode=True) or b"").decode("utf8", "replace")
        if part.get_content_type() == "text/html":
            body = BeautifulSoup(body, "html.parser").get_text(" ", strip=True)
    files = []
    calendars = []
    for p in msg.walk():
        if p.is_multipart() or p is part:
            continue
        data = p.get_payload(decode=True) or b""
        fname = p.get_filename() or "附件" + (
            mimetypes.guess_extension(p.get_content_type()) or ".bin"
        )
        if p.get_content_type() == "text/calendar" or fname.lower().endswith(".ics"):
            calendars.append(data)
        if (
            p.get_filename()
            or p.get_content_disposition() == "attachment"
            or p.get_content_type() == "text/calendar"
        ):
            files.append(blob(c, data, fname))
    try:
        date = instant(parsedate_to_datetime(msg["date"]))
    except (ValueError, TypeError, OverflowError, OSError, AttributeError, IndexError):
        date = now()
    subject = str(msg.get("subject", "")) or "无主题"
    obj = {
        "account": account,
        "raw": ref,
        "sender": name or address,
        "address": address,
        "to": str(msg.get("to", "")),
        "cc": str(msg.get("cc", "")),
        "subject": subject,
        "body": body,
        "date": date,
        "files": files,
        "box": folder,
        "seen": seen,
        "messageId": str(msg.get("message-id", "")),
        "mailingList": bool(msg.get("list-unsubscribe") or msg.get("list-id")),
        "star": False,
    }
    from . import rules

    obj.update(threads.headers(msg))
    obj.update(rules.classify(obj))
    obj["automatic"] = (
        msg.get_content_type() == "multipart/report"
        or bool(msg.get("X-Autoreply") or msg.get("X-Autorespond"))
        or str(msg.get("auto-submitted", "no")).lower() != "no"
        or bool(
            re.search(
                "自动回复|out of office|auto.reply|automatic reply|无法送达|delivery status notification|undeliverable",
                subject,
                re.IGNORECASE,
            )
        )
    )
    m = save(c, "mail", obj)
    threads.link(c, m, parent)
    for data in calendars if folder == "inbox" else []:
        try:
            invitations(c, data, m)
        except Exception:  # noqa: BLE001 - isolate untrusted calendar parser failures from mail ingestion
            log(c, "邀请解析失败，请查看原始附件", m["id"])
    rules.on_mail(c, m)
    return m["id"]


def imap(a, p):
    secure = ssl.create_default_context()
    upgrade = a.get("imapSecurity", "tls") == "starttls"
    box = (
        imaplib.IMAP4(a["imap"], a["imapPort"], timeout=20)
        if upgrade
        else imaplib.IMAP4_SSL(a["imap"], a["imapPort"], ssl_context=secure, timeout=20)
    )
    try:
        if upgrade:
            box.starttls(ssl_context=secure)
        if a.get("oauth"):
            box.authenticate(
                "XOAUTH2",
                lambda challenge: b"" if challenge else auth_string(a, p).encode(),
            )
        else:
            box.login(a.get("username") or a["address"], p)
        # Some NetEase servers require RFC 2971 identification before SELECT.
        if "ID" in getattr(box, "capabilities", ()) and a["imap"].lower() in {
            "imap.163.com",
            "imap.126.com",
            "imap.yeah.net",
            "imap.qiye.163.com",
            "imap.vip.163.com",
        }:
            name = "Morr Mail" if oauth.standalone() else "NAS Mail"
            box.xatom("ID", f'("name" "{name}" "version" "1.0")')
    except Exception:
        box.shutdown()
        raise
    return box


def auth_string(a, p):
    return "user=" + a["address"] + "\x01auth=Bearer " + p + "\x01\x01"


def smtp(a, p):
    secure = ssl.create_default_context()
    implicit = (
        a.get("smtpSecurity", "tls" if a["smtpPort"] == 465 else "starttls") == "tls"
    )
    if implicit:
        s = smtplib.SMTP_SSL(a["smtp"], a["smtpPort"], timeout=20, context=secure)
    else:
        s = smtplib.SMTP(a["smtp"], a["smtpPort"], timeout=20)
    try:
        if not implicit:
            s.starttls(context=secure)
        if a.get("oauth"):
            s.ehlo()
            s.auth(
                "XOAUTH2",
                lambda challenge=None: auth_string(a, p) if challenge is None else "",
            )
        else:
            s.login(a.get("username") or a["address"], p)
    except Exception:
        s.close()
        raise
    return s


def probe(a, p):
    res = {}
    for channel, connect in [("imap", imap), ("smtp", smtp)]:
        try:
            with connect(a, p):
                pass
            res[channel] = True
        except (imaplib.IMAP4.error, OSError, ValueError, EOFError):
            res[channel] = False
    return res


busy = set()
guard = threading.Lock()
# The worker consumes these deadlines; no extra worker or connection while idle.
_catchup = {}


def due_arrivals():
    with guard:
        instant = now()
        ready = [
            key for key, due in _catchup.items() if due <= instant and key not in busy
        ]
        for key in ready:
            del _catchup[key]
        return ready


def sync(id):
    from . import folders, resources

    with guard:
        if id in busy:
            return
        busy.add(id)
        _catchup.pop(id, None)
    try:
        with db() as c:
            a = get(c, id, "account")
            limits = resources.plan(c)
            if a.get("paused") or a.get("disabled"):
                return
        reason = resources.blocked(limits, resources.usage())
        stats = {}
        issue = ""
        catalog = a.get("catalog", [])
        try:
            with imap(a, oauth.credential(a)) as b:
                catalog = folders.discover(b)
                mapping = a.get("mapping", {"inbox": "INBOX"})
                for role in sorted(mapping, key=lambda k: k != "inbox"):
                    wire = mapping[role]
                    try:
                        stats[role] = folders.pull(
                            b, a, wire, role, ingest, limits["batch"], reason
                        )
                    except imaplib.IMAP4.abort:
                        raise
                    except InterruptedError:
                        return
                    except (
                        ValueError,
                        imaplib.IMAP4.error,
                        StopIteration,
                        AttributeError,
                    ):
                        stats[role] = {"error": "无法读取，请核对映射"}
            failures = sum(
                bool(x.get("error") or x.get("failed")) for x in stats.values()
            )
            remaining = sum(x.get("remaining", 0) for x in stats.values())
            status = (
                f"{failures} 个目录同步异常"
                if failures
                else (
                    f"新信已检查 · 暂缓回填 {remaining} 封"
                    if remaining
                    and reason
                    and not any(x.get("newRemaining") for x in stats.values())
                    else f"同步中 · 剩余 {remaining} 封"
                    if remaining
                    else "已同步"
                )
            )
        except imaplib.IMAP4.abort:
            issue = "network"
            status = "收信连接中断，请稍后同步"
        except imaplib.IMAP4.error:
            issue = "auth"
            status = "收信被拒绝，请核对邮箱授权"
        except Exception:  # noqa: BLE001 - account sync worker boundary, never expose protocol details
            issue = "network"
            status = "同步中断，请检查网络及邮箱授权"
        with db(True) as c:
            current = get(c, id, "account")
            if current["rev"] != a["rev"]:
                return
            if status.startswith(("已同步", "同步中 ·", "新信已检查")):
                current["lastSuccess"] = now()
            count = sum(x.get("fetched", 0) for x in stats.values())
            save(
                c,
                "account",
                dict(
                    current,
                    status=status,
                    checked=now(),
                    catalog=catalog,
                    stats=stats or current.get("stats", {}),
                    receiveError=issue,
                ),
            )
            if count:
                log(c, f"{a['address']} 拉取 {count} 封邮件")
        if not issue and any(
            x.get("newRemaining") and x.get("new") and not x.get("failed")
            for x in stats.values()
        ):
            with guard:
                _catchup[id] = now() + 5000
    finally:
        with guard:
            busy.discard(id)


def addresses(field):
    if not field.strip():
        return []
    parts = [x.strip() for x in re.split("[,，;；]", field)]
    check(
        all(
            re.fullmatch(r"[\w.+%~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+", s, re.ASCII)
            for s in parts
        ),
        "请输入完整邮箱地址，多个地址用逗号分隔",
    )
    return parts


def body_text(d):
    return d["body"] + ("\n\n-- \n" + d["signature"] if d.get("signature") else "")


def message(c, a, d):
    msg = EmailMessage()
    from email.utils import formataddr

    address = d.get("senderAlias") or a["address"]
    check(
        address == a["address"] or address == a.get("alias"),
        "发件别名已变化，请重新选择",
    )
    msg["From"] = formataddr((a.get("displayName", ""), address))
    if a.get("replyAddress") and not d.get("rsvp"):
        msg["Reply-To"] = a["replyAddress"]
    to = addresses(d["to"])
    cc = addresses(d.get("cc", ""))
    bcc = addresses(d.get("bcc", ""))
    check(to or cc or bcc, "请填写收件人")
    msg["To"] = ", ".join(to) if to else "undisclosed-recipients:;"
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg["Subject"] = d["subject"]
    msg["Message-ID"] = d.get("wireId") or make_msgid()
    msg["Date"] = formatdate(localtime=True)
    if d.get("source"):
        parent = get(c, d["source"], "mail")
        if parent.get("messageId") and not re.search("[\r\n]", parent["messageId"]):
            msg["In-Reply-To"] = parent["messageId"]
            msg["References"] = " ".join(
                parent.get("refs", [])[-20:] + [parent["messageId"]]
            )
    from .studio import render

    body = body_text(d)
    msg.set_content(body)
    if d.get("rich"):
        msg.add_alternative(render(body), subtype="html")
    if d.get("rsvp"):
        check(calendar.current(c, d), "会议版本已更新", 409)
        invite = get(c, d["rsvp"], "event")
        method = d.get("hostMethod", "REPLY")
        if method == "REPLY":
            content = calendar.reply_ics(invite, a["address"], d["answer"])
        else:
            from .host import encode

            content = encode(invite, a["address"], d["guests"], method, d["hostSeq"])
        msg.add_attachment(
            content,
            maintype="text",
            subtype="calendar",
            params={"method": method, "charset": "utf-8"},
            filename=method.lower() + ".ics",
        )
    for f in d.get("files", []):
        assets.require(c, f["hash"], f.get("originId", ""))
        if f.get("originId"):
            original = get(c, f["originId"], "mail")
            check(
                any(
                    x["hash"] == f["hash"] and x["name"] == f["name"]
                    for x in original["files"]
                ),
                "附件来源已变化，请重新选择",
                409,
            )
        typ = mimetypes.guess_type(f["name"])[0] or "application/octet-stream"
        msg.add_attachment(
            read(c, f["hash"]),
            maintype=typ.split("/")[0],
            subtype=typ.split("/")[1],
            filename=f["name"],
        )
    envelope = {x.casefold(): x for x in reversed(to + cc + bcc)}
    recipients = list(reversed(envelope.values()))
    outcomes.exclude_previous(c, d, envelope)
    return msg, recipients


def review_schedule(d):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    if not d.get("scheduleWall"):
        return
    try:
        check(
            type(d.get("schedule")) is int and d["schedule"] > 0, "请确认具体预约时间"
        )
        zone = ZoneInfo(d["scheduleZone"])
        actual = datetime.fromtimestamp(d["schedule"] / 1000, zone).strftime(
            "%Y-%m-%dT%H:%M"
        )
        check(actual == d["scheduleWall"], "时区和预约时间不一致，请重新选择")
    except (ValueError, TypeError, KeyError, OSError, OverflowError):
        check(False, "请核对预约时区和时间")


def source_check(c, d):
    keys = set()
    for refs, field in (
        (d.get("files", []), "originId"),
        (d.get("citations", []), "id"),
    ):
        check(isinstance(refs, list) and len(refs) <= 500, "请核对引用清单")
        for entry in refs:
            check(isinstance(entry, dict), "引用格式无效")
            mid = entry.get(field)
            if mid:
                check(isinstance(mid, str), "请核对引用来源")
                keys.add(mid)
    a = get(c, d["account"], "account")
    target = a.get("accountGroup") or "未分组"
    sources = []
    for mid in sorted(keys):
        origin = get(c, mid, "mail")
        assets.available(c, origin)
        if origin["account"] == a["id"]:
            continue
        other = get(c, origin["account"], "account")
        group = other.get("accountGroup") or "未分组"
        sources.append(
            {
                "id": mid,
                "subject": origin["subject"],
                "address": other["address"],
                "group": group,
                "cross": target != group,
            }
        )
    proof = (
        hashlib.sha256(
            json.dumps(
                [
                    target,
                    a["id"],
                    d.get("senderAlias") or "",
                    d.get("to") or "",
                    d.get("cc") or "",
                    d.get("bcc") or "",
                    sources,
                ],
                sort_keys=True,
            ).encode()
        ).hexdigest()
        if sources
        else ""
    )
    return {"proof": proof, "sources": sources, "target": target}


def verified_sources(c, d):
    from fastapi import HTTPException

    try:
        if d.get("expense"):
            from .expenses import valid

            if not valid(c, d):
                return False
        for ref in d.get("files", []):
            assets.require(c, ref["hash"], ref.get("originId", ""))
        proof = source_check(c, d)["proof"]
    except HTTPException:
        return False
    return proof == (d.get("sourceCheck") or "")


def queue(c, id, rev):
    old = c.execute(
        "select id,state,due from deliveries where draft=? and rev=?", (id, rev)
    ).fetchone()
    if old:
        return dict(old)
    d = get(c, id, "draft")
    check(d["rev"] == rev, "草稿已更新，请确认新版", 412)
    a = get(c, d["account"], "account")
    check(a.get("canSend"), "当前账号只读")
    check(not d.get("locked"), "已经提交", 409)
    if d.get("source"):
        src = get(c, d["source"], "mail")
        check(src["account"] == a["id"] or d.get("switchConfirmed"), "请复核发件身份")
        check(src["rev"] == d.get("sourceRev"), "原信有更新，请重新核对", 409)
        ctx = threads.context(c, d["source"])
        check(
            d.get("contextVersion") == ctx["version"], "会话有新回复，请重新核对", 409
        )
    check(
        verified_sources(c, d),
        "报销资料已变化，请先回报销任务重新核对"
        if d.get("expense")
        else "跨邮箱资料或收件范围已变化，请重新确认",
        409,
    )
    d.pop("directOwner", None)
    if a.get("directOwner"):
        check(
            c.execute(
                "select 1 from devices where id=?", (a["directOwner"],)
            ).fetchone(),
            "指定设备已移除，请先交还 NAS 发送权",
            409,
        )
        check(
            not d.get("schedule") and not d.get("rsvp"),
            "定时发送及会议通知请先交还 NAS 发送权",
        )
        d["directOwner"] = a["directOwner"]
    d["wireId"] = make_msgid()
    d["wireFrom"] = a["address"]
    msg, _ = message(c, a, d)
    d["wireSize"] = len(msg.as_bytes(policy=policy.SMTP))
    if a.get("directOwner"):
        check(
            d["wireSize"] <= 8 * 1024**2,
            "直连邮件编码后超过8 MB，请减少附件或交还NAS发送权",
        )
    key = uid()
    review_schedule(d)
    due = now() + 10000
    if d.get("schedule"):
        check(
            type(d["schedule"]) is int and d["schedule"] >= due,
            "定时发送需至少提前 10 秒",
        )
        due = d["schedule"]
    d["senderProfile"] = [a.get(k) for k in ("alias", "displayName", "replyAddress")]
    c.execute(
        "insert into deliveries values(?,?,?,'hold',?,?,?)",
        (key, id, rev, due, json.dumps(d), ""),
    )
    save(c, "draft", dict(d, locked=key))
    return {"id": key, "state": "hold", "due": due}


def cancel(c, id):
    row = c.execute("select * from deliveries where id=?", (id,)).fetchone()
    check(row and row["state"] == "hold", "无法撤销，请检查投递状态", 409)
    c.execute("update deliveries set state='cancelled' where id=?", (id,))
    d = get(c, row["draft"], "draft")
    return save(c, "draft", dict(d, locked=None), bool(d.get("rsvp")))


def deliver():
    with db(True) as c:
        row = c.execute(
            "select * from deliveries where state='hold' and json_extract(payload,'$.directOwner') is null and due<=? order by due limit 1",
            (now(),),
        ).fetchone()
        if not row:
            return
        d = json.loads(row["payload"])
        a = get(c, d["account"], "account")
        if (
            not a.get("canSend")
            or a.get("directOwner")
            or (d.get("schedule") and now() - row["due"] > 60000)
            or (
                d.get("senderProfile")
                and d["senderProfile"]
                != [a.get(k) for k in ("alias", "displayName", "replyAddress")]
            )
            or not verified_sources(c, d)
            or not calendar.current(c, d)
            or (
                d.get("source")
                and threads.context(c, d["source"])["version"]
                != d.get("contextVersion")
            )
        ):
            cancel(c, row["id"])
            c.execute(
                "update deliveries set result=? where id=?",
                (
                    "会议答复失效，请重新核对邀请"
                    if d.get("rsvp")
                    else "错过预约时间或会话、身份变化，已退回草稿",
                    row["id"],
                ),
            )
            log(c, "会话或账号有变动，发送已暂停")
            return
        c.execute("update deliveries set state='sending' where id=?", (row["id"],))
    recipients = []
    rejected = {}
    block = False
    state = "failed"
    result = "提交前失败，请检查账号及网络"
    try:
        with db() as c:
            a = get(c, d["account"], "account")
            msg, recipients = message(c, a, d)
        rejected = {}
        if a["id"] != "local":
            s = smtp(a, oauth.credential(a))
            try:
                state, result = (
                    "unknown",
                    "提交后失联，请核对服务商已发送记录，禁止自动重试",
                )
                rejected = s.send_message(
                    msg, from_addr=a["address"], to_addrs=recipients
                )
            finally:
                s.close()
        state = "partial" if rejected else "accepted"
        result = (
            "未接受：" + ", ".join(rejected)
            if rejected
            else ("仅本地投递" if a["id"] == "local" else "SMTP 已接受")
        )
    except smtplib.SMTPAuthenticationError as exc:
        state = "failed"
        block = 500 <= exc.smtp_code < 600
        result = (
            "发件授权失效，请在邮箱设置中重新验证"
            if block
            else "发件服务暂时无法验证，请稍后再试"
        )
    except smtplib.SMTPRecipientsRefused as exc:
        state = "failed"
        rejected = {x: exc.recipients.get(x, (0, b"")) for x in recipients}
        result = "收件人均未接受，请核对投递明细"
    except (smtplib.SMTPSenderRefused, smtplib.SMTPDataError) as exc:
        state = "failed"
        rejected = {x: (exc.smtp_code, b"") for x in recipients}
        result = (
            (
                "发件身份被拒绝，请核对别名与权限"
                if isinstance(exc, smtplib.SMTPSenderRefused)
                else "服务器未接受邮件，请核对正文与附件"
            )
            if exc.smtp_code >= 500
            else "服务器暂时拒绝，请稍后手动重试"
        )
    except Exception as exc:  # noqa: BLE001 - never retry an ambiguous submission
        result += " · " + type(exc).__name__
    with db(True) as c:
        c.execute(
            "update deliveries set state=?,result=? where id=?",
            (state, result, row["id"]),
        )
        draft = get(c, d["id"], "draft")
        if block:
            current = get(c, a["id"], "account")
            if current["rev"] == a["rev"]:
                save(
                    c,
                    "account",
                    dict(
                        current,
                        canSend=False,
                        smtpStatus="授权失败，请核对发件权限",
                        smtpChecked=now(),
                    ),
                )
        if state in ("accepted", "partial") or (state == "failed" and rejected):
            report = outcomes.report(recipients, rejected)
            retry = None
            if state == "partial" and not d.get("hostMethod"):
                retry = uid()
                draft2 = {
                    k: v
                    for k, v in d.items()
                    if k not in ("id", "rev", "wireId", "contextVersion", "locked")
                }
                for field in ("to", "cc", "bcc"):
                    draft2[field] = ", ".join(
                        x for x in addresses(d.get(field, "")) if x in rejected
                    )
                save(
                    c,
                    "draft",
                    dict(
                        draft2, id=retry, retryOf=row["id"], schedule=0, scheduleWall=""
                    ),
                )
            c.execute(
                "insert into receipt values(?,?,?)",
                (row["id"], json.dumps(report), retry),
            )
        if state in ("accepted", "partial"):
            if state == "accepted":
                calendar.record_answer(c, d)
            elif d.get("hostMethod"):
                from .host import delivered

                delivered(c, d, rejected)
            mid = ingest(c, msg.as_bytes(), a["id"], "sent", True, d.get("source"))
            save(c, "draft", draft, True)
            if d.get("source"):
                src = get(c, d["source"], "mail")
                if state == "accepted":
                    save(c, "mail", dict(src, done=True))
            followup.start(c, d, mid, [x for x in recipients if x not in rejected])
        elif state == "failed":
            save(c, "draft", dict(draft, locked=None), bool(d.get("rsvp")))
        log(c, result + " · " + d["subject"])
