"""Shared mailbox tools: editor, device management and operational diagnostics."""

import hashlib
import html
import json
import os
import re
import secrets
import shutil
import statistics
from email import policy
from email.parser import BytesHeaderParser

from fastapi import APIRouter, Request

from . import store
from .store import check, db, get, log, now, save, uid

router = APIRouter()


def render(text):
    lines = []
    for line in html.escape(text).split("\n"):
        value = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", line)
        value = re.sub(r"__(.+?)__", r"<u>\1</u>", value)
        value = re.sub(r"(?<!\*)\*([^*]+)\*", r"<em>\1</em>", value)
        if value.startswith("- "):
            value = "• " + value[2:]
        if value.startswith("# "):
            value = '<strong style="font-size:18px">' + value[2:] + "</strong>"
        lines.append(value)
    return '<div style="font:15px/1.6 sans-serif">' + "<br>".join(lines) + "</div>"


@router.get("/drafts/{id}/versions")
def versions(id: str):
    with db() as c:
        get(c, id, "draft")
        return [
            dict(json.loads(r["doc"]), at=r["at"], version=r["rev"])
            for r in c.execute(
                "select * from versions where draft=? order by rev desc", (id,)
            )
        ]


@router.get("/mail/{id}/headers")
def headers(id: str):
    with db() as c:
        m = get(c, id, "mail")
        raw = c.execute(
            "select substr(content,1,131072) from blobs where hash=?", (m["raw"],)
        ).fetchone()
        check(raw, "未找到原信", 404)
        return [
            [k, str(v)]
            for k, v in BytesHeaderParser(policy=policy.default)
            .parsebytes(raw[0])
            .items()
            if k.lower() not in ("bcc", "resent-bcc")
        ]


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def verified(token):
    with db() as c:
        row = c.execute(
            "select * from devices where proof=?", (digest(token),)
        ).fetchone()
        if row and row["seen"] < now() - 60000:
            c.execute("update devices set seen=? where id=?", (now(), row["id"]))
        return row["id"] if row else None


@router.post("/devices/pair")
def pair(d: dict, request: Request):
    check(
        not getattr(request.state, "device", None) and os.getenv("NAS_TOKEN"),
        "请由 NAS 管理码配对",
        403,
    )
    name = str(d.get("name", "")).strip()
    check(0 < len(name) <= 60, "请填写设备名称")
    key = secrets.token_urlsafe(36)
    id = uid()
    with db(True) as c:
        c.execute(
            "insert into devices values(?,?,?,?,?)",
            (id, name, digest(key), now(), now()),
        )
    return {"id": id, "token": key}


@router.get("/devices")
def devices(request: Request):
    with db() as c:
        return {
            "current": getattr(request.state, "device", None),
            "items": [
                dict(r)
                for r in c.execute(
                    "select id,name,created,seen from devices order by seen desc"
                )
            ],
        }


@router.delete("/devices/{id}")
def revoke(id: str):
    from .webpush import clear

    with db(True) as c:
        clear(c, id)
        check(
            c.execute("delete from devices where id=?", (id,)).rowcount,
            "设备已移除",
            404,
        )
    return {"ok": True}


