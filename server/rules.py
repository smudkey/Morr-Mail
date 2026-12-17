"""Deterministic mailbox classification, user rules and follow-up bookkeeping."""

import re
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter

from . import automatic, followup
from .agent import IMPORTANT, SUB, card, exception, messages, protected
from .life import BILL
from .store import check, db, decode, find, get, items, log, now, save

router = APIRouter()
PATTERNS = {
    "行程": r"航班|登机|机票|火车票|高铁|酒店|入住|行程单|预约|取件|flight|boarding|reservation",
    "账单": r"账单|还款|扣款|续费|还款日|billing|renewal",
    "订单": r"订单|发货|保修|物流|授权码|快递|license|warranty|shipped",
    "票据": r"发票|报销|退款|收据|invoice|receipt",
    "会议": r"会议|邀约|约见|meeting|invite",
}


def categories(m):
    text = m["subject"] + "\n" + m["body"][:8000]
    found = [k for k, p in PATTERNS.items() if re.search(p, text, re.IGNORECASE)]
    if m.get("mailingList") or SUB.search(text):
        found.append("订阅")
    return found or ["人际"]


def classify(m):
    text = m["subject"] + "\n" + m["body"][:4000]
    urgent = IMPORTANT.search(text)
    need = re.search(
        "请回复|请确认|请提供|请问|需要你|请核对|需要您|[?？]|please respond",
        text,
        re.IGNORECASE,
    )
    facts = re.search(
        r"(?:今天|明天|本周|下周|周[一二三四五六日]|\d{1,2}月\d{1,2}日|\d{4}-\d\d-\d\d).{0,14}?(?:前|截止|到期|[0-2]?\d[:：]\d\d)",
        text,
    )
    return {
        "category": "、".join(categories(m)),
        "urgency": bool(urgent),
        "requiresReply": bool(need),
        "deadlineText": facts[0] if facts else "",
        "reason": urgent[0] if urgent else need[0] if need else "未读来信",
    }


def matches(m, r):
    if (
        r.get("exactSender")
        and r.get("sender", "").strip().casefold() != m["address"].strip().casefold()
    ):
        return False
    return (
        (not r.get("account") or r["account"] == m["account"])
        and (
            r.get("sender", "").strip().casefold()
            in (m["address"] + " " + m["sender"]).casefold()
        )
        and (
            r.get("phrase", "").strip().casefold()
            in (m["subject"] + "\n" + m["body"]).casefold()
        )
    )


def priority_trail(m, old, reason, rule=""):
    m["priorityTrail"] = [
        {
            "old": old or 0,
            "value": m["priority"],
            "reason": reason,
            "rule": rule,
            "at": now(),
        },
        *m.get("priorityTrail", []),
    ][:20]


def is_lowering(rule):
    return rule.get("effect") in ("archive", "mute") or (
        rule.get("effect") == "priority" and rule.get("level") == -1
    )


