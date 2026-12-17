"""A fictional editorial studio. Populate an empty, isolated local mailbox only."""

from datetime import datetime, timedelta
from email.message import EmailMessage
from email.utils import format_datetime
from zoneinfo import ZoneInfo

from icalendar import Calendar, Event

from . import followup
from .mail import ingest, instant
from .store import ROOT, check, db, get, log, save

ZONE = ZoneInfo("Asia/Shanghai")
PEOPLE = {
    "我": ("me@nas.example", 20),
    "林知夏": ("zhixia@studio.example", 26),
    "周明远": ("mingyuan@studio.example", 15),
    "许嘉宁": ("jianing@studio.example", 19),
    "沈岚": ("lan@paper.example", 21),
    "杜衡": ("du@print.example", 24),
    "顾一帆": ("yifan@studio.example", 25),
    "苏晓": ("xiao@studio.example", 27),
    "陈悦": ("yue@design.example", 30),
    "高远": ("yuan@partner.example", 32),
    "远行商旅": ("notice@travel.example", None),
    "城市书店": ("orders@bookstore.example", None),
    "编辑部周报": ("weekly@studio.example", None),
}
STEPS = ["摄影师补充校样意见", "客户临时改期", "财务补发住宿清单", "印厂发来最终报价"]


def contact(name):
    return f"{'Alex' if name == '我' else name} <{PEOPLE[name][0]}>"


def invite(start, received, revision):
    cal = Calendar()
    cal.add("prodid", "-//NAS Mail//Demo//ZH")
    cal.add("version", "2.0")
    cal.add("method", "REQUEST")
    event = Event()
    event.add("uid", "client-check@partner.example")
    event.add("sequence", revision)
    event.add("dtstamp", received)
    event.add("dtstart", start)
    event.add("dtend", start + timedelta(minutes=30))
    event.add("summary", "城市书店 · 春季刊陈列确认")
    event.add("location", "线上会议室" if not revision else "B 座 502")
    event.add("organizer", "mailto:" + PEOPLE["高远"][0])
    for name in ("我", "陈悦", "顾一帆"):
        event.add("attendee", "mailto:" + PEOPLE[name][0])
    cal.add_component(event)
    return ("陈列确认.ics", cal.to_ical())


def deliver(
    c,
    key,
    when,
    sender,
    subject,
    body,
    *,
    to=("我",),
    reply=None,
    files=(),
    box="inbox",
    seen=False,
    priority=0,
    star=False,
    snooze=0,
):
    """Use the production MIME, conversation, invitation and reply-tracking paths."""
    msg = EmailMessage()
    msg["From"] = contact(sender)
    msg["To"] = ", ".join(contact(name) for name in to)
    msg["Subject"] = subject
    msg["Date"] = format_datetime(when)
    msg["Message-ID"] = f"<{key}@workday.example>"
    if reply:
        msg["In-Reply-To"] = reply["messageId"]
        msg["References"] = " ".join([*reply["refs"], reply["messageId"]])
    if sender == "编辑部周报":
        msg["List-ID"] = "Weekly <weekly.studio.example>"
    msg.set_content(body)
    for filename, content in files:
        kind, subtype = {
            "ics": ("text", "calendar"),
            "csv": ("text", "csv"),
            "jpg": ("image", "jpeg"),
            "txt": ("text", "plain"),
        }[filename.split(".")[-1]]
        msg.add_attachment(
            content.encode("utf-8") if isinstance(content, str) else content,
            maintype=kind,
            subtype=subtype,
            filename=filename,
        )
    mid = ingest(c, msg.as_bytes(), "local", box, seen or box != "inbox")
    return save(
        c,
        "mail",
        dict(
            get(c, mid),
            sample=True,
            photo=PEOPLE[sender][1],
            priority=priority,
            star=star,
            snooze=snooze,
        ),
    )


