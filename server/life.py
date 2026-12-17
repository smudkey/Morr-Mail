"""Local itinerary, billing and purchase evidence. Only explicit decisions change reminders."""

import hashlib
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException

from . import calendar, host
from .store import check, db, decode, find, get, log, now, save, uid

router = APIRouter()
ZONE = ZoneInfo("Asia/Shanghai")
DATE = re.compile(
    r"(?<!\d)(?:(20\d\d)[年./-])?(\d{1,2})[月./-](\d{1,2})[日号]?(?!\d)(?:[ T]*(上午|下午|晚上|中午)?[ ]*(\d{1,2})[:：点时](\d{2})?)?"
)
MONEY = re.compile(
    r"(?:[¥￥$€]|CNY|USD|RMB|HKD|人民币)\s*-?\d[\d,]{0,20}(?:\.\d{1,2})?|-?\d[\d,]{0,20}(?:\.\d{1,2})?\s*(?:万元|美元|欧元|港元|元)",
    re.IGNORECASE,
)
NUMBER = re.compile(
    r"(?:订单(?:编?号|号码)|订票号|预订号|预定号|预约号|预订编号|预订编码|取件码|保单号|合同编号|物流单号|运单号|账单号|订单ID|booking\s*(?:ref(?:erence)?|id)|order\s*(?:number|no\.?|id|#))\s*[:：#]?\s*([A-Z0-9][A-Z0-9_-]{2,49})(?![A-Z0-9_-])",
    re.IGNORECASE,
)
BILL = re.compile(
    r"账单|还款|扣款|应缴|缴费|续费|账期|billing|renewal|payment (?:received|due)",
    re.IGNORECASE,
)
TRIP = re.compile(
    r"机票|航班|登机|火车票|高铁|列车|酒店|入住|行程单|活动报名|取件|预约|flight|boarding|reservation|hotel",
    re.IGNORECASE,
)
ORDER = re.compile(
    r"订单|发货|保修|物流|授权码|快递|运单|退货|保单|续保|许可到期|license|warranty|shipped|order (?:id|no|number)",
    re.IGNORECASE,
)


def digest(*parts):
    return "life" + hashlib.sha256("\0".join(parts).encode()).hexdigest()[:32]


def dates(text, ts):
    try:
        base = datetime.fromtimestamp(ts / 1000, ZONE)
    except (ValueError, OSError, OverflowError):
        return []
    out = []
    for match in DATE.finditer(text):
        year, month, day, period, hour, minute = match.groups()
        h = int(hour or 9)
        if period in ("下午", "晚上", "中午") and h < 12:
            h += 12
        if not year and match[0].count(".") == 1:
            continue
        try:
            d = datetime(
                int(
                    year or (base.year + int(base.month == 12 and month in ("1", "01")))
                ),
                int(month),
                int(day),
                h,
                int(minute or 0),
                tzinfo=ZONE,
            )
        except ValueError:
            continue
        out.append(
            (
                text[max(0, match.start() - 16) : match.start()],
                int(d.timestamp() * 1000),
                match[0],
            )
        )
    return out


