"""Reimbursement checkpoints: review, collect original references and prepare a draft."""

import hashlib
import json
import re

from fastapi import APIRouter

from . import invoices
from .store import check, db, find, get, items, log, save
from .sync import generation

router = APIRouter()


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


def inspect(c, scope, expected, title):
    check(
        isinstance(scope, dict)
        and isinstance(scope.get("account"), str)
        and scope["account"],
        "请选择一个邮箱",
    )
    check(
        type(expected) is int and 1 <= expected <= 100, "请填写预计凭证数（1 至 100）"
    )
    check(
        isinstance(title, str)
        and 0 < len(title.strip()) <= 100
        and not re.search("[\\r\\n]", title),
        "请核对报销名称",
    )
    a = get(c, scope["account"], "account")
    check(not a.get("disabled"), "来源邮箱已停用", 409)
    report = invoices.report(c, scope)
    rows = report["rows"]
    check(len(rows) <= 200, "匹配超过200笔，请缩小时间范围")
    included = [r for r in rows if r["included"]]
    uncertain = [r for r in rows if not r["included"] and r["choice"] != "exclude"]
    mids = list(dict.fromkeys(r["mid"] for r in included))
    unresolved = {r["mid"] for r in uncertain}
    docs = [get(c, i, "mail") for i in mids if i not in unresolved]
    files = []
    for m in docs:
        for f in m["files"]:
            if (
                f["name"]
                .lower()
                .endswith((".pdf", ".ofd", ".jpg", ".jpeg", ".png", ".xml"))
            ):
                files.append(
                    dict(
                        f,
                        originId=m["id"],
                        originSubject=m["subject"],
                        originAccount=a["id"],
                    )
                )
    check(len(files) <= 500, "附件太多，请缩小范围")
    missing = max(0, expected - len(docs))
    refs = {
        m["id"] + "/mail": {
            k: m.get(k) for k in ("account", "subject", "sender", "date", "rev", "raw")
        }
        for m in docs
    }
    for f in files:
        refs[f["originId"] + "/" + f["hash"]] = refs[f["originId"] + "/mail"]
    # Signals used by the draft; reading/star changes alone do not invalidate an amount.
    signature = fingerprint(
        [
            generation(c),
            a.get("policyRev", 0),
            a["address"],
            scope,
            expected,
            title,
            rows,
            files,
        ]
    )
    totals = "；".join(f"{k} {v}" for k, v in report["totals"].items())
    text = (
        "您好，\n\n请核对以下报销材料。\n"
        + "\n".join(
            f"{n}. {r['invoice'] or r['order'] or '票据'}　{r['currency']} {r['amount']}"
            for n, r in enumerate(included, 1)
        )
        + "\n\n合计："
        + totals
    )
    return {
        "proof": signature,
        "scope": scope,
        "title": title,
        "expected": expected,
        "count": len(docs),
        "unresolved": len(uncertain),
        "missing": missing,
        "totals": report["totals"],
        "refs": refs,
        "files": files,
        "body": text,
        "rows": rows,
        "ready": not missing and not uncertain,
    }


def checked(c, data):
    check(isinstance(data.get("scope", {}), dict), "请核对范围")
    if data.get("id"):
        check(isinstance(data["id"], str), "请选择报销任务")
        task = get(c, data["id"], "expense")
        return task, inspect(c, task["scope"], task["expected"], task["title"])
    scope = {k: data.get("scope", {}).get(k) for k in ("account", "after", "before")}
    return None, inspect(c, scope, data.get("expected"), data.get("title"))


@router.get("/expenses")
def work(cutoff: int = 0):
    with db() as c:
        return items(c, "expense")[max(0, cutoff) : max(0, cutoff) + 100]


@router.post("/expenses/preview")
def preview(d: dict):
    with db() as c:
        c.execute("begin")
        task, plan = checked(c, d)
        return {"task": task, "plan": plan}


