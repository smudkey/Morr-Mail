"""Manual cross-mailbox IMAP APPEND batches with durable, per-item checkpoints."""

import hashlib
import imaplib
import threading
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException

from . import mail, oauth
from .jobs import where
from .store import check, db, get, items, save
from .sync import generation

router = APIRouter()
worker = threading.Lock()


def target(c, d):
    a = get(c, d["target"], "account")
    check(
        a["id"] != "local"
        and not a.get("disabled")
        and not a.get("reauth")
        and not a.get("paused"),
        "目标邮箱已暂停，请先恢复连接",
        409,
    )
    check(
        d["folder"] == "INBOX"
        or any(x["wire"] == d["folder"] for x in a.get("catalog", [])),
        "请重新同步并选择远端目录",
        409,
    )
    check(
        d.get("host", a["imap"]) == a["imap"]
        and d.get("address", a["address"]) == a["address"]
        and d.get("port", a.get("imapPort", 993)) == a.get("imapPort", 993),
        "目标邮箱已变更，请新建任务",
        409,
    )
    return a


@router.post("/copies")
def preview(d: dict):
    with db(True) as c:
        check(
            all(
                isinstance(d.get(k), str) and d[k]
                for k in ("source", "target", "box", "folder")
            ),
            "请填写来源与目标",
        )
        a = target(c, d)
        s = get(c, d["source"], "account")
        check(s["id"] != a["id"] and not s.get("disabled"), "请选择不同的有效邮箱")
        check(d["box"] in ("inbox", "archive", "sent"), "不支持该来源目录")
        sql, args = where(q=str(d.get("q", "")), account=s["id"], box=d["box"])
        rows = c.execute(
            "select id,json_extract(doc,'$.raw') as hash,substr(json_extract(doc,'$.subject'),1,160) as subject,json_extract(doc,'$.date') as date "
            + sql
            + " order by date,id limit 501",
            args,
        ).fetchall()
        check(0 < len(rows) <= 500, "没有匹配邮件或超过500封，请调整关键词")
        return save(
            c,
            "copyPlan",
            {
                "source": s["id"],
                "target": a["id"],
                "address": a["address"],
                "host": a["imap"],
                "port": a.get("imapPort", 993),
                "folderLabel": next(
                    (
                        x["label"]
                        for x in a.get("catalog", [])
                        if x["wire"] == d["folder"]
                    ),
                    d["folder"],
                ),
                "box": d["box"],
                "folder": d["folder"],
                "epoch": generation(c),
                "entries": [dict(x) for x in rows],
                "cursor": 0,
                "copied": 0,
                "skipped": 0,
                "waiting": False,
                "state": "preview",
            },
        )


@router.get("/copies")
def plans():
    with db() as c:
        epoch = generation(c)
        plans = [r for r in items(c, "copyPlan") if r["epoch"] == epoch]
        return [r for r in plans if r["state"] != "done"] + [
            r for r in plans if r["state"] == "done"
        ][:20]


def load(c, key):
    plan = get(c, key, "copyPlan")
    check(plan["epoch"] == generation(c), "恢复前的任务仅供查阅", 409)
    return plan


def copy_one(conn, folder, plan, retry):
    row = plan["entries"][plan["cursor"]]
    marker = hashlib.sha256((plan["source"] + ":" + row["hash"]).encode()).hexdigest()
    ok, found = conn.uid("search", None, "HEADER", "X-NAS-Mail-Copy", marker)
    check(
        ok == "OK" and found and isinstance(found[0], bytes),
        "无法核对副本，请稍后继续",
        409,
    )
    duplicate = bool(found[0].strip())
    if not duplicate:
        check(
            not plan["waiting"] or retry,
            "上次写入结果不明，目标暂未查到副本，请先人工核对",
            409,
        )
        with db(True) as c:
            current = load(c, plan["id"])
            check(current["rev"] == plan["rev"], "任务已更新", 409)
            target(c, plan)
            m = get(c, row["id"], "mail")
            check(
                m["raw"] == row["hash"]
                and m["box"] == plan["box"]
                and m["account"] == plan["source"]
                and not get(c, plan["source"], "account").get("disabled"),
                "来源邮件已变更，请新建计划",
                409,
            )
            raw = mail.read(c, row["hash"])
            plan = save(c, "copyPlan", dict(plan, waiting=True, state="running"))
        date = datetime.fromtimestamp(row["date"] / 1000, UTC)
        ok, _ = conn.append(
            folder,
            "(\\Seen)" if m.get("seen") else None,
            date,
            b"X-NAS-Mail-Copy: " + marker.encode() + b"\r\n" + raw,
        )
        check(ok == "OK", "目标未确认写入，请检查空间和目录权限", 409)
    with db(True) as c:
        plan["cursor"] += 1
        plan["skipped" if duplicate else "copied"] += 1
        plan["state"] = "done" if plan["cursor"] == len(plan["entries"]) else "paused"
        return save(c, "copyPlan", dict(plan, waiting=False))


@router.post("/copies/{key}/step")
def step(key: str, d: dict):
    check(d.get("confirmed") is True, "请确认远端写入")
    check(worker.acquire(blocking=False), "已有迁移任务正在处理", 409)
    try:
        with db() as c:
            plan = load(c, key)
            check(
                plan["rev"] == d.get("rev") and plan["state"] != "done",
                "请刷新任务进度",
                409,
            )
            a = target(c, plan)
        folder = '"' + plan["folder"].replace("\\", "\\\\").replace('"', '\\"') + '"'
        with mail.imap(a, oauth.credential(a)) as conn:
            ok, _ = conn.select(folder, readonly=True)
            check(ok == "OK", "目标目录不可用", 409)
            for i in range(10):
                plan = copy_one(
                    conn, folder, plan, i == 0 and d.get("verifiedMissing") is True
                )
                if plan["state"] == "done":
                    break
        return plan
    except (imaplib.IMAP4.error, OSError, EOFError):
        raise HTTPException(503, "连接或授权中断，已保留进度，请核对后继续") from None
    finally:
        worker.release()


@router.delete("/copies/{key}")
def forget(key: str):
    check(worker.acquire(blocking=False), "请等本批次执行结束", 409)
    try:
        with db(True) as c:
            p = load(c, key)
            save(c, "copyPlan", p, True)
            return {"ok": True}
    finally:
        worker.release()
