"""One immutable operation ID per user edit. No network effects from this queue."""

import hashlib
import json
import re

from fastapi import APIRouter, HTTPException

from . import followup
from .store import check, db, decode, find, items, save

router = APIRouter()
FIELDS = {
    "mail": {
        "seen",
        "star",
        "box",
        "note",
        "done",
        "snooze",
        "snoozeView",
        "priority",
        "tags",
    },
    "task": {
        "title",
        "due",
        "done",
        "source",
        "lane",
        "person",
        "eventId",
        "deskNote",
        "deskFile",
        "deskDevice",
        "promiseRef",
        "repeatDays",
        "remindAfter",
    },
}


def generation(c):
    return c.execute("select epoch from sync_meta").fetchone()[0]


def snapshot(c, since, epoch):
    token = generation(c)
    low = c.execute("select min(seq) from changes").fetchone()[0] or 0
    high = c.execute("select max(seq) from changes").fetchone()[0] or 0
    delta = epoch == token and max(0, low - 1) <= since <= high and high - since <= 1000
    meta = {"epoch": token, "checkpoint": high, "delta": delta}
    order = " indexed by by_received where kind='mail' and not deleted order by json_extract(doc,'$.date') desc,id limit 500"
    if not delta:
        return dict(
            meta, mail=[decode(r) for r in c.execute("select * from records" + order)]
        )
    # Keep a canonical window so the client can discard entries displaced by new mail.
    changed = {
        r[0]
        for r in c.execute(
            "select distinct rid from changes where kind='mail' and seq>?", (since,)
        )
    }
    ids = [r[0] for r in c.execute("select id from records" + order)]
    # Deletions can bring older messages back into the window.
    if c.execute(
        "select 1 from changes where kind='mail' and deleted and seq>? limit 1",
        (since,),
    ).fetchone():
        return snapshot(c, -1, "")
    return dict(
        meta,
        mailOrder=ids,
        mail=[find(c, rid, "mail") for rid in ids if rid in changed],
    )


def visible(item):
    if not item:
        return None
    return {k: item.get(k) for k in FIELDS[item["kind"]] | {"rev"}}


def validate(op):
    for key in ("op", "id"):
        check(
            isinstance(op.get(key), str)
            and re.fullmatch("[a-zA-Z0-9-]{1,80}", op[key]),
            "无效操作编号",
        )
    kind = op.get("kind")
    check(kind in FIELDS, "仅允许同步邮件状态和跟进")
    action = op.get("action")
    check(
        action in ("edit", "create", "delete") and (kind == "task" or action == "edit"),
        "不支持的操作",
    )
    patch = op.get("patch")
    check(
        isinstance(patch, dict)
        and patch.keys() <= FIELDS[kind]
        and isinstance(op.get("base"), dict),
        "无效修改",
    )
    check(not ("source" in patch and action != "create"), "不能重新绑定来源")
    for key, value in patch.items():
        if key in ("seen", "star", "done"):
            check(type(value) is bool, "状态格式错误")
        if key in ("due", "snooze", "remindAfter"):
            check(type(value) is int and 0 <= value < 8640000000000000, "时间格式错误")
        if key in ("title", "note", "source", "deskNote"):
            check(isinstance(value, str) and len(value) <= 64000, "文本过长")
        if key == "priority":
            check(type(value) is int and -1 <= value <= 3, "优先级无效")
        if key in (
            "promiseRef",
            "snoozeView",
            "tags",
            "lane",
            "person",
            "eventId",
            "deskFile",
            "deskDevice",
        ):
            check(isinstance(value, str) and len(value) <= 512, "字段格式无效")
        if key == "title":
            check(value.strip(), "请填写跟进标题")
        if key == "box":
            check(
                value in ("inbox", "archive", "trash", "sent", "remoteDraft"),
                "目录错误",
            )
    if action == "create":
        check("title" in patch, "缺少标题")


