"""Materialize bounded iCalendar recurrences with stable occurrence keys."""

import hashlib
import json
from datetime import UTC, date, datetime, timedelta
from itertools import islice
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr
from icalendar import Calendar, Event, vCalAddress, vText

from .store import check, decode, find, get, log, save

LOCAL = ZoneInfo("Asia/Shanghai")
LIMIT = 366
ANSWER = {"ACCEPTED": "接受", "TENTATIVE": "暂定", "DECLINED": "拒绝"}


def instant(d):
    if not isinstance(d, datetime):
        d = datetime.combine(d, datetime.min.time())
    if not d.tzinfo:
        d = d.replace(tzinfo=LOCAL)
    return int(d.timestamp() * 1000)


def occurrence_key(d):
    return str(instant(d)) if isinstance(d, datetime) else d.isoformat()


def hashid(*tokens):
    return hashlib.sha256(json.dumps(tokens, ensure_ascii=False).encode()).hexdigest()


def dates(e, key):
    prop = e.get(key, [])
    for group in prop if isinstance(prop, list) else [prop]:
        for item in group.dts:
            yield item.dt


def expand(e, start):
    days = not isinstance(start, datetime)
    raw = [start, *dates(e, "rdate")]
    truncated = False
    if "rrule" in e:
        rule = e["rrule"]
        # Only calendar frequencies, no sub-day or Cartesian time expansions.
        if (
            str(rule["FREQ"][0]).upper() not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
            or any(k in rule for k in ("BYHOUR", "BYMINUTE", "BYSECOND"))
            or int(rule.get("INTERVAL", [1])[0]) < 1
        ):
            raise ValueError("unsupported rule")
        dt = datetime.combine(start, datetime.min.time()) if days else start
        r = rrulestr(rule.to_ical().decode("ascii"), dtstart=dt)
        raw.extend(x.date() if days else x for x in islice(r, LIMIT + 1))
    excluded = {occurrence_key(x) for x in dates(e, "exdate")}
    ordered = sorted(set(raw))
    truncated = len(ordered) > LIMIT
    return [x for x in ordered[:LIMIT] if occurrence_key(x) not in excluded], truncated


def newer(previous, seq, stamp, cancel=False, from_mail=False):
    if not previous:
        return True
    old = previous.get("seq", -1)
    if old != seq:
        return seq > old
    if previous.get("cancelled") and not cancel:
        return False
    if from_mail and previous.get("external") and stamp == previous.get("stamp"):
        return True
    return (stamp, cancel) > (
        previous.get("stamp", 0),
        previous.get("cancelled", False),
    )


def fields(e, when, until):
    days = not isinstance(when, datetime)
    if days:
        return {
            "allDay": True,
            "startDay": when.isoformat(),
            "endDay": until.isoformat(),
            "timezone": "日期",
            "start": instant(when),
            "end": instant(until),
        }
    zone = when.tzinfo or LOCAL
    name = getattr(zone, "key", None) or str(zone)
    return {
        "allDay": False,
        "startDay": "",
        "endDay": "",
        "timezone": name,
        "start": instant(when),
        "end": instant(until),
        "origin": when.strftime("%Y-%m-%d %H:%M"),
        "originEnd": until.astimezone(zone).strftime("%Y-%m-%d %H:%M")
        if until.tzinfo
        else until.strftime("%Y-%m-%d %H:%M"),
    }