def facts(m, tab):
    text = (m["subject"] + "\n" + m["body"][:8000]).split("\n>")[0]
    if not {"行程": TRIP, "账单": BILL, "订单": ORDER}[tab].search(text):
        return None
    ids = list(NUMBER.finditer(text))
    primary = next((x for x in ids if not x[0].startswith(("运单", "物流"))), None)
    ref = primary[1] if primary else ""
    kind = tab
    state = ""
    period = ""
    if tab == "行程":
        kind = next(
            (
                name
                for pattern, name in [
                    (r"航班|机票|flight", "航班"),
                    (r"高铁|列车|火车票", "列车"),
                    (r"酒店|入住|hotel", "酒店"),
                    (r"取件", "取件"),
                    (r"预约|活动报名", "预约"),
                ]
                if re.search(pattern, text, re.IGNORECASE)
            ),
            "行程",
        )
        state = (
            "已取消"
            if re.search(
                r"已取消|取消成功|已退票|航班取消|cancelled", text, re.IGNORECASE
            )
            else "有变更"
            if re.search(r"改签|延误|变更|改期|调整|reschedul", text, re.IGNORECASE)
            else "待出行"
        )
        hints = r"改为|调整至|变更为|改签至|改至|现定|新时间|改签后|新的起飞"
    elif tab == "账单":
        month = re.search(
            r"(?:账期|账单月份|账单周期)\s*[:：]?\s*(20\d\d)[年./-](0?[1-9]|1[0-2])(?!\d)|(?:^|\D)(20\d\d)年(0?[1-9]|1[0-2])月(?:份)?(?:账单|应缴|扣款|还款)",
            text,
        )
        if month:
            period = f"{month[1] or month[3]}-{int(month[2] or month[4]):02}"
        if not period:
            month = re.search(
                r"(?<!\d)(0?[1-9]|1[0-2])月(?:份)?(?:账单|应缴|扣款|还款)", text
            )
            if month:
                try:
                    dt = datetime.fromtimestamp(m["date"] / 1000, ZONE)
                except (ValueError, OSError, OverflowError):
                    dt = None
                if dt:
                    period = f"{dt.year - int(int(month[1]) == 12 and dt.month == 1)}-{int(month[1]):02}"
        tail = re.search(r"(?:尾号|末四位)\s*[:：]?\s*(\d{4})", text)
        if tail:
            ref = ref or "尾号" + tail[1]
        state = (
            "退款"
            if re.search("退款成功|已退款|退款到账", text)
            else "扣款失败"
            if re.search("扣款失败|未扣款|未缴清|未支付|未成功|支付失败", text)
            else "已扣款"
            if re.search(
                r"已扣款|扣款成功|已还清|已缴清|缴费成功|还款成功|支付成功|payment received",
                text,
                re.IGNORECASE,
            )
            else "待核对"
            if re.search("退款|退回", text)
            else "待缴"
        )
        kind = (
            "周期续费"
            if re.search("自动续费|每月|按月|按年|续费|renewal", text, re.IGNORECASE)
            else "账单"
        )
        hints = r"最晚|截止|到期|还款日|续费日|应缴日|扣款日|payment due"
    else:
        state = next(
            (
                s
                for pattern, s in [
                    (r"退货成功|已退货|已退款|退款成功|订单已取消", "已退货或取消"),
                    (r"申请退货|退货中|退款中", "退货中"),
                    (r"保修|质保|warranty", "保修"),
                    (r"授权码|许可|license", "软件许可"),
                    (r"保单|续保", "保险"),
                    (r"发票|invoice", "发票"),
                    (r"发货|运单|物流|快递|shipped", "物流"),
                ]
                if re.search(pattern, text, re.IGNORECASE)
            ),
            "订单",
        )
        hints = r"到期|截止|保修至|质保至|有效期至|续保|预计送达|expires?"
    choices = dates(text, m["date"])
    chosen = next(
        (x for x in reversed(choices) if re.search(hints, x[0], re.IGNORECASE)), None
    )
    if not chosen and tab == "行程" and choices:
        chosen = choices[-1] if state == "有变更" else choices[0]
    amounts = list(dict.fromkeys(x[0].strip() for x in MONEY.finditer(text)))[:6]
    code = ref.upper()
    if tab == "账单":
        if period:
            code = period + ":" + code
        elif code.startswith("尾号"):
            code = ""
    elif tab == "行程" and code:
        code = kind + ":" + code
    key = digest(m["account"], m["address"].casefold(), tab, code or m["id"])
    loc = re.search(
        r"(?:地点|地址|会场|出发地|取件地址|登机口|酒店地址)\s*[:：]\s*([^\n\r，。；]{1,100})",
        text,
    )
    return {
        "key": key,
        "id": m["id"],
        "rev": m["rev"],
        "account": m["account"],
        "subject": m["subject"],
        "sender": m["sender"],
        "address": m["address"],
        "date": m["date"],
        "tab": tab,
        "kind": kind,
        "status": state,
        "reference": ref,
        "period": period,
        "amounts": amounts,
        "place": loc[1].strip() if loc else "",
        "numbers": list(dict.fromkeys(x[1] for x in ids))[:8],
        "time": chosen[1] if chosen else 0,
        "timeText": chosen[2] if chosen else "",
        "preview": m["body"][:260],
        "attachments": len(m["files"]),
    }


def feed(c, tab, account="", limit=2000):
    check(tab in ("行程", "账单", "订单"), "请选择支持的类别")
    sql = """select r.* from records r join conversation t on r.id=t.mid
       where r.kind='mail' and not r.deleted and json_extract(r.doc,'$.box') in ('inbox','archive')"""
    args = []
    if account:
        sql += " and t.account=?"
        args.append(account)
    sql += " order by json_extract(r.doc,'$.date') desc,t.seq desc limit ?"
    for r in c.execute(sql, (*args, limit)):
        row = facts(decode(r), tab)
        if row:
            yield row


