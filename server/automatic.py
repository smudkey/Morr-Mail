"""Automatic incoming-mail actions. Each source and action is consumed once."""

import re

from fastapi import HTTPException

from .invoices import HINT
from .store import check, db, find, get, items, log, now, save


def eligible(m):
    return bool(
        HINT.search(
            m["subject"]
            + " "
            + m["body"][:8000]
            + " "
            + " ".join(f["name"] for f in m["files"])
        )
    )


def authorize(c, rule, body):
    if rule["effect"] != "translation" or not rule.get("enabled"):
        return
    check(
        rule.get("account")
        and rule.get("exactSender")
        and re.fullmatch(r"[^@\s]+@[^@\s]+", rule["sender"]),
        "请选择单个邮箱并填写完整发件地址",
    )
    a = get(c, rule["account"], "account")
    cfg = find(c, "localModel", "model")
    check(
        cfg
        and not cfg.get("removed")
        and cfg.get("limit")
        and not a.get("disabled")
        and a.get("routes", {}).get("translate") == "localModel",
        "请先授权此邮箱使用本地模型翻译",
        403,
    )
    check(
        body.get("confirmedTranslation") is True
        and body.get("policyRev") == a.get("policyRev", 0)
        and body.get("modelRev") == cfg["rev"],
        "请重新核对自动翻译的范围和本地模型",
        409,
    )
    rule.update(modelRev=cfg["rev"], policyRev=a.get("policyRev", 0))


def collect(c, m):
    account = get(c, m["account"], "account")
    keys = list(
        dict.fromkeys(
            [
                m["id"] + "/mail",
                *[
                    m["id"] + "/" + f["hash"]
                    for f in m["files"]
                    if f["name"]
                    .lower()
                    .endswith((".pdf", ".ofd", ".png", ".jpg", ".jpeg", ".xml"))
                ],
            ]
        )
    )
    keys = keys[:2000]
    group = next(
        (
            x
            for x in items(c, "collection")
            if x.get("invoiceOwner") == m["account"]
            and len(x["members"]) + len(keys) <= 2000
        ),
        None,
    )
    group = group or {
        "invoiceOwner": m["account"],
        "title": "发票 · " + account["address"],
        "members": [],
        "refs": {},
    }
    for key in keys:
        group["refs"][key] = {
            k: m.get(k) for k in ("account", "subject", "date", "rev", "sender", "raw")
        }
    group["members"].extend(keys)
    result = save(c, "collection", group)
    return {"collection": result["id"], "members": keys, "status": "已收入发票资料集"}


def apply(c, rule, m):
    effect = rule["effect"]
    if effect == "invoice" and not eligible(m):
        return
    if not c.execute(
        "insert or ignore into receipts_seen values(?,?)", ("effect:" + effect, m["id"])
    ).rowcount:
        return
    info = (
        collect(c, m)
        if effect == "invoice"
        else {
            "status": "等待翻译",
            "modelRev": rule["modelRev"],
            "policyRev": rule["policyRev"],
            "ruleRev": rule["rev"],
        }
    )
    save(
        c,
        "ruleRun",
        dict(
            info,
            source=m["id"],
            subject=m["subject"],
            ruleId=rule["id"],
            rule=rule["title"],
            field=effect,
        ),
    )
    log(c, info["status"] + " · " + m["subject"], m["id"])


def undo(c, result):
    if result["field"] == "invoice":
        group = get(c, result["collection"], "collection")
        keys = set(result["members"])
        check(keys.issubset(group["members"]), "资料集里的引用已变化，请手动核对", 409)
        group["members"] = [k for k in group["members"] if k not in keys]
        group["refs"] = {k: v for k, v in group["refs"].items() if k not in keys}
        save(c, "collection", group)
    result.pop("translation", None)
    return save(c, "ruleRun", dict(result, undone=True, status="已撤销"))


def valid(c, job):
    rule = find(c, job["ruleId"], "rule")
    return (
        rule
        and rule["rev"] == job["ruleRev"]
        and rule.get("enabled")
        and (not rule.get("expires") or rule["expires"] > now())
        and not get(c, job["id"], "ruleRun").get("undone")
    )


def translate_one():
    from .models import execute
    from .store import decode

    with db(True) as c:
        row = c.execute(
            """select * from records where kind='ruleRun' and not deleted and json_extract(doc,'$.status')='等待翻译' order by updated limit 1"""
        ).fetchone()
        if not row:
            return
        job = decode(row)
        m = find(c, job["source"], "mail")
        if not valid(c, job) or not m or m["box"] not in ("inbox", "archive"):
            save(c, "ruleRun", dict(job, status="原信或规则变更，已跳过"))
            return
        job = save(c, "ruleRun", dict(job, status="翻译中"))
    try:
        result = execute(
            {
                "id": m["id"],
                "rev": m["rev"],
                "action": "translate",
                "slot": "localModel",
                "modelRev": job["modelRev"],
                "policyRev": job["policyRev"],
            },
            job,
        )
        outcome = {"status": "翻译完成", "translation": result["text"]}
    except HTTPException as e:
        outcome = {"status": "已暂停 · " + str(e.detail)}
    except Exception:  # noqa: BLE001 - never auto-repeat a submitted request
        outcome = {"status": "翻译中断，请手动核对"}
    with db(True) as c:
        current = get(c, job["id"], "ruleRun")
        if current.get("undone"):
            return
        if not valid(c, job):
            outcome = {"status": "规则变化，已丢弃结果"}
        save(c, "ruleRun", dict(current, **outcome))
        log(c, outcome["status"] + " · " + m["subject"], m["id"])


def worker(stop):
    with db(True) as c:
        for x in items(c, "ruleRun"):
            if x.get("status") == "翻译中":
                save(c, "ruleRun", dict(x, status="翻译中断，请手动核对"))
    while not stop.wait(3):
        translate_one()