def apply(c, method, e, m):
    organizer = str(e.get("organizer", "")).lower().removeprefix("mailto:")
    sender = m["address"].lower()
    if not e.get("uid") or (organizer and organizer != sender):
        return
    caluid = str(e["uid"])
    series = hashid(m["account"], organizer or sender, caluid)
    meta = find(c, "series" + series, "series")
    seq = int(e.get("sequence", 0))
    stamp = instant(e.decoded("dtstamp")) if "dtstamp" in e else 0
    cancel = method == "CANCEL" or str(e.get("status", "")).upper() == "CANCELLED"
    rid = e.decoded("recurrence-id") if "recurrence-id" in e else None
    repeated = bool(rid or "rrule" in e or "rdate" in e)
    external = not m.get("id")
    if external and "last-modified" in e:
        stamp = max(stamp, instant(e.decoded("last-modified")))
    if not rid and not newer(meta, seq, stamp, cancel, not external):
        return
    if (
        rid
        and meta
        and (seq < meta["seq"] or (meta.get("cancelled") and seq <= meta["seq"]))
    ):
        return
    members = {
        r["id"]: decode(r)
        for r in c.execute(
            "select * from records where kind='event' and not deleted and json_extract(doc,'$.series')=?",
            (series,),
        )
    }
    attendees = e.get("attendee", [])
    people = [
        str(x).lower().removeprefix("mailto:")
        for x in (attendees if isinstance(attendees, list) else [attendees])
    ]
    account = get(c, m["account"], "account")
    identity = account["address"].lower()
    common = {
        "series": series,
        "source": m["id"],
        "external": external,
        "seq": seq,
        "stamp": stamp,
        "account": m["account"],
        "organizer": organizer,
        "calUid": caluid,
        "exception": bool(rid),
        "recurring": repeated,
        "cancelled": cancel,
    }
    if cancel:
        targets = (
            ["ics" + hashid(series, occurrence_key(rid))] if rid else list(members)
        )
        for key in targets:
            prev = members.get(key)
            if prev and not newer(prev, seq, stamp, True, not external):
                continue
            base = prev or {
                "id": key,
                "start": 0,
                "end": 0,
                "offset": -1,
                "title": "已取消",
            }
            save(c, "event", dict(base, **common))
        if not rid:
            save(
                c,
                "series",
                dict(
                    meta or {},
                    id="series" + series,
                    seq=seq,
                    stamp=stamp,
                    cancelled=True,
                ),
            )
        log(c, "会议已取消 · " + m["subject"], m["id"])
        return
    start = e.decoded("dtstart")
    length = (
        e.decoded("dtend") - start
        if "dtend" in e
        else e.decoded("duration")
        if "duration" in e
        else timedelta(hours=1)
        if isinstance(start, datetime)
        else timedelta(days=1)
    )
    if length <= timedelta(0):
        raise ValueError("bad duration")
    instances, truncated = ([start], False) if rid else expand(e, start)
    if not rid:
        save(
            c,
            "series",
            dict(
                meta or {},
                id="series" + series,
                seq=seq,
                stamp=stamp,
                cancelled=False,
                external=external,
            ),
        )
    used = set()
    for when in instances:
        original = rid or when
        oid = occurrence_key(original) if repeated else ""
        key = "ics" + hashid(series, oid)
        used.add(key)
        prev = members.get(key)
        if prev:
            if not rid and prev.get("exception") and prev["seq"] >= seq:
                continue
            if (
                rid
                and not (
                    seq == prev["seq"]
                    and not prev.get("exception")
                    and not prev.get("cancelled")
                )
                and not newer(prev, seq, stamp, from_mail=not external)
            ):
                continue
        row = dict(
            prev or {"id": key, "offset": account.get("reminderOffset", 15)}, **common
        )
        row.update(fields(e, when, when + length))
        row.update(
            title=str(e.get("summary", m["subject"])),
            place=str(e.get("location", "")),
            url=str(e.get("url", "")),
            details=str(e.get("description", ""))[:6000],
            occurrence=oid,
            attendees=people[:100],
            canReply=bool(organizer and method == "REQUEST" and identity in people),
            truncated=truncated,
            attendance="",
            answered="",
            answeredAt=0,
        )
        if (
            prev
            and prev.get("external")
            and not external
            and prev.get("seq") == seq
            and prev.get("start") == row["start"]
            and prev.get("end") == row["end"]
        ):
            row["attendance"] = prev.get("attendance", "")
        if prev and not prev.get("cancelled") and prev["start"] != row["start"]:
            row["previousStart"] = prev["start"]
        if prev and not prev.get("cancelled") and prev.get("place", "") != row["place"]:
            row["previousPlace"] = prev.get("place", "")
        save(c, "event", row)
    if not rid:
        for key, prev in members.items():
            if (
                key not in used
                and not prev.get("cancelled")
                and prev["seq"] <= seq
                and not (prev.get("exception") and prev["seq"] == seq)
            ):
                save(c, "event", dict(prev, cancelled=True, seq=seq, stamp=stamp))
    if truncated:
        log(c, "重复日程已展开前 366 次 · " + m["subject"], m["id"])


def invitations(c, content, m):
    cal = Calendar.from_ical(content)
    method = str(cal.get("method", "")).upper()
    if method not in ("", "PUBLISH", "REQUEST", "CANCEL"):
        return
    for e in sorted(cal.walk("VEVENT"), key=lambda x: "recurrence-id" in x):
        c.execute("savepoint parse_event")
        try:
            apply(c, method, e, m)
        except Exception:  # noqa: BLE001 - isolate parser failures per invitation savepoint
            c.execute("rollback to parse_event")
            log(c, "邀请无法展开，请查看原始附件 · " + m["subject"], m["id"])
        finally:
            c.execute("release parse_event")