def on_mail(c, m):
    if m["box"] != "inbox":
        return
    group = c.execute(
        "select group_id from conversation where mid=?", (m["id"],)
    ).fetchone()
    related = set()
    if group and not m.get("automatic"):
        related = {
            x[0]
            for x in c.execute(
                "select mid from conversation where account=? and group_id=? and mid<>?",
                (m["account"], group[0], m["id"]),
            )
        }
        for t in items(c, "task"):
            if (
                t.get("source") in related
                and not t.get("done")
                and t.get("lane") == "promise"
            ):
                save(c, "task", dict(t, promisePending=m["id"], remindAfter=0))
                continue
            if (
                t.get("source") in related
                and not t.get("done")
                and t.get("lane") in ("waiting", "partial", "review")
            ):
                if t.get("tracking"):
                    if not followup.record(t, m):
                        continue
                elif t.get("lane") == "waiting":
                    t.update(lane="review", reply=m["id"])
                else:
                    continue
                save(c, "task", t)
                log(c, "等待中的会话收到新回复 · " + m["subject"], m["id"])
        for key in related:
            prev = find(c, key, "mail")
            if prev and prev.get("snooze", 0) > now() and m["date"] >= prev["date"]:
                save(
                    c,
                    "mail",
                    dict(
                        prev,
                        snooze=0,
                        snoozeView=prev.get("snoozeView")
                        if prev.get("snoozeView") not in (None, "", "active")
                        else "所有:rank",
                        wokenBy=m["id"],
                        wokenAt=now(),
                        wokenFrom=prev["snooze"],
                    ),
                )
    ranked = False
    for rule in sorted(
        items(c, "rule"),
        key=lambda x: (bool(x.get("exactSender")), bool(x.get("account"))),
        reverse=True,
    ):
        if (
            not rule.get("enabled")
            or (rule.get("expires") and rule["expires"] <= now())
            or rule.get("effect")
            not in (
                "star",
                "mute",
                "archive",
                "desktop",
                "watch",
                "priority",
                "invoice",
                "translation",
            )
            or any(
                not isinstance(rule.get(k, ""), str)
                for k in ("phrase", "sender", "title")
            )
            or not (rule.get("sender", "").strip() or rule.get("phrase", "").strip())
            or not matches(m, rule)
        ):
            continue
        effect = rule["effect"]
        if effect in ("invoice", "translation"):
            automatic.apply(c, rule, m)
            continue
        if effect in ("priority", "mute") and ranked:
            continue
        if is_lowering(rule) and (
            exception(m, protected(c))
            or BILL.search(m["subject"] + " " + m["body"][:8000])
            or m.get("requiresReply")
            or m.get("deadlineText")
        ):
            continue
        if not c.execute(
            "insert or ignore into receipts_seen values(?,?)", (rule["id"], m["id"])
        ).rowcount:
            continue
        task = None
        if effect in ("watch", "desktop"):
            task = save(
                c,
                "task",
                {
                    "title": rule.get("title", "关注") + " · " + m["subject"],
                    "source": m["id"],
                    "done": False,
                    "lane": effect,
                    "due": now(),
                },
            )
            if effect == "watch":
                save(c, "rule", dict(rule, enabled=False))
            field, value = "star", True
        else:
            field, value = {
                "archive": ("box", "archive"),
                "mute": ("priority", -1),
                "star": ("star", True),
                "priority": ("priority", rule.get("level", 2)),
            }[effect]
        old = m.get(field)
        m = dict(m, **{field: value})
        if field == "priority":
            ranked = True
            priority_trail(m, old, rule["title"], rule["id"])
        m = save(c, "mail", m)
        save(
            c,
            "ruleRun",
            {
                "rule": rule["title"],
                "ruleId": rule["id"],
                "source": m["id"],
                "field": field,
                "old": old,
                "value": value,
                "revAfter": m["rev"],
                "subject": m["subject"],
                "task": task["id"] if task else "",
            },
        )
        log(c, "规则「" + rule.get("title", "规则") + "」· " + m["subject"], m["id"])


@router.post("/rules/preview")
def preview(d: dict):
    check(
        d.get("sender", "").strip() or d.get("phrase", "").strip(),
        "请指定发件人或关键词",
    )
    with db() as c:
        holds = protected(c)
        results = []
        if d.get("effect") == "digest":
            d = dict(d, after=now() - 7 * 86400000)
        for m in messages(c, d, d.get("effect") != "digest"):
            if matches(m, d):
                reason = (
                    (
                        exception(m, holds)
                        or (
                            "账单、需回复或有时限"
                            if BILL.search(m["subject"] + " " + m["body"][:8000])
                            or m.get("requiresReply")
                            or m.get("deadlineText")
                            else ""
                        )
                    )
                    if is_lowering(d)
                    else ""
                )
                if d.get("effect") == "invoice" and not automatic.eligible(m):
                    reason = "未发现票据线索"
                results.append(dict(card(m), skip=reason))
        return {"total": len(results), "items": results[:50]}


@router.post("/rules/undo/{id}")
def undo(id: str):
    with db(True) as c:
        result = get(c, id, "ruleRun")
        check(not result.get("undone"), "已撤销，请刷新", 409)
        if result["field"] in ("invoice", "translation"):
            return automatic.undo(c, result)
        m = get(c, result["source"], "mail")
        check(
            not result.get("undone") and m["rev"] == result["revAfter"],
            "邮件已有后续修改，未撤销",
            409,
        )
        field = result["field"]
        if result.get("task"):
            task = find(c, result["task"], "task")
            check(
                task and task["rev"] == 1 and task["source"] == m["id"],
                "关联跟进已被修改，未撤销",
                409,
            )
            save(c, "task", task, True)
        changed = dict(
            m,
            **{
                field: result["old"]
                if result["old"] is not None
                else (False if field == "star" else 0)
            },
        )
        if field == "priority":
            priority_trail(changed, m.get("priority"), "撤销规则：" + result["rule"])
        save(c, "mail", changed)
        return save(c, "ruleRun", dict(result, undone=True))