def populate(c, anchor):
    check(
        not c.execute("select 1 from records limit 1").fetchone(),
        "只可初始化空白演示库",
    )
    now = anchor.astimezone(ZONE).replace(second=0, microsecond=0)
    minute = timedelta(minutes=1)
    today = now.replace(hour=0, minute=0)
    first = now + 22 * minute
    save(
        c,
        "account",
        {
            "id": "local",
            "address": PEOPLE["我"][0],
            "displayName": "Alex",
            "canSend": True,
            "status": "独立演示 · 仅本地投递",
            "demoStep": 0,
            "demoSteps": STEPS,
        },
    )
    save(c, "meta", {"id": "initialized"})
    msgs = {}

    def receive(key, ago, sender, subject, body, parent=None, **options):
        msgs[key] = deliver(
            c,
            key,
            now - ago * minute,
            sender,
            subject,
            body,
            reply=msgs.get(parent),
            **options,
        )

    def send(key, ago, to, subject, body, parent=None):
        receive(key, ago, "我", subject, body, parent, to=to, box="sent")

    def follow(key, label, due, lane="todo", done=False):
        source = msgs[key]
        person = (
            source["sender"]
            if source["box"] != "sent"
            else source["to"].split("<")[0].strip()
        )
        task = {
            "sample": True,
            "title": label,
            "source": source["id"],
            "due": instant(due),
            "person": person,
            "lane": lane,
            "done": done,
        }
        save(c, "task", followup.initialize(c, task))

    def event(key, label, when, duration, room, kind="meeting"):
        save(
            c,
            "event",
            {
                "sample": True,
                "source": msgs[key]["id"],
                "title": label,
                "eventType": kind,
                "start": instant(when),
                "end": instant(when + minute * duration),
                "place": room,
                "offset": 15,
                "details": msgs[key]["body"],
            },
        )

    # Quote, signed proof and production sign-off are distinct decisions.
    price = "春季刊首印报价更新"

    def quote(paper):
        return f"项目,数量,含税金额（元）\n纸张,1000,{paper}\n印刷,1000,6200\n装订,1000,3000\n合计,1000,{paper + 9200}\n"

    receive(
        "q1",
        6 * 1440,
        "杜衡",
        price,
        "首印 1,000 册，含税 16,400 元，运费另计。报价有效期七天。",
        box="archive",
        files=[("春季刊报价_v1.csv", quote(7200))],
    )
    send(
        "qask",
        4 * 1440,
        ("杜衡",),
        "Re: " + price,
        "杜工，预算上限 17,000 元。烦请把纸张、装订分别列出。",
        "q1",
    )
    receive(
        "q2",
        16,
        "杜衡",
        "Re: " + price,
        "Alex，纸张每册涨了 1.20 元，总价从 16,400 元调整到 17,600 元。印刷和装订不变。请在预算复核会上决定是否换纸。",
        "qask",
        files=[("春季刊报价_v2.csv", quote(8400))],
        priority=3,
        star=True,
    )
    receive(
        "notes",
        2 * 1440,
        "沈岚",
        "春季刊预算会纪要",
        "上次约定首印数量不变，不从校对费里补差额。附件是会议纪要。",
        files=[
            (
                "春季刊会议纪要.txt",
                "预算上限：17,000 元。\n保留锁线装订。\n下一步：与印厂讨论替代纸张。",
            )
        ],
        box="archive",
    )
    receive(
        "proof",
        1580,
        "陈悦",
        "湖泊版校样｜请核对封面图与书脊",
        "更新了封面。请确认湖边木屋是否被裁切，书脊文字距边缘 4 毫米。",
        files=[("湖泊版校样.jpg", (ROOT / "public/0.jpg").read_bytes())],
        seen=True,
    )
    send(
        "proofout",
        1430,
        ("沈岚", "林知夏"),
        "Re: 湖泊版校样｜请核对封面图与书脊",
        "沈岚请核书脊，知夏请核图片授权。两项齐了再交印厂。",
        "proof",
    )
    follow("proofout", "收齐两位同事的校样意见", now + minute * 95, "waiting")
    receive(
        "one",
        80,
        "沈岚",
        "Re: 湖泊版校样｜请核对封面图与书脊",
        "书脊安全距离没有问题。封面照片等知夏确认。",
        "proofout",
        seen=True,
        priority=-1,
    )
    receive(
        "client",
        115,
        "高远",
        "邀请：城市书店春季刊陈列确认",
        f"原定 {first + minute * 45:%m 月 %d 日 %H:%M} 开始，先看入口展台，再核对 80 册铺货清单。",
        files=[invite(first + minute * 45, now - 115 * minute, 0)],
        seen=True,
    )
    receive(
        "cover",
        12,
        "周明远",
        "封面打样会｜两种纸张的现场对照",
        f"{first:%m 月 %d 日 %H:%M} 开会，先看湖泊版，再决定要不要换成轻型纸。我带纸样到 A302。",
        seen=True,
    )
    receive(
        "shoot",
        8,
        "林知夏",
        "确认「山野之间」拍摄安排",
        f"Alex，你好！\n\n下周的场地可以预留到 {now + 110 * minute:%H:%M}。请确认 {today + timedelta(days=7):%m 月 %d 日} 的山谷和营地拍摄档期。营地只允许一辆车进场。\n\n知夏",
        files=[
            ("晨雾山谷.jpg", (ROOT / "public/3.jpg").read_bytes()),
            ("日落营地.jpg", (ROOT / "public/9.jpg").read_bytes()),
        ],
        priority=3,
        star=True,
    )
    receive(
        "rail",
        1710,
        "远行商旅",
        "杭州出差｜往返车票已开具",
        "往返交通合计 865 元，电子行程单见附件。",
        box="archive",
        files=[("往返车票.csv", "方向,金额\n去程,435\n返程,430\n")],
    )
    receive(
        "bill",
        70,
        "许嘉宁",
        "差旅报销｜还缺酒店住宿明细",
        "交通 865 元，住宿 1,280 元，合计 2,145 元。住宿发票已有，前台漏掉了逐晚清单。请联系酒店补开。",
        files=[
            ("杭州差旅报销.csv", "类别,金额,状态\n交通,865,齐全\n住宿,1280,缺清单\n")
        ],
        priority=2,
    )
    send(
        "req",
        54,
        ("远行商旅",),
        "Re: 差旅报销｜还缺酒店住宿明细",
        "请补一份酒店逐晚费用明细，谢谢。",
        "bill",
    )
    follow("req", "等商旅补发两晚住宿明细", now - minute * 10, "waiting")
    send(
        "rights",
        2940,
        ("高远",),
        "城市阅读节｜场地开放时间",
        "请确认周末试展能否提前半小时进场，方便布置展架。",
    )
    follow("rights", "确认周末布展时间", now + timedelta(days=2), "waiting")
    receive(
        "qa",
        43,
        "苏晓",
        "小屏验收｜320 像素下的长标题换行与附件操作",
        "最新版本的批注浮层会挡住附件下载按钮。麻烦在小屏、平板和桌面各复测一次。",
        files=[
            (
                "验收清单.csv",
                "宽度,操作\n320,长标题换行\n390,浮层关闭\n768,旋转屏幕\n1440,双栏预览",
            )
        ],
        priority=2,
    )
    receive(
        "defer",
        128,
        "顾一帆",
        "下周展会物料签收人确认",
        "请确认谁负责收取两箱样书，物流单已出。",
        snooze=instant(now + 90 * minute),
    )
    receive(
        "retail",
        29,
        "城市书店",
        "订单 CS-2417｜样书到店数量有差异",
        "应到 80 册，实收 78 册。两册封面有压痕，是否可以补寄？",
        priority=1,
    )
    receive(
        "long",
        187,
        "陈悦",
        "【需要会签】春季刊线下首发展览｜主视觉、三家分店橱窗、活动邀请卡与移动端报名页面最终交付范围及替换说明",
        "我把同一张图的横版、竖版和无字版分别导出了。请核对德胜店是否仍使用旧标志。",
        priority=1,
    )
    receive(
        "en",
        205,
        "高远",
        "Re: Store display / opening hours",
        "Thanks for the samples. Could you send a print-ready sign by tomorrow? A4 portrait, 3 mm bleed on all sides.",
        seen=True,
        box="archive",
    )
    receive(
        "brief",
        236,
        "编辑部周报",
        "编辑部周报｜本周读者反馈",
        "新增订阅 83 人，读者希望增加旅行路线图。此邮件仅供参阅。",
        seen=True,
        priority=-1,
    )
    receive(
        "pickup",
        345,
        "顾一帆",
        "签收记录｜展架已入库",
        "展架 12 件，仓库 C 区 08 号货架，验收单已交行政。",
        seen=True,
    )
    receive(
        "license",
        380,
        "林知夏",
        "版权授权书已入档",
        "湖泊照片的纸质授权书已存档。线上使用请再核对期限。",
        seen=True,
    )
    receive(
        "digest",
        420,
        "周明远",
        "产品周会纪要",
        "上周遗留的筛选问题已修复，另有两项交互待回归。",
        files=[
            (
                "产品周会纪要.txt",
                "议题：搜索筛选、日期选择。\n负责人：苏晓。\n复测移动版。",
            )
        ],
        box="archive",
    )
    # Historical traffic exercises paging, Unicode search and grouping.
    topics = [
        ("城市书店", "门店盘点", "本期销售 {n} 册。退货已在明细中单列，不必重复冲减。"),
        (
            "苏晓",
            "读者体验访谈",
            "第 {n} 位受访者表示，想在手机端直接收藏图集。已写进研究笔记。",
        ),
        (
            "许嘉宁",
            "项目费用入账",
            "凭证已审核，成本中心为编辑部。本批含 {n} 笔市内交通费。",
        ),
        (
            "顾一帆",
            "印刷样张寄送",
            "第 {n} 批样张已交前台签收。外包装完好，未发现折角。",
        ),
        (
            "编辑部周报",
            "线上阅读趋势",
            "周末阅读人数同比增长 {n}%，长文的完读率有回升。",
        ),
    ]
    for n in range(45, 0, -1):
        person, subject, content = topics[n % len(topics)]
        received = now - timedelta(hours=9 * n + 1)
        deliver(
            c,
            "history" + str(n),
            received,
            person,
            f"{subject}｜{received:%m 月 %d 日} · 第 {46 - n} 期",
            content.format(n=46 - n),
            box="archive" if n % 4 else "inbox",
            seen=True,
            priority=-1,
        )

    follow("q2", "核对首印报价与预算差额", first - minute * 5)
    follow("shoot", "确认山谷和营地拍摄档期", now + minute * 110)
    follow("qa", "复测小屏附件操作", today + timedelta(days=1, hours=15))
    follow("pickup", "签收 12 件展架", today + timedelta(hours=9), done=True)
    follow("license", "归档纸质授权书", today + timedelta(hours=10), done=True)
    follow("retail", "处理两册破损样书", now - 30 * minute)
    event("cover", "春季刊预算复核与纸张打样", first, 45, "A 座 302")
    event("qa", "小屏体验验收", first + minute * 120, 45, "线上会议室")
    event("shoot", "拍摄路线协调", first + minute * 120, 30, "创意工作室")
    event("digest", "产品周会", now - 100 * minute, 30, "编辑部")
    for delta in (-2, -1, 1, 2, 3):
        at = today + timedelta(days=delta)
        event("digest", "编辑部晨会", at + timedelta(hours=9, minutes=30), 30, "编辑部")
        event(
            "proof",
            "校样核对",
            at + timedelta(hours=14),
            60,
            "设计工作室",
            "appointment",
        )
    event(
        "shoot",
        "外景拍摄",
        today + timedelta(days=7, hours=8),
        180,
        "山谷入口",
        "travel",
    )
    save(
        c,
        "draft",
        {
            "account": "local",
            "to": PEOPLE["城市书店"][0],
            "subject": "关于两册样书的补寄安排",
            "body": "你好，已收到压痕照片。请确认补寄地址与原订单一致，我再安排仓库发出。",
            "files": [],
            "sample": True,
        },
    )
    for title, keys in [
        ("春季刊·印前核价", ["q1", "q2", "notes"]),
        ("山野之间·影像", ["shoot", "proof"]),
    ]:
        members = [
            m["id"] + "/" + f["hash"]
            for k in keys
            for m in [msgs[k]]
            for f in m["files"]
        ]
        save(c, "collection", {"title": title, "members": members, "sample": True})
    save(
        c,
        "meta",
        {
            "id": "workday",
            "first": instant(first),
            "refs": {k: m["id"] for k, m in msgs.items()},
        },
    )
    log(c, "演示邮箱已就绪 · 所有角色与邮件均为虚构")


