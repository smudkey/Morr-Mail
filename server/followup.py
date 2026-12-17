"""Private recipient-level reply tracking. Never infer business completion."""

import json

from .store import check, decode, find, now, save


def record(task, message):
    if message.get("automatic") or task["trackingId"] not in message.get("refs", []):
        return False
    sender = message["address"].casefold()
    target = next(
        (x for x in task["tracking"] if x["address"].casefold() == sender), None
    )
    if not target:
        return False
    replies = target["replies"]
    key = message.get("messageId") or message["id"]
    if any(x["key"] == key for x in replies):
        return False
    replies.append({"id": message["id"], "key": key, "date": message["date"]})
    replies.sort(key=lambda x: x["date"], reverse=True)
    del replies[10:]
    task["lane"] = (
        "review" if all(x["replies"] for x in task["tracking"]) else "partial"
    )
    task["reply"] = max(
        (x["replies"][0] for x in task["tracking"] if x["replies"]),
        key=lambda x: x["date"],
    )["id"]
    return True


def initialize(c, task, accepted=None):
    previous = find(c, task["id"], "task") if task.get("id") else None
    ref = task.get("promiseRef", "")
    repeat = task.get("repeatDays", 0)
    after = task.get("remindAfter", 0)
    check(
        type(repeat) is int
        and repeat in (0, 1, 3, 7)
        and type(after) is int
        and 0 <= after < 8640000000000000
        and isinstance(ref, str),
        "请核对承诺和提醒周期",
    )
    if task.get("lane") == "promise":
        check(task.get("source") and ref, "请关联承诺原信")
        if not previous or previous.get("promiseRef") != ref:
            check(
                c.execute(
                    """select 1 from conversation s join conversation m on s.account=m.account and s.group_id=m.group_id join records r on r.id=m.mid where s.mid=? and m.mid=? and not r.deleted""",
                    (task["source"], ref),
                ).fetchone(),
                "承诺依据不在原会话中",
            )
            check(
                not task.get("promisePending") or task["promisePending"] == ref,
                "已有更新的承诺依据，请重新核对",
                409,
            )
        if task.get("promisePending") == ref:
            task.pop("promisePending", None)
        fields = ("title", "due", "person", "promiseRef")
        if previous and any(task.get(k) != previous.get(k) for k in fields):
            task["promiseHistory"] = [
                {k: previous.get(k) for k in fields},
                *previous.get("promiseHistory", []),
            ][:25]
        if not repeat or task.get("done"):
            task["remindAfter"] = 0
    note = task.get("deskNote", "")
    device = task.get("deskDevice", "")
    token = task.get("deskFile", "")
    check(
        isinstance(note, str)
        and len(note) <= 64000
        and isinstance(device, str)
        and len(device) <= 128
        and isinstance(token, str)
        and len(token) <= 100,
        "请核对设备、附件和跟进备注",
    )
    if token and (not previous or previous.get("deskFile") != token):
        origin = find(c, task.get("source"), "mail")
        check(
            origin
            and any(
                token == f"{i}:{file['hash']}"
                for i, file in enumerate(origin.get("files", []))
            ),
            "所选附件与关联原信不符",
        )
    if task.get("lane") != "waiting" or not task.get("source") or task.get("tracking"):
        return task
    m = find(c, task["source"], "mail")
    if not m or m["box"] != "sent" or not m.get("messageId"):
        return task
    if accepted is None:
        receipt = c.execute(
            """select results from receipt join deliveries on receipt.intent=deliveries.id
        where json_extract(payload,'$.wireId')=? and json_extract(payload,'$.account')=?""",
            (m["messageId"], m["account"]),
        ).fetchone()
        accepted = (
            [r["address"] for r in json.loads(receipt[0]) if r["accepted"]]
            if receipt
            else [*m.get("toList", []), *m.get("ccList", [])]
        )
    targets = {x.casefold(): x for x in accepted if x}
    if not targets:
        return task
    task["trackingId"] = m["messageId"]
    task["tracking"] = [{"address": x, "replies": []} for x in targets.values()]
    # The first response may have arrived before its sent copy or the reminder.
    for row in c.execute(
        """select r.* from conversation s join conversation t on s.group_id=t.group_id and s.account=t.account
      join records r on r.id=t.mid where s.mid=? and not r.deleted and json_extract(r.doc,'$.box') in ('inbox','archive')""",
        (m["id"],),
    ):
        record(task, decode(row))
    return task


def start(c, d, mid, accepted):
    if not d.get("follow") or not accepted:
        return
    t = now()
    task = {
        "title": "跟进：" + d["subject"],
        "source": mid,
        "lane": "waiting",
        "done": False,
        "startedAt": t,
        "due": t + d.get("followHours", 24) * 3600000,
    }
    if d.get("hostMethod") == "REQUEST":
        task["eventId"] = d["rsvp"]
        task["hostInvite"] = True
    save(c, "task", initialize(c, task, accepted))
