"""Organizer invitations for saved single events, using the normal outbox."""

from datetime import UTC, date, datetime

from fastapi import APIRouter
from fastapi.responses import Response
from icalendar import Calendar, Event, vCalAddress, vText

from . import mail
from .store import check, db, get, items, save

router = APIRouter()


def encode(event, organizer, recipients, method, seq):
    calendar = Calendar()
    calendar.add("prodid", "-//NAS Mail//Organizer//CN")
    calendar.add("version", "2.0")
    calendar.add("method", method)
    e = Event()
    e.add("uid", event["id"] + "@nasmail.local")
    e.add("sequence", seq)
    e.add("dtstamp", datetime.now(UTC))
    e.add("summary", event["title"])
    for k in ("start", "end"):
        value = (
            date.fromisoformat(event[k + "Day"])
            if event.get("allDay")
            else datetime.fromtimestamp(event[k] / 1000, UTC)
        )
        e.add("dt" + k, value)
    for k, field in [("place", "location"), ("details", "description"), ("url", "url")]:
        if event.get(k):
            e.add(field, event[k])
    if organizer:
        e.add("organizer", vCalAddress("mailto:" + organizer))
    for person in recipients:
        guest = vCalAddress("mailto:" + person)
        if method == "REQUEST":
            guest.params["RSVP"] = vText("TRUE")
            guest.params["PARTSTAT"] = vText("NEEDS-ACTION")
        e.add("attendee", guest)
    e.add("status", "CANCELLED" if method == "CANCEL" else "CONFIRMED")
    calendar.add_component(e)
    return calendar.to_ical()


@router.get("/events/{eid}/ics")
def export(eid: str):
    with db() as c:
        e = get(c, eid, "event")
        check(not e.get("cancelled"), "会议已取消", 409)
        return Response(
            encode(e, None, [], "PUBLISH", e["rev"]), media_type="text/calendar"
        )


@router.post("/events/{eid}/organize")
def organize(eid: str, d: dict):
    with db(True) as c:
        e = get(c, eid, "event")
        check(
            not e.get("calUid") and not e.get("cancelled") and e["rev"] == d.get("rev"),
            "仅能操作已保存的最新个人日程",
            409,
        )
        a = get(c, d.get("account"), "account")
        check(a.get("canSend") and not a.get("disabled"), "请选择可发信的邮箱")
        check(e.get("hostAccount", a["id"]) == a["id"], "不能更换组织者")
        method = d.get("method")
        check(
            method == "REQUEST" or (method == "CANCEL" and e.get("guests")),
            "请选择邀请或取消",
        )
        people = list(dict.fromkeys(mail.addresses(str(d.get("to", "")).lower())))
        check(
            1 <= len(people) <= 50 and a["address"].lower() not in people,
            "请填写1至50位参会人，排除本人",
        )
        if e.get("guests"):
            check(people == e["guests"], "变更通知的参会人应与原邀请一致", 409)
        check(
            not c.execute(
                "select 1 from deliveries where state in ('hold','sending','unknown') and json_extract(payload,'$.rsvp')=?",
                (eid,),
            ).fetchone(),
            "会议已有待处理通知，请检查发件箱",
            409,
        )
        seq = e.get("hostSeq", -1) + 1
        title = (
            ("取消" if method == "CANCEL" else "更新" if seq else "邀请")
            + "："
            + e["title"].replace("\n", " ").replace("\r", " ")
        )

        def clock(k):
            if e.get("allDay"):
                return e[k + "Day"]
            return datetime.fromtimestamp(e[k] / 1000, UTC).strftime(
                "%Y-%m-%d %H:%M UTC"
            )

        content = "\n".join(
            filter(
                None,
                [
                    title,
                    clock("start")
                    + " 至 "
                    + clock("end")
                    + ("（全天，结束日不含）" if e.get("allDay") else ""),
                    e.get("place"),
                    e.get("url"),
                    e.get("details"),
                ],
            )
        )
        body = {
            "subject": title,
            "body": content,
            "account": a["id"],
            "to": ", ".join(people),
            "cc": "",
            "bcc": "",
            "files": [],
            "rsvp": eid,
            "eventRev": e["rev"],
            "hostMethod": method,
            "hostSeq": seq,
            "guests": people,
            "organizer": a["address"],
        }
        if d.get("follow") is True and method == "REQUEST" and not e.get("guests"):
            body.update(follow=True, followHours=24)
        if d.get("confirmed") is not True:
            return body
        check(d.get("preview") == body, "预览内容已变化，请重新核对", 409)
        draft = save(c, "draft", body)
        return mail.queue(c, draft["id"], draft["rev"])


def delivered(c, d, rejected=()):
    e = get(c, d["rsvp"], "event")
    cancel = d["hostMethod"] == "CANCEL"
    guests = (
        [x for x in d["guests"] if x in rejected]
        if cancel
        else list(
            dict.fromkeys(
                e.get("guests", []) + [x for x in d["guests"] if x not in rejected]
            )
        )
    )
    if cancel and not guests:
        for task in items(c, "task"):
            if (
                task.get("eventId") == e["id"]
                and task.get("hostInvite")
                and not task.get("done")
            ):
                save(c, "task", dict(task, done=True))
    save(
        c,
        "event",
        dict(
            e,
            hostSeq=d["hostSeq"],
            hostAccount=d["account"],
            guests=guests,
            cancelled=cancel and not guests,
        ),
    )


def in_flight(c, eid):
    return c.execute(
        "select 1 from deliveries where state in ('sending','unknown') and json_extract(payload,'$.hostMethod') is not null and json_extract(payload,'$.rsvp')=?",
        (eid,),
    ).fetchone()
