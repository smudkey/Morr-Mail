import os
from datetime import datetime, timedelta
from email.message import EmailMessage
from zoneinfo import ZoneInfo

from .mail import ingest, instant
from .store import ROOT, find, get, log, now, save


def seed(c):
    if find(c, "local"):
        return
    save(
        c,
        "account",
        {
            "id": "local",
            "address": "me@nas.example",
            "canSend": True,
            "status": "本地邮箱 · 不对外发送",
        },
    )
    if find(c, "initialized"):
        return
    save(c, "meta", {"id": "initialized"})
    if os.getenv("NAS_SAMPLES", "1") == "0":
        return
    t = datetime.now(ZoneInfo("Asia/Shanghai")).replace(second=0, microsecond=0)
    start = t + timedelta(minutes=32)
    rows = [
        (
            "林知夏",
            26,
            "zhixia",
            "确认「山野之间」拍摄安排",
            "Alex，你好！\n\n选址方案更新了，附件里是高山湖泊、晨雾山谷和日落营地的参考图。拍摄调整到 12 月 21–23 日，请确认档期和三个取景地，方便我们安排后续行程。\n\n林知夏",
            "拍摄调整至 12 月 21–23 日，林知夏在等你确认档期和 3 个取景地。",
            "三个取景地和新的拍摄档期都可以，请按这版方案安排行程，并把集合信息发给我。",
        ),
        (
            "周明远",
            15,
            "mingyuan",
            "核对 Q4 设计评审分工",
            "你好，今天评审重点是窄屏导航和底部工具栏。请明天下午前反馈分工，周五交付设计稿。",
            "明天下午前反馈分工。",
            "我会核对设计分工，并在明天下午前给你反馈。",
        ),
        (
            "许嘉宁",
            19,
            "jianing",
            "补齐本月差旅报销材料",
            "本次交通费 865 元，住宿费 1280 元，请周五前补齐差旅发票。",
            "周五前补齐差旅票据。",
            "好的，我会核对交通费和住宿费并补齐票据。",
        ),
    ]
    for i, (name, photo, address, subject, body, summary, reply) in enumerate(rows):
        msg = EmailMessage()
        msg["From"] = name + " <" + address + "@studio.example>"
        msg["To"] = "me@nas.example"
        msg["Subject"] = subject
        msg.set_content(body)
        if i == 0:
            for n, label in [(0, "高山湖泊"), (3, "晨雾山谷"), (9, "日落营地")]:
                msg.add_attachment(
                    (ROOT / f"public/{n}.jpg").read_bytes(),
                    maintype="image",
                    subtype="jpeg",
                    filename=label + ".jpg",
                )
        if i == 2:
            msg.add_attachment(
                "项目,金额\n交通,865\n住宿,1280".encode(),
                maintype="text",
                subtype="csv",
                filename="差旅报销.csv",
            )
        m = get(c, ingest(c, msg.as_bytes(), "local"))
        save(
            c,
            "mail",
            dict(
                m,
                sample=True,
                photo=photo,
                summary=summary,
                reply=reply,
                date=now() - i * 1800000,
                priority=3 - i,
            ),
        )
        if i == 1:
            save(
                c,
                "task",
                {
                    "sample": True,
                    "title": "核对评审分工",
                    "source": m["id"],
                    "due": instant(t + timedelta(days=1)),
                    "done": False,
                },
            )
            for hour, title, place in [
                (-2, "团队晨会", "工作室"),
                (0, "Q4 产品设计评审会", "腾讯会议"),
                (4, "客户项目沟通", "A 座 3 楼会议室"),
                (6, "确认拍摄安排", "拍摄确认回复"),
            ]:
                dt = start + timedelta(hours=hour)
                save(
                    c,
                    "event",
                    {
                        "title": title,
                        "start": instant(dt),
                        "end": instant(
                            dt + timedelta(minutes=60 if hour in (0, 4) else 30)
                        ),
                        "offset": 15,
                        "place": place,
                        "details": body if hour == 0 else "",
                        "source": m["id"] if hour == 0 else "",
                        "sample": True,
                    },
                )
    log(c, "已建立本地邮箱，示例信件不会对外发送")
