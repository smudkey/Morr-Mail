"""Reviewed iCalendar exchange, sharing occurrence IDs and revision rules with mail."""

import hashlib
from collections import defaultdict

from fastapi import APIRouter, HTTPException, UploadFile
from icalendar import Calendar

from . import calendar
from .store import check, db, decode, get, items, log
from .sync import generation

router = APIRouter()
MAX_SIZE = 2 * 1024 * 1024


def parse(raw, account):
    check(0 < len(raw) <= MAX_SIZE, "请选择 2 MB 以内的日历文件")
    try:
        cal = Calendar.from_ical(raw)
        events = cal.walk("VEVENT")
    except Exception as exc:
        raise HTTPException(422, "日历文件无法读取") from exc
    check(1 <= len(events) <= 100, "每批请提供 1 至 100 个日程组件")
    check(
        str(cal.get("method", "")).upper() in ("", "REQUEST", "PUBLISH", "CANCEL"),
        "不支持此日历方法",
    )
    groups = defaultdict(list)
    for e in events:
        organizer = str(e.get("organizer", "")).lower().removeprefix("mailto:")
        uid = str(e.get("uid", ""))
        check(uid.strip() and len(uid) <= 512, "日程缺少有效 UID")
        sid = calendar.hashid(account, organizer, uid)
        method = (
            "CANCEL" if str(cal.get("method", "")).upper() == "CANCEL" else "PUBLISH"
        )
        groups[sid].append(
            (
                method,
                e,
                {
                    "account": account,
                    "address": organizer,
                    "subject": str(e.get("summary", "未命名日程")),
                    "id": "",
                },
            )
        )
    return groups


def process(c, rows):
    for method, e, m in sorted(rows, key=lambda x: "recurrence-id" in x[1]):
        calendar.apply(c, method, e, m)


def plan(c, raw, account):
    a = get(c, account, "account")
    check(not a.get("disabled"), "邮箱已停用", 409)
    groups = parse(raw, account)
    before = {x["id"]: x for x in items(c, "event")}
    revisions = sorted(
        (x["id"], x["rev"]) for k in ("event", "series") for x in items(c, k)
    )
    proof = calendar.hashid(
        generation(c), account, a["rev"], hashlib.sha256(raw).hexdigest(), revisions
    )
    previews = []
    changed = {}
    for sid, rows in groups.items():
        first = rows[0]
        preview = {
            "id": sid,
            "title": first[2]["subject"],
            "organizer": first[2]["address"],
            "changes": [],
        }
        previews.append(preview)
        uid = str(first[1]["uid"])
        if (
            uid.endswith("@nasmail.local")
            and uid.removesuffix("@nasmail.local") in before
        ):
            preview["skip"] = "来自本地已导出的日程"
            continue
        c.execute("savepoint preview_calendar")
        try:
            process(c, rows)
            for record in c.execute(
                "select * from records where kind='event' and not deleted and json_extract(doc,'$.series')=?",
                (sid,),
            ):
                x = decode(record)
                if x.get("rev") != before.get(x["id"], {}).get("rev"):
                    changed[x["id"]] = x
        except (
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
            OverflowError,
            HTTPException,
        ):
            preview["skip"] = "格式不支持或日期无效"
        finally:
            c.execute("rollback to preview_calendar")
            c.execute("release preview_calendar")

        check(len(changed) <= 500, "展开超过 500 场，请拆分日历文件")
    by_id = {x["id"]: x for x in previews}
    # Other groups can be deselected, so retain conflicts with their original slots too.
    after = {**before, **changed}
    for key, x in changed.items():
        prev = before.get(key)
        clashes = (
            []
            if x.get("cancelled")
            else [
                y["title"]
                for y in [
                    *after.values(),
                    *(
                        old
                        for mid, old in before.items()
                        if mid in changed and old.get("series") != x["series"]
                    ),
                ]
                if y["id"] != key
                and not y.get("cancelled")
                and y.get("attendance") != "DECLINED"
                and x["start"] < y["end"]
                and y["start"] < x["end"]
            ]
        )
        by_id[x["series"]]["changes"].append(
            {
                "kind": "取消" if x.get("cancelled") else "更新" if prev else "新增",
                "title": x["title"],
                "start": x["start"],
                "end": x["end"],
                "place": x.get("place", ""),
                "oldStart": prev and prev["start"],
                "conflicts": list(dict.fromkeys(clashes))[:5],
                "truncated": x.get("truncated", False),
                "mail": bool(prev and prev.get("source")),
            }
        )
    for p in previews:
        if not p["changes"]:
            p.setdefault("skip", "相同或较旧的版本，或没有可取消的场次")
    return {"proof": proof, "rows": previews}, groups


@router.post("/calendars/preview")
def preview(account: str, file: UploadFile):
    raw = file.file.read(MAX_SIZE + 1)
    with db(True) as c:
        return plan(c, raw, account)[0]


@router.post("/calendars/apply")
def commit(
    account: str, proof: str, selected: str, file: UploadFile, confirmed: bool = False
):
    check(confirmed, "请确认要应用的日程变更")
    raw = file.file.read(MAX_SIZE + 1)
    return apply_plan(account, raw, proof, set(selected.split(",")))


def apply_plan(account, raw, proof, keys):
    with db(True) as c:
        p, groups = plan(c, raw, account)
        check(proof == p["proof"], "日程或文件已发生变化，请重新预览", 409)
        check(
            keys
            and keys
            <= {x["id"] for x in p["rows"] if x["changes"] and not x.get("skip")},
            "请重新选择日程",
            409,
        )
        for sid in keys:
            process(c, groups[sid])
        log(c, f"已从外部日历同步 {len(keys)} 项日程")
        return {"applied": len(keys)}