def advance(step: int):
    # A stale tab or repeated click must not advance twice.
    with db(True) as c:
        account = get(c, "local", "account")
        check(
            account.get("demoStep") == step and 0 <= step < len(STEPS),
            "场景已更新，请同步后重试",
            409,
        )
        session = get(c, "workday", "meta")
        now = datetime.now(ZONE)
        parent = get(
            c, session["refs"][["proofout", "client", "req", "q2"][step]], "mail"
        )
        options = {}
        if step == 0:
            sender = "林知夏"
            body = "湖边木屋保留完整，授权只覆盖纸质印刷。和沈岚确认过，书脊也没问题。两项都可以提交复核了。"
        elif step == 1:
            sender = "高远"
            start = max(
                datetime.fromtimestamp(session["first"] / 1000, ZONE)
                + timedelta(minutes=30),
                now + timedelta(minutes=5),
            )
            body = f"临时改到 {start:%m 月 %d 日 %H:%M}，地点从线上改为 B 座 502。给大家添麻烦了。"
            options["files"] = [invite(start, now, 1)]
        elif step == 2:
            sender = "远行商旅"
            body = "两晚明细补发如下：大床房每晚 640 元，共 1,280 元。请查收附件。"
            options["files"] = [("住宿明细.csv", "日期,金额\n第一晚,640\n第二晚,640\n")]
        else:
            sender = "杜衡"
            body = "换成国产轻型纸，纸张降到 7,600 元，印刷和装订不变。新总价 16,800 元，低于预算 200 元。请确认后我再排产。"
            options["files"] = [
                (
                    "春季刊报价_v3.csv",
                    "项目,数量,含税金额（元）\n纸张,1000,7600\n印刷,1000,6200\n装订,1000,3000\n合计,1000,16800\n",
                )
            ]
        subject = parent["subject"].removeprefix("Re: ").removeprefix("邀请：")
        mail = deliver(
            c,
            "step" + str(step),
            now,
            sender,
            ("改期：" if step == 1 else "Re: ") + subject,
            body,
            reply=parent,
            priority=3,
            **options,
        )
        save(c, "account", dict(account, demoStep=step + 1))
        log(c, STEPS[step], mail["id"])
        return {"id": mail["id"]}