@router.get("/rules/history")
def history():
    with db() as c:
        return [
            {k: v for k, v in decode(r).items() if k not in ("translation", "members")}
            for r in c.execute(
                "select * from records where kind='ruleRun' order by updated desc limit 50"
            )
        ]


@router.get("/center")
def center(
    tab: str = "订阅", account: str = "", q: str = "", after: int = 0, before: int = 0
):
    by = {}
    with db() as c:
        for m in messages(c, {"account": account, "after": after, "before": before}):
            tags = m.get("category") or "、".join(categories(m))
            if tab != "联系人" and tab != "全部" and tab not in tags:
                continue
            if (
                q.casefold()
                not in (
                    m["subject"] + m["body"] + m["sender"] + m["address"]
                ).casefold()
            ):
                continue
            key = (m["account"], m["address"].casefold())
            row = by.setdefault(
                key,
                {
                    "account": m["account"],
                    "address": m["address"],
                    "name": m["sender"],
                    "count": 0,
                    "unread": 0,
                    "last30": 0,
                    "seen30": 0,
                    "mails": [],
                },
            )
            row["count"] += 1
            if now() - 30 * 86400000 <= m["date"] <= now() + 60000:
                row["last30"] += 1
                row["seen30"] += int(bool(m.get("seen")))
            if not m.get("seen"):
                row["unread"] += 1
            if len(row["mails"]) < 20:
                row["mails"].append(
                    dict(
                        card(m),
                        tags=tags,
                        mailingList=m.get("mailingList", False),
                        star=m.get("star"),
                        seen=m.get("seen", False),
                        snooze=m.get("snooze", 0),
                        preview=m.get("body", "")[: 800 if tab == "订阅" else 160],
                        fileCount=len(m["files"]),
                    )
                )
    return list(by.values())[:150]


def next_digest(ts, weekday):
    zone = ZoneInfo("Asia/Shanghai")
    dt = datetime.fromtimestamp(ts / 1000, zone)
    slot = dt.replace(hour=17, minute=0, second=0, microsecond=0) + timedelta(
        days=(weekday - dt.weekday()) % 7
    )
    if slot <= dt:
        slot += timedelta(days=7)
    return int(slot.timestamp() * 1000)


def configure(obj, prev):
    expires = obj.get("expires", 0)
    check(type(expires) is int and 0 <= expires < 8640000000000000, "截止时间无效")
    check(
        not obj.get("enabled") or not expires or expires > now(),
        "截止时间已过，请先续期",
    )
    if obj["effect"] == "priority":
        check(
            type(obj.get("level", 2)) is int and -1 <= obj.get("level", 2) <= 3,
            "优先级无效",
        )
    if obj["effect"] == "digest":
        day = obj.get("weekday", 4)
        check(type(day) is int and day in range(7), "请选择星期")
        obj.update(weekday=day, nextRun=next_digest(now(), day))
    else:
        obj.pop("nextRun", None)


def tick():
    t = now()
    with db() as c:
        rules = items(c, "rule")
    for rule in rules:
        if not rule.get("enabled"):
            continue
        if rule.get("expires") and rule["expires"] <= t:
            with db(True) as c:
                cur = find(c, rule["id"], "rule")
                if cur and cur["rev"] == rule["rev"]:
                    save(c, "rule", dict(cur, enabled=False))
            continue
        if rule.get("effect") != "digest" or rule.get("nextRun", t + 1) > t:
            continue
        end = next_digest(t, rule["weekday"]) - 7 * 86400000
        start = end - 7 * 86400000
        with db() as c:
            refs = []
            total = 0
            for m in messages(
                c, {"account": rule.get("account", ""), "after": start, "before": end}
            ):
                if not matches(m, rule):
                    continue
                total += 1
                if len(refs) < 100:
                    refs.append(
                        dict(
                            card(m),
                            urgent=bool(m.get("urgency") or m.get("requiresReply")),
                            excerpt=m["body"][:180],
                        )
                    )
        with db(True) as c:
            cur = find(c, rule["id"], "rule")
            if not cur or cur["rev"] != rule["rev"]:
                continue
            save(
                c,
                "digest",
                {
                    "title": rule["title"],
                    "rule": rule["id"],
                    "start": start,
                    "end": end,
                    "total": total,
                    "sources": refs,
                },
            )
            save(c, "rule", dict(cur, nextRun=next_digest(t, cur["weekday"])))
            log(c, "周报已生成 · " + rule["title"] + " · " + str(total) + " 封")


