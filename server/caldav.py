"""One operator-configured calendar collection. Polls only review changes; writes are conditional."""

import hashlib
import logging
import os
import re
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

import httpx
from fastapi import APIRouter, HTTPException
from icalendar import Calendar

from . import calendar, calendars, host
from .store import check, db, find, get, items, log, now, save
from .sync import generation

router = APIRouter()
logger = logging.getLogger(__name__)
QUERY = b"""<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
<D:prop><D:getetag/><C:calendar-data/></D:prop>
<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"/></C:comp-filter></C:filter>
</C:calendar-query>"""


def config():
    url = os.getenv("NAS_CALDAV_URL", "").strip()
    if not url:
        return None
    target = urlsplit(url)
    check(
        target.scheme == "https"
        and target.hostname
        and not (target.username or target.password or target.query or target.fragment),
        "请设置 HTTPS 日历集合地址",
    )
    account = os.getenv("NAS_CALDAV_ACCOUNT") or "local"
    user = os.getenv("NAS_CALDAV_USER", "")
    return {
        "url": url.rstrip("/") + "/",
        "account": account,
        "name": target.hostname,
        "key": "dav" + calendar.hashid(url, user, account),
    }


def allowed(c, cfg):
    check(cfg, "尚未配置外部日历", 409)
    account = get(c, cfg["account"], "account")
    check(not account.get("disabled"), "来源邮箱已停用", 409)
    return account


def request(cfg, method, path="", content=b"", headers=None):
    user = os.getenv("NAS_CALDAV_USER")
    auth = (user, os.getenv("NAS_CALDAV_PASSWORD", "")) if user else None
    try:
        with httpx.stream(
            method,
            cfg["url"] + path,
            auth=auth,
            timeout=12,
            headers=headers,
            content=content,
            follow_redirects=False,
        ) as response:
            if method == "GET" and response.status_code == 404:
                return None, ""
            check(
                response.status_code not in (409, 412),
                "外部日历版本冲突，请重新核对",
                409,
            )
            check(
                response.status_code
                in ((207,) if method == "REPORT" else (200, 201, 204)),
                "日历服务未接受请求，请核对集合地址及权限",
                502,
            )
            buf = bytearray()
            for chunk in response.iter_bytes():
                check(
                    len(buf) + len(chunk) <= 4 * 1024 * 1024,
                    "日历响应超过 4 MB，请使用较小的专用日历",
                )
                buf.extend(chunk)
            return bytes(buf), response.headers.get("etag", "")
    except httpx.HTTPError as exc:
        raise HTTPException(502, "外部日历连接中断，请刷新后核对结果") from exc


def collect(cfg):
    raw, _ = request(
        cfg,
        "REPORT",
        content=QUERY,
        headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"},
    )
    check(b"<!DOCTYPE" not in raw.upper(), "不支持的日历响应", 422)
    try:
        tree = ET.fromstring(raw)
        check(tree.tag == "{DAV:}multistatus", "外部日历响应无效", 422)
        merged = Calendar()
        merged.add("version", "2.0")
        count = 0
        for record in tree.findall("{DAV:}response"):
            data = record.findtext(".//{urn:ietf:params:xml:ns:caldav}calendar-data")
            check(data, "部分日程无法读取，请核对日历权限", 409)
            part = Calendar.from_ical(data)
            for component in part.subcomponents:
                if component.name == "VEVENT":
                    count += 1
                if component.name in ("VEVENT", "VTIMEZONE"):
                    merged.add_component(component)
        return merged.to_ical() if count else None
    except (ValueError, TypeError, ET.ParseError, AttributeError) as exc:
        raise HTTPException(422, "日历格式不兼容") from exc


def scan(cfg):
    with db() as c:
        allowed(c, cfg)
    raw = collect(cfg)
    with db(True) as c:
        allowed(c, cfg)
        if raw:
            p, _ = calendars.plan(c, raw, cfg["account"])
        else:
            p = {"proof": "", "rows": []}
        pending = sum(bool(r["changes"]) for r in p["rows"])
        remember(c, cfg, pending, "")
        return p


def remember(c, cfg, count, issue):
    old = find(c, cfg["key"], "davStatus") or {"id": cfg["key"]}
    save(c, "davStatus", dict(old, checked=now(), pending=count, issue=issue))


def monitor(stop):
    while not stop.wait(300):
        cfg = None
        try:
            cfg = config()
            if cfg:
                scan(cfg)
        except HTTPException as exc:
            if cfg:
                with db(True) as c:
                    remember(c, cfg, 0, exc.detail)
        except Exception as exc:  # noqa: BLE001 - calendar errors must not stop later checks
            logger.warning("外部日历检查失败：%s", type(exc).__name__)


@router.get("/caldav")
def status():
    cfg = config()
    if not cfg:
        return {"enabled": False}
    with db() as c:
        a = allowed(c, cfg)
        return {
            "enabled": True,
            "account": a["address"],
            "host": cfg["name"],
            "info": find(c, cfg["key"], "davStatus"),
        }


@router.post("/caldav/scan")
def preview():
    cfg = config()
    with db() as c:
        allowed(c, cfg)
    return scan(cfg)