@router.get("/ops")
def ops():
    with db() as c:
        stats = []
        for r in c.execute("select distinct route from metrics"):
            samples = c.execute(
                "select elapsed,status from metrics where route=? order by elapsed",
                (r[0],),
            ).fetchall()
            if samples:
                stats.append(
                    {
                        "name": r[0],
                        "n": len(samples),
                        "failed": sum(x[1] >= 400 for x in samples),
                        "p50": round(statistics.median(x[0] for x in samples), 2),
                        "p95": round(samples[(95 * len(samples) - 1) // 100][0], 2),
                    }
                )
        files = c.execute(
            "select count(*),coalesce(sum(length(content)),0) from blobs"
        ).fetchone()
        return {
            "schema": c.execute("pragma user_version").fetchone()[0],
            "messages": c.execute(
                "select count(*) from records where kind='mail' and not deleted"
            ).fetchone()[0],
            "index": c.execute("select count(*) from words").fetchone()[0],
            "files": files[0],
            "size": files[1],
            "free": shutil.disk_usage(store.DATA).free,
            "stats": stats,
            "ocr": False,
        }


@router.post("/events/reminders")
def reminders(d: dict):
    targets = d.get("events")
    offsets = d.get("offsets")
    device = d.get("device", "")
    urgent = d.get("urgent")
    check(urgent is None or type(urgent) is bool, "请核对紧急提醒设置")
    check(
        isinstance(targets, list) and 1 <= len(targets) <= 200, "请选择 1 至 200 场会议"
    )
    check(
        isinstance(offsets, list)
        and len(offsets) <= 9
        and all(
            type(n) is int and n in (0, 1, 5, 10, 15, 30, 60, 120, 1440) for n in offsets
        ),
        "提醒时间无效",
    )
    check(
        isinstance(device, str) and re.fullmatch("[a-zA-Z0-9-]{0,80}", device),
        "设备选择无效",
    )
    offsets = sorted(set(offsets))
    with db(True) as c:
        seen = set()
        for ref in targets:
            check(
                isinstance(ref, dict)
                and isinstance(ref.get("id"), str)
                and ref["id"] not in seen,
                "重复日程",
            )
            event = get(c, ref["id"], "event")
            check(
                event["rev"] == ref.get("rev")
                and not event.get("cancelled")
                and event.get("attendance") != "DECLINED",
                "日程已变化，请刷新后核对",
                409,
            )
            seen.add(event["id"])
            save(
                c,
                "event",
                dict(
                    event,
                    offset=offsets[0] if offsets else -1,
                    extraOffsets=offsets[1:],
                    reminderDevice=device if offsets else "",
                    urgentReminder=urgent
                    if urgent is not None
                    else event.get("urgentReminder", False),
                ),
            )
        log(c, "已更新 " + str(len(seen)) + " 场日程提醒")
        return {"count": len(seen)}


@router.get("/glance")
def glance():
    with db() as c:
        c.execute("begin")
        t = now()
        totals = c.execute("""select
          sum(case when kind='mail' and json_extract(doc,'$.box')='inbox' and not coalesce(json_extract(doc,'$.seen'),0) then 1 else 0 end) as unread,
          sum(case when kind='task' and not coalesce(json_extract(doc,'$.done'),0) then 1 else 0 end) as tasks,
          sum(case when kind='draft' and json_extract(doc,'$.locked') is null then 1 else 0 end) as drafts
          from records where not deleted and kind in ('mail','task','draft')""").fetchone()
        events = c.execute(
            """select id,substr(json_extract(doc,'$.title'),1,80) as title,
           json_extract(doc,'$.start') as start,json_extract(doc,'$.end') as end,json_extract(doc,'$.allDay') as allDay
           from records where kind='event' and not deleted and not coalesce(json_extract(doc,'$.cancelled'),0)
           and coalesce(json_extract(doc,'$.attendance'),'')!='DECLINED' and json_extract(doc,'$.end')>?
           order by start,id limit 4""",
            (t,),
        ).fetchall()
        return {
            "asof": t,
            "events": [dict(x) for x in events],
            **{k: v or 0 for k, v in dict(totals).items()},
        }


@router.post("/drafts/preview")
def preview(d: dict):
    """Measure the same encoded MIME used for sending without creating a draft."""
    from fastapi import HTTPException

    from . import mail

    for field in ("to", "cc", "bcc", "subject", "body", "signature", "senderAlias"):
        check(isinstance(d.get(field, ""), str), "草稿字段格式不正确")
    payload = {
        k: d.get(k, "")
        for k in (
            "to",
            "cc",
            "bcc",
            "subject",
            "body",
            "signature",
            "senderAlias",
            "source",
        )
    }
    payload["rich"] = bool(d.get("rich"))
    files = d.get("files", [])
    check(
        isinstance(files, list)
        and all(
            isinstance(f, dict)
            and isinstance(f.get("name"), str)
            and isinstance(f.get("hash"), str)
            for f in files
        ),
        "附件格式不正确",
    )
    text = mail.body_text(payload)
    result = {
        "text": text,
        "html": render(text) if payload["rich"] else None,
        "size": None,
    }
    if any(not f["hash"] for f in files):
        return dict(result, notice="有附件尚未上传，保存草稿后可核算完整大小。")
    try:
        with db() as c:
            a = get(c, d.get("account"), "account")
            total = 0
            for f in files:
                row = c.execute(
                    "select length(content) from blobs where hash=?", (f["hash"],)
                ).fetchone()
                check(row, "附件缺失，请重新选择")
                total += row[0]
                check(total <= 25 * 1024**2, "附件合计超过25 MB")
            msg, _ = mail.message(c, a, dict(payload, files=files))
            result["size"] = len(msg.as_bytes(policy=policy.SMTP))
            if a.get("directOwner") and result["size"] > 8 * 1024**2:
                result["notice"] = "超过设备直连上限 8 MB，请减少附件或交还 NAS 发送。"
    except HTTPException as exc:
        result["notice"] = exc.detail
    except (ValueError, TypeError):
        result["notice"] = "请核对主题和收件地址"
    return result


@router.post("/events/web-notice")
def web_notice(d: dict):
    """Only one online web client claims a given alarm for this event occurrence."""
    with db(True) as c:
        check(isinstance(d.get("id"), str) and type(d.get("offset")) is int, "无效提醒")
        event = get(c, d["id"], "event")
        offset = d["offset"]
        if (
            event["rev"] != d.get("rev")
            or event.get("cancelled")
            or event.get("attendance") == "DECLINED"
            or event.get("offset", -1) < 0
            or offset not in [event["offset"], *event.get("extraOffsets", [])]
            or event.get("reminderDevice")
            and event["reminderDevice"] != d.get("device")
        ):
            return {"show": False, "stale": True}
        if not event.get("allDay") and (
            event["start"] != d.get("start")
            or not -5000 <= now() - event["start"] + offset * 60000 < 65000
        ):
            return {"show": False, "stale": True}
        alarm = f"web:{event['start']}:{offset}"
        first = c.execute(
            "insert or ignore into receipts_seen values(?,?)", (alarm, event["id"])
        ).rowcount
        return {"show": bool(first)}