@router.get("/rules/reports")
def reports():
    with db() as c:
        return [
            decode(r)
            for r in c.execute(
                "select * from records where kind='digest' and not deleted order by updated desc limit 12"
            )
        ]


def observe(c, m, before):
    if m["box"] == "archive" and before["box"] == "inbox" and m.get("address"):
        c.execute(
            "insert or replace into archive_examples values(?,?,?,?)",
            (m["id"], m["account"], m["address"].lower(), now()),
        )
    elif m["box"] != "archive":
        c.execute("delete from archive_examples where mid=?", (m["id"],))


@router.get("/rules/suggestions")
def suggestions():
    with db() as c:
        ignore = {
            (r["account"], r["sender"].lower())
            for r in items(c, "rule")
            if r.get("effect") == "archive" and r.get("sender") and r.get("account")
        }
        candidates = {}
        for row in c.execute(
            """select e.account,e.address,e.mid,json_extract(m.doc,'$.subject') as subject
             from archive_examples e join records m on m.id=e.mid where not m.deleted
             and json_extract(m.doc,'$.box')='archive' and e.at>=? order by e.at desc limit 1000""",
            (now() - 30 * 86400000,),
        ):
            k = (row["account"], row["address"])
            if k not in ignore:
                candidates.setdefault(k, []).append(
                    {"id": row["mid"], "subject": row["subject"]}
                )
        return [
            {"account": k[0], "sender": k[1], "count": len(v), "samples": v[:3]}
            for k, v in candidates.items()
            if len(v) >= 3
        ][:8]


@router.post("/rules/parse")
def parse_rule(d: dict):
    text = str(d.get("text", "")).strip().rstrip("。")
    check(
        text
        and len(text) <= 180
        and not re.search("不要|禁止|取消|删除|转发|发送|不再", text),
        "请填写单条肯定指令，不支持删除、转发或发送",
    )
    weekly = re.fullmatch(r"每周([一二三四五六日天])\s*(?:汇总|整理)\s*(.+)", text)
    if weekly:
        phrase = weekly[2].removesuffix("沟通").removesuffix("邮件").strip()
        check(phrase, "请填写项目词")
        return {
            "title": text,
            "weekday": min(6, "一二三四五六日天".index(weekly[1])),
            "effect": "digest",
            "phrase": phrase,
            "sender": "",
        }
    match = re.fullmatch(
        r"(?:自动)?(归档|静音|加星|优先处理|等待|关注|回电脑处理)\s*(来自|包含|主题包含)?\s*(.+)",
        text,
    )
    check(match, "可输入：归档来自小王的邮件、关注包含退款的邮件、每周五汇总项目沟通")
    value = re.sub("(的邮件|的来信|邮件|来信)$", "", match[3]).strip()
    check(value, "请补全发件人或关键词")
    sender = match[2] == "来自" or (not match[2] and "@" in value)
    action = {
        "归档": "archive",
        "静音": "mute",
        "加星": "star",
        "优先处理": "priority",
        "关注": "watch",
        "等待": "watch",
        "回电脑处理": "desktop",
    }[match[1]]
    return {
        "title": text,
        "effect": action,
        "sender": value if sender else "",
        "phrase": "" if sender else value,
    }


@router.get("/rules/translation/{id}")
def translated(id: str):
    with db() as c:
        job = get(c, id, "ruleRun")
        check(job.get("translation") and not job.get("undone"), "没有可用译文", 404)
        m = get(c, job["source"], "mail")
        a = get(c, m["account"], "account")
        model = get(c, "localModel", "model")
        check(
            not a.get("disabled")
            and a.get("routes", {}).get("translate") == "localModel"
            and a.get("policyRev", 0) == job["policyRev"]
            and model["rev"] == job["modelRev"]
            and not model.get("removed"),
            "模型或授权已变化，请手动重新翻译",
            409,
        )
        return {"text": job["translation"]}