@router.post("/expenses/collect")
def collect(d: dict):
    check(d.get("confirmed") is True, "请确认整理范围")
    with db(True) as c:
        task, p = checked(c, d)
        check(d.get("proof") == p["proof"], "材料或授权已变化，请重新预览", 409)
        if not task:
            nonce = d.get("nonce")
            check(
                isinstance(nonce, str) and re.fullmatch("[a-f0-9-]{12,60}", nonce),
                "无效操作编号",
            )
            task = find(c, "ex" + nonce, "expense")
            if task:
                check(task["proof"] == p["proof"], "该任务已存在，请从进度继续", 409)
                return task
        if task:
            check(not task.get("closed"), "任务已结束", 409)
            group = get(c, task["collection"], "collection")
            check(
                group["rev"] == task["collectionRev"],
                "资料集已手动修改，请保留它并另建任务",
                409,
            )
            if task["proof"] == p["proof"]:
                return task
            check(task["rev"] == d.get("rev"), "其他设备已更新任务，请刷新", 409)
            if task.get("draft"):
                existing = find(c, task["draft"], "draft")
                check(
                    existing and not existing.get("locked"),
                    "草稿已发送、已移除或已在发件箱，请核对后另建任务",
                    409,
                )
        else:
            task = {"id": "ex" + nonce}
            group = {"title": "报销 · " + p["title"]}
        if group.get("refs") != p["refs"]:
            group = save(
                c, "collection", dict(group, members=list(p["refs"]), refs=p["refs"])
            )
        fields = {
            k: p[k]
            for k in (
                "title",
                "scope",
                "count",
                "unresolved",
                "expected",
                "missing",
                "totals",
                "proof",
                "ready",
            )
        }
        task = save(
            c,
            "expense",
            dict(
                task,
                **fields,
                collection=group["id"],
                collectionRev=group["rev"],
                draft="",
            ),
        )
        log(c, "已整理报销资料 · " + p["title"])
        return task


@router.post("/expenses/draft")
def draft(d: dict):
    check(d.get("confirmed") is True and d.get("id"), "请确认拟稿")
    with db(True) as c:
        task, p = checked(c, d)
        check(not task.get("closed") and p["ready"], "请先补齐凭证或核对明细", 409)
        check(
            task["proof"] == d.get("proof") == p["proof"]
            and get(c, task["collection"], "collection")["rev"]
            == task["collectionRev"],
            "资料已变化，请重新核对",
            409,
        )
        if task.get("draft"):
            existing = find(c, task["draft"], "draft")
            check(existing, "草稿已发送或已移除，请核对后另建任务", 409)
            return existing
        check(task["rev"] == d.get("rev"), "任务已更新", 409)
        selected = d.get("selected", [])
        check(
            isinstance(selected, list)
            and all(type(i) is int and 0 <= i < len(p["files"]) for i in selected),
            "请重新选择附件",
        )
        files = [p["files"][i] for i in dict.fromkeys(selected)]
        check(sum(f["size"] for f in files) <= 25 * 1024**2, "附件总计超过25MB")
        a = get(c, p["scope"]["account"], "account")
        doc = save(
            c,
            "draft",
            {
                "account": a["id"],
                "to": "",
                "cc": "",
                "bcc": "",
                "subject": "报销申请：" + p["title"],
                "body": p["body"],
                "files": files,
                "expense": task["id"],
                "signature": a.get("signature", ""),
            },
        )
        save(c, "expense", dict(task, draft=doc["id"]))
        log(c, "已保存报销草稿 · " + p["title"])
        return doc


def valid(c, d):
    task = get(c, d["expense"], "expense")
    p = inspect(c, task["scope"], task["expected"], task["title"])
    return (
        task.get("draft") == d["id"]
        and task["scope"]["account"] == d["account"]
        and task["proof"] == p["proof"]
        and get(c, task["collection"], "collection")["rev"] == task["collectionRev"]
    )