def reply_ics(event, address, answer):
    calendar = Calendar()
    calendar.add("prodid", "-//NAS Mail//Calendar//CN")
    calendar.add("version", "2.0")
    calendar.add("method", "REPLY")
    reply = Event()
    reply.add("uid", event["calUid"])
    reply.add("sequence", event["seq"])
    reply.add("dtstamp", datetime.now(UTC))
    reply.add("organizer", vCalAddress("mailto:" + event["organizer"]))
    attendee = vCalAddress("mailto:" + address)
    attendee.params["PARTSTAT"] = vText(answer)
    reply.add("attendee", attendee)

    def value(key):
        if event["allDay"]:
            return date.fromisoformat(event[key + "Day"])
        return datetime.fromtimestamp(event[key] / 1000, UTC)

    reply.add("dtstart", value("start"))
    reply.add("dtend", value("end"))
    if event.get("occurrence"):
        original = event["occurrence"]
        reply.add(
            "recurrence-id",
            date.fromisoformat(original)
            if event["allDay"]
            else datetime.fromtimestamp(int(original) / 1000, UTC),
        )
    calendar.add_component(reply)
    return calendar.to_ical()


def current(c, draft):
    if not draft.get("rsvp"):
        return True
    e = find(c, draft["rsvp"], "event")
    if draft.get("hostMethod"):
        return bool(
            e
            and not e.get("cancelled")
            and not e.get("calUid")
            and e["rev"] == draft["eventRev"]
            and get(c, draft["account"], "account")["address"] == draft["organizer"]
        )
    return bool(
        e
        and not e.get("cancelled")
        and e["rev"] == draft["eventRev"]
        and e.get("canReply")
        and e["account"] == draft["account"]
        and draft["to"] == e["organizer"]
    )


def record_answer(c, d):
    if d.get("hostMethod"):
        from .host import delivered

        delivered(c, d)
        return
    if d.get("rsvp") and current(c, d):
        e = get(c, d["rsvp"], "event")
        save(
            c,
            "event",
            dict(
                e,
                attendance=d["answer"],
                answered=d["answer"],
                answeredAt=int(datetime.now(UTC).timestamp() * 1000),
            ),
        )


def respond(c, event_id, request):
    from . import mail, threads

    answer = request.get("answer")
    check(answer in ANSWER, "请选择出席状态")
    e = get(c, event_id, "event")
    check(not e.get("cancelled") and e.get("calUid"), "会议已取消或不属于邀请", 409)
    check(e["rev"] == request.get("rev"), "邀请已更新，请打开最新日程", 412)
    if not request.get("notify"):
        return save(c, "event", dict(e, attendance=answer))
    check(request.get("confirmed") is True, "请确认通知组织者")
    check(e.get("canReply"), "本邮箱未列为参会者，无法发送正式答复", 403)
    account = get(c, e["account"], "account")
    check(account.get("canSend") and not account.get("disabled"), "邮箱不可发送")
    check(
        request.get("to") == e["organizer"]
        and request.get("from") == account["address"],
        "请重新核对收发身份",
        409,
    )
    check(e.get("answered") != answer, "本次会议已发送相同答复", 409)
    prior = c.execute(
        """select state from deliveries where json_extract(payload,'$.rsvp')=? and state in ('hold','sending','unknown')""",
        (event_id,),
    ).fetchone()
    check(not prior, "已有待投递或待核对的会议答复，请先查看发件箱", 409)
    source = get(c, e["source"], "mail")
    draft = save(
        c,
        "draft",
        {
            "subject": ANSWER[answer]
            + "："
            + e["title"].replace("\n", " ").replace("\r", " "),
            "body": "我对本次会议的答复：" + ANSWER[answer] + "。",
            "account": e["account"],
            "to": e["organizer"],
            "cc": "",
            "bcc": "",
            "files": [],
            "source": e["source"],
            "sourceRev": source["rev"],
            "contextVersion": threads.context(c, e["source"])["version"],
            "rsvp": e["id"],
            "eventRev": e["rev"],
            "answer": answer,
        },
    )
    return mail.queue(c, draft["id"], draft["rev"])