@router.get("/life")
def overview(tab: str, account: str = ""):
    with db() as c:
        return list(feed(c, tab, account))


@router.post("/life/{mid}")
def decide(mid: str, body: dict):
    tab = body.get("tab")
    action = body.get("action")
    check(
        tab in ("行程", "账单", "订单") and action in ("track", "close", "reopen"),
        "操作无效",
    )
    with db(True) as c:
        m = get(c, mid, "mail")
        item = facts(m, tab)
        check(
            item
            and item["key"] == body.get("key")
            and m["rev"] == body.get("rev")
            and m["box"] in ("archive", "inbox"),
            "原信已更新，请刷新",
            409,
        )
        key = item["key"]
        prev = find(c, key, "tracker") or {"id": key, "rev": 0}
        check(prev["rev"] == body.get("version"), "追踪状态已在其他设备更新", 409)
        latest = next((x for x in feed(c, tab, m["account"]) if x["key"] == key), None)
        check(
            latest and latest["id"] == mid, "已有新通知或超出近期范围，请重新核对", 409
        )
        is_event = tab == "行程"
        target = "event" if is_event else "task"
        old = find(c, prev["link"], target) if prev.get("link") else None
        check(
            (old or {}).get("rev", 0) == body.get("linkRev", 0),
            "日程或跟进已更新，请刷新后核对",
            409,
        )
        if old:
            check(
                old.get("tracker") == key
                and not old.get("guests")
                and not old.get("calUid")
                and not old.get("personalSeries")
                and not (is_event and host.in_flight(c, old["id"])),
                "请在原日程中手动处理",
                409,
            )
        link = old
        if action == "track":
            check(prev.get("state") != "closed", "请先恢复追踪", 409)
            start = body.get("time")
            check(type(start) is int and 0 < start < 4102444800000, "请核对日期和时间")
            title = body.get("title", "")
            check(
                isinstance(title, str) and 0 < len(title.strip()) <= 200, "请核对标题"
            )
            obj = dict(
                old or {"id": uid(), "rev": 0},
                tracker=key,
                title=title.strip(),
                source=mid,
            )
            if is_event:
                end = body.get("end")
                place = body.get("place", "")
                offset = body.get("offset", 30)
                check(
                    type(end) is int
                    and start < end <= start + 31 * 86400000
                    and isinstance(place, str)
                    and len(place) <= 300
                    and type(offset) is int
                    and -1 <= offset <= 10080,
                    "请核对结束时间、地点与提醒",
                )
                if old and old["start"] != start:
                    obj["previousStart"] = old["start"]
                if old and old.get("place") != place:
                    obj["previousPlace"] = old.get("place", "")
                if not old or old.get("offset") != offset:
                    obj.update(extraOffsets=[], reminderDevice="")
                obj.update(
                    start=start,
                    end=end,
                    place=place,
                    offset=offset,
                    cancelled=False,
                    eventType="travel",
                )
                try:
                    link = calendar.personal(
                        c,
                        obj,
                        {
                            "timezone": body.get("timezone", "Asia/Shanghai"),
                            "allowConflict": body.get("allowConflict") is True,
                        },
                    )
                except (ValueError, TypeError, OverflowError, OSError) as exc:
                    raise HTTPException(400, "请核对时区和时间") from exc
            else:
                link = save(c, "task", dict(obj, due=start, done=False, lane="todo"))
        elif action == "close" and old:
            link = save(
                c,
                target,
                dict(old, **({"cancelled": True} if is_event else {"done": True})),
            )
        state = {"close": "closed", "reopen": "open", "track": "active"}[action]
        change = {
            "at": now(),
            "action": action,
            "source": mid,
            "time": (link or {}).get("start" if is_event else "due", 0),
            "status": item["status"],
        }
        tracker = save(
            c,
            "tracker",
            dict(
                prev,
                tab=tab,
                state=state,
                account=m["account"],
                source=mid,
                sourceDate=m["date"],
                sourceArrival=c.execute(
                    "select seq from conversation where mid=?", (mid,)
                ).fetchone()[0],
                link=link["id"] if link else "",
                history=[change, *prev.get("history", [])][:30],
            ),
        )
        log(
            c,
            tab
            + " · "
            + {"closed": "已结束", "open": "已重新开启", "active": "已设置提醒"}[state]
            + " · "
            + m["subject"],
            mid,
        )
        return tracker