@router.post("/caldav/apply")
def commit(d: dict):
    cfg = config()
    with db() as c:
        allowed(c, cfg)
    selection = d.get("selected")
    check(
        d.get("confirmed") is True
        and isinstance(selection, list)
        and all(isinstance(x, str) for x in selection),
        "请选择要应用的日程",
    )
    raw = collect(cfg)
    check(raw, "外部日程已移除，请重新预览", 409)
    result = calendars.apply_plan(cfg["account"], raw, d.get("proof"), set(selection))
    with db(True) as c:
        remember(c, cfg, 0, "请重新检查剩余变更")
    return result


def fields(event):
    return {
        k: event.get(k, "")
        for k in ("title", "start", "end", "place", "allDay", "startDay", "endDay")
    }


def allow_event(c, cfg, eid):
    allowed(c, cfg)
    check(
        isinstance(eid, str) and re.fullmatch("[a-zA-Z0-9-]{1,80}", eid), "请选择日程"
    )
    e = get(c, eid, "event")
    check(
        not any(
            e.get(k)
            for k in ("sample", "calUid", "recurring", "guests", "cancelled", "source")
        ),
        "仅支持未关联邮件的单场个人日程",
        409,
    )
    return e


def inspect_remote(raw, eid, etag):
    if raw is None:
        return None, None
    check(
        re.fullmatch(r'"[^"\r\n]+"', etag), "服务器未提供强版本标识，无法安全写回", 409
    )
    try:
        cal = Calendar.from_ical(raw)
        (event,) = cal.walk("VEVENT")
        check(
            str(event.get("uid")) == eid + "@nasmail.local"
            and not any(
                k in event
                for k in ("rrule", "attendee", "organizer", "recurrence-id", "rdate")
            )
            and str(event.get("status", "")).upper() != "CANCELLED",
            "远端已改为会议邀请、重复日程或已取消，请手动核对",
            409,
        )
        when = event.decoded("dtstart")
        until = event.decoded("dtend")
        row = calendar.fields(event, when, until)
        row.update(
            title=str(event.get("summary", "")), place=str(event.get("location", ""))
        )
        check(
            row["title"].strip() and row["start"] < row["end"],
            "远端时间或标题不完整",
            409,
        )
        return cal, row
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        raise HTTPException(422, "无法核对外部日程") from exc


@router.post("/caldav/share")
def share(d: dict):
    cfg = config()
    eid = d.get("id")
    with db() as c:
        local = allow_event(c, cfg, eid)
        epoch = generation(c)
        check(local["rev"] == d.get("rev"), "本地日程已更新", 409)
    path = "nasmail-" + eid + ".ics"
    raw, etag = request(cfg, "GET", path)
    cal, remote = inspect_remote(raw, eid, etag)
    proof = calendar.hashid(
        epoch,
        cfg["key"],
        eid,
        local["rev"],
        etag,
        hashlib.sha256(raw or b"").hexdigest(),
    )
    conflicts = []
    with db(True) as c:
        current = allow_event(c, cfg, eid)
        check(
            current["rev"] == local["rev"] and epoch == generation(c),
            "本地日程已变化，请重新核对",
            409,
        )
        if remote:
            conflicts = [
                m["title"]
                for m in items(c, "event")
                if m["id"] != eid
                and not m.get("cancelled")
                and m.get("attendance") != "DECLINED"
                and remote["start"] < m["end"]
                and m["start"] < remote["end"]
            ][:6]
        if not d.get("confirmed"):
            return {
                "local": fields(local),
                "remote": fields(remote) if remote else None,
                "proof": proof,
                "host": cfg["name"],
                "conflicts": conflicts,
            }
        check(
            d["confirmed"] is True and d.get("proof") == proof,
            "外部日程或授权已变化，请重新核对",
            409,
        )
        if d.get("choice") == "remote":
            check(
                remote and (not conflicts or d.get("allowConflict") is True),
                "请核对时间冲突",
            )
            save(
                c,
                "event",
                dict(
                    local,
                    **remote,
                    previousStart=local["start"],
                    previousPlace=local.get("place", ""),
                ),
            )
            log(c, "已采用外部日历时间与地点")
            return {"updated": "local"}

    check(d.get("choice") == "local", "请选择同步方向")
    fresh = Calendar.from_ical(
        host.encode(fields(local) | {"id": eid}, None, [], "PUBLISH", local["rev"])
    )
    del fresh["method"]
    if cal:
        new = fresh.walk("VEVENT")[0]
        old = cal.walk("VEVENT")[0]
        sequence = max(int(old.get("sequence", 0)) + 1, local["rev"])
        for name in (
            "summary",
            "dtstart",
            "dtend",
            "location",
            "dtstamp",
            "sequence",
            "duration",
        ):
            if name in old:
                del old[name]
            if name in new:
                old[name] = new[name]
        old["sequence"] = sequence
        fresh = cal
    headers = {"Content-Type": "text/calendar; charset=utf-8"}
    headers.update({"If-Match": etag} if raw is not None else {"If-None-Match": "*"})
    request(cfg, "PUT", path, fresh.to_ical(), headers)
    with db(True) as c:
        latest = get(c, eid, "event")
        log(c, "已写入外部日历 · " + local["title"])
        return {"updated": "remote", "stale": latest["rev"] != local["rev"]}