def personal(c, obj, d):
    """Expand a finite personal series atomically; edits affect just one occurrence."""
    from dateutil.rrule import DAILY, MONTHLY, WEEKLY, rrule

    from .store import items

    rates = {"day": DAILY, "week": WEEKLY, "month": MONTHLY}
    freq = d.get("repeat") if not obj["rev"] else None
    count = d.get("count", 1) if freq else 1
    check(not freq or freq in rates, "不支持的重复频率")
    check(
        type(count) is int and (2 if freq else 1) <= count <= 100,
        "重复次数需为 2 至 100 次",
    )
    name = d.get("timezone") or "Asia/Shanghai"
    try:
        zone = ZoneInfo(name)
    except (ValueError, KeyError):
        raise ValueError("未知时区")
    start = datetime.fromtimestamp(obj["start"] / 1000, zone)
    finish = datetime.fromtimestamp(obj["end"] / 1000, zone)
    if d.get("allDay"):
        start = start.replace(hour=0, minute=0, second=0, microsecond=0)
        finish = finish.replace(hour=0, minute=0, second=0, microsecond=0)
    duration = finish - start
    check(duration > timedelta(0), "结束时间应晚于开始时间")
    times = list(rrule(rates[freq], dtstart=start, count=count)) if freq else [start]
    rows = []
    other = [
        e
        for e in items(c, "event")
        if e["id"] != obj["id"]
        and not e.get("cancelled")
        and e.get("attendance") != "DECLINED"
    ]
    for existing in other:
        if existing.get("allDay"):
            for k in ("start", "end"):
                existing[k] = instant(
                    datetime.combine(
                        date.fromisoformat(existing[k + "Day"]),
                        datetime.min.time(),
                        zone,
                    )
                )
    for i, dt in enumerate(times):
        row = dict(
            obj,
            start=instant(dt),
            end=instant(dt + duration),
            timezone=name,
            allDay=bool(d.get("allDay")),
        )
        if row["allDay"]:
            row.update(
                startDay=dt.date().isoformat(),
                endDay=(dt + duration).date().isoformat(),
            )
        if freq:
            row.update(
                personalSeries=obj["id"],
                recurring=True,
                index=i + 1,
                count=count,
                rate=freq,
            )
            if i:
                row["id"] = "local" + hashid(obj["id"], str(i))
        if not d.get("allowConflict"):
            conflicts = [
                x
                for x in other + rows
                if x["end"] > row["start"] and x["start"] < row["end"]
            ]
            if conflicts:
                from fastapi import HTTPException

                conflicts.sort(key=lambda x: x["start"])
                descriptions = []
                for x in conflicts[:6]:
                    left = datetime.fromtimestamp(
                        max(x["start"], row["start"]) / 1000, zone
                    )
                    right = datetime.fromtimestamp(
                        min(x["end"], row["end"]) / 1000, zone
                    )
                    descriptions.append(
                        f"{left:%m-%d %H:%M} 至 {right:%m-%d %H:%M} · {x['title'][:80]}"
                    )
                if len(conflicts) > 6:
                    descriptions.append(f"另有 {len(conflicts) - 6} 场")
                raise HTTPException(
                    409,
                    f"时间重叠：与 {len(conflicts)} 场日程冲突\n"
                    + "\n".join(descriptions),
                )
        rows.append(row)
    saved = [save(c, "event", r) for r in rows]
    return saved[0]


def upgrade(c):
    """Upgrade prior invitation projections using the referenced original MIME, never send."""
    from email import policy
    from email.parser import BytesParser

    old = [
        decode(r)
        for r in c.execute("""select * from records where kind='event' and not deleted
        and json_extract(doc,'$.seq') is not null and json_extract(doc,'$.calUid') is null""")
    ]
    for event in old:
        c.execute("savepoint old_calendar")
        try:
            m = get(c, event["source"], "mail")
            raw = c.execute(
                "select content from blobs where hash=?", (m["raw"],)
            ).fetchone()[0]
            msg = BytesParser(policy=policy.default).parsebytes(raw)
            migrated = False
            for part in msg.walk():
                if part.get_content_type() != "text/calendar" and not (
                    part.get_filename() or ""
                ).lower().endswith(".ics"):
                    continue
                cal = Calendar.from_ical(part.get_payload(decode=True))
                for e in cal.walk("VEVENT"):
                    org = (
                        str(e.get("organizer", "")).lower().removeprefix("mailto:")
                        or m["address"]
                    )
                    legacy = str(
                        (m["account"], org, e["uid"], str(e.get("recurrence-id", "")))
                    )
                    if (
                        event["id"]
                        != "ics" + hashlib.sha256(legacy.encode()).hexdigest()
                    ):
                        continue
                    method = str(cal.get("method", "")).upper()
                    if event.get("cancelled"):
                        method = "CANCEL"
                    apply(c, method, e, m)
                    series = hashid(m["account"], org.lower(), str(e["uid"]))
                    if (
                        not find(c, "series" + series, "series")
                        and not c.execute(
                            "select 1 from records where kind='event' and json_extract(doc,'$.series')=?",
                            (series,),
                        ).fetchone()
                    ):
                        continue
                    if event.get("offset", 15) != 15:
                        for r in c.execute(
                            "select * from records where kind='event' and not deleted and json_extract(doc,'$.series')=? and json_extract(doc,'$.source')=?",
                            (series, m["id"]),
                        ).fetchall():
                            save(c, "event", dict(decode(r), offset=event["offset"]))
                    migrated = True
            if migrated:
                save(c, "event", event, True)
        except Exception:  # noqa: BLE001 - isolate parser failures per invitation savepoint
            c.execute("rollback to old_calendar")
            log(c, "旧邀请保留原日程，请核对原信", event.get("source", ""))
        finally:
            c.execute("release old_calendar")