def apply(c, op, epoch, moves):
    kind = op["kind"]
    current = find(c, op["id"], kind)
    if op.get("epoch") != epoch:
        return {
            "state": "conflict",
            "reason": "NAS 数据库已切换，请重新核对",
            "remote": visible(current),
        }
    fingerprint = hashlib.sha256(
        json.dumps(op, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    old = c.execute("select * from operations where op=?", (op["op"],)).fetchone()
    if old:
        check(old["fingerprint"] == fingerprint, "操作编号已有其他内容", 409)
        return json.loads(old["receipt"])
    patch = op["patch"]
    base = op["base"]
    action = op["action"]
    if action == "create":
        if c.execute("select 1 from records where id=?", (op["id"],)).fetchone():
            return {
                "state": "conflict",
                "reason": "记录编号已使用，请另存为新跟进",
                "remote": visible(current),
            }
        if patch.get("source"):
            check(find(c, patch["source"], "mail"), "原信不在 NAS 上")
        saved = save(c, kind, followup.initialize(c, dict(patch, id=op["id"])))
    elif not current:
        return {
            "state": "conflict",
            "reason": "NAS 已移除此记录，不能自动恢复",
            "remote": None,
        }
    elif action == "delete":
        if any(current.get(k) != base.get(k) for k in FIELDS[kind]):
            return {
                "state": "conflict",
                "reason": "跟进已在其他设备修改，请确认是否移除",
                "remote": visible(current),
            }
        saved = save(c, kind, current, True)
    else:
        blocked = [
            k
            for k, v in patch.items()
            if current.get(k) != base.get(k) and current.get(k) != v
        ]
        if blocked:
            return {
                "state": "conflict",
                "reason": "两端修改了相同内容",
                "remote": visible(current),
                "fields": blocked,
            }
        changed = dict(current, **patch)
        if (
            kind == "mail"
            and "priority" in patch
            and current.get("priority") != patch["priority"]
        ):
            from .rules import priority_trail

            priority_trail(changed, current.get("priority"), "手动调整")
        saved = (
            current
            if all(current.get(k) == v for k, v in patch.items())
            else save(
                c,
                kind,
                followup.initialize(c, dict(current, **patch))
                if kind == "task"
                else changed,
            )
        )
    if kind == "mail" and "box" in patch:
        from .rules import observe

        observe(c, saved, current)
        moves.append((current, saved))
    receipt = {"state": "applied", "rev": saved["rev"]}
    c.execute(
        "insert into operations values(?,?,?)",
        (op["op"], fingerprint, json.dumps(receipt)),
    )
    return receipt


@router.post("/operations")
def operations(d: dict):
    batch = d.get("items")
    check(isinstance(batch, list) and 0 < len(batch) <= 100, "每次最多同步 100 项")
    results = []
    blocked = set()
    moves = []
    with db(True) as c:
        epoch = generation(c)
        for op in batch:
            if not isinstance(op, dict):
                raise HTTPException(422, "操作格式错误")
            if op.get("id") in blocked:
                continue
            try:
                validate(op)
                result = apply(c, op, epoch, moves)
            except HTTPException as exc:
                result = {"state": "conflict", "reason": exc.detail, "remote": None}
            if result["state"] == "conflict":
                blocked.add(op.get("id"))
            results.append(dict(result, op=op.get("op")))
        if moves:
            from .agent import manual

            manual(c, moves)
        return {"epoch": epoch, "results": results}


INCREMENTAL = (
    "event",
    "task",
    "draft",
    "collection",
    "rule",
    "template",
    "minutes",
    "tracker",
    "profile",
    "recipientGroup",
)


def entities(c, data, since, compact):
    # Mailboxes and model permissions/meters are always read together.
    for kind in ("account", "model"):
        data[kind] = items(c, kind)
    if not compact or not data["delta"]:
        for kind in INCREMENTAL:
            data[kind] = items(c, kind)
        return
    removed = {kind: [] for kind in INCREMENTAL}
    data.update({kind: [] for kind in INCREMENTAL})
    for row in c.execute(
        """select r.* from records r join
       (select distinct rid from changes where seq>?) x on x.rid=r.id
       order by r.updated desc""",
        (since,),
    ):
        kind = row["kind"]
        if kind in removed:
            if row["deleted"]:
                removed[kind].append(row["id"])
            else:
                data[kind].append(decode(row))
    data["removed"] = removed


@router.post("/sync/attention")
def attention(body: dict):
    """Bounded, read-only recheck before reconnecting. Never return file payloads."""
    from . import threads
    from .store import now

    drafts = body.get("drafts", [])
    events = body.get("events", [])
    check(
        isinstance(drafts, list)
        and isinstance(events, list)
        and len(drafts) <= 12
        and len(events) <= 30,
        "超出优先核对范围",
    )
    with db() as c:
        c.execute("begin")
        if body.get("epoch") != generation(c):
            return {"reset": True, "changes": []}
        changes = []
        for e in events:
            check(isinstance(e, dict) and isinstance(e.get("id"), str), "日程标识无效")
            current = find(c, e["id"], "event")
            if not current or current["rev"] != e.get("rev"):
                changes.append(
                    {
                        "kind": "event",
                        "id": e["id"],
                        "state": "已移除"
                        if not current
                        else "已取消"
                        if current.get("cancelled")
                        else "已更新",
                        **{
                            k: current[k]
                            for k in ("title", "start", "end", "place")
                            if current and k in current
                        },
                    }
                )
        for draft in drafts:
            check(
                isinstance(draft, dict)
                and isinstance(draft.get("source"), str)
                and type(draft.get("cursor")) is int,
                "草稿来源无效",
            )
            mid = draft["source"]
            if not find(c, mid, "mail"):
                changes.append(
                    {
                        "kind": "draft",
                        "draft": draft.get("id"),
                        "id": mid,
                        "state": "原信已移除",
                    }
                )
                continue
            ctx = threads.context(c, mid)
            newer = sorted(
                [
                    m
                    for m in ctx["items"] + ctx["related"]
                    if m["id"] != mid and m["seq"] > draft["cursor"]
                ],
                key=lambda m: -m["seq"],
            )
            if newer:
                original = next(x for x in ctx["items"] if x["id"] == mid)
                changes.append(
                    {
                        "kind": "draft",
                        "draft": draft.get("id"),
                        "id": mid,
                        "state": "有新往来",
                        "count": len(newer),
                        "latest": newer[0],
                        "original": original,
                    }
                )
        return {"changes": changes, "checked": now()}
