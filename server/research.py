"""Mailbox-scoped project timelines. Reports retain the query and a reviewed note, not copies of evidence."""

import hashlib
import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter

from .agent import messages
from .library import DOCUMENTS
from .store import check, db, get, items, save
from .sync import generation

router = APIRouter()
ZONE = ZoneInfo("Asia/Shanghai")


def scope(data):
    check(isinstance(data, dict), "请核对检索范围")
    account = data.get("account")
    projects = data.get("projects")
    metric = data.get("metric", "")
    year = data.get("year")
    check(isinstance(account, str) and account, "请选择一个邮箱")
    check(type(year) is int and 1970 <= year <= 2100, "请填写有效年份")
    check(
        isinstance(projects, list)
        and 1 <= len(projects) <= 4
        and all(isinstance(s, str) and 1 <= len(s.strip()) <= 50 for s in projects),
        "请填写 1 至 4 个项目词，每项最多 50 字",
    )
    check(isinstance(metric, str) and len(metric) <= 60, "指标词最多 60 字")
    check(len({x.strip().casefold() for x in projects}) == len(projects), "项目词重复")
    return {
        "account": account,
        "year": year,
        "metric": metric.strip(),
        "projects": [p.strip() for p in projects],
        "documents": data.get("documents") is True,
    }


def excerpt(text, word):
    pos = text.lower().find(word.lower())
    if pos < 0:
        return ""
    left = max(pos - 65, text.rfind("\n", 0, pos) + 1)
    right = text.find("\n", pos)
    return text[
        left : min(pos + len(word) + 100, right if right >= 0 else len(text))
    ].strip()


def report(c, q):
    a = get(c, q["account"], "account")
    check(not a.get("disabled"), "邮箱已停用，不能重新检索", 403)
    year = q["year"]

    def start(y):
        return int(datetime(y, 1, 1, tzinfo=ZONE).timestamp() * 1000)

    query = {"account": a["id"], "after": start(year), "before": start(year + 1)}
    rows = []
    digest = hashlib.sha256(
        json.dumps([generation(c), q, a.get("policyRev", 0)], sort_keys=True).encode()
    )
    for m in messages(c, query):
        if m.get("sample"):
            continue
        docs = []
        for f in m["files"]:
            content = ""
            if q["documents"] and Path(f["name"]).suffix.lower() in DOCUMENTS:
                stored = c.execute(
                    "select content from file_text where hash=?", (f["hash"],)
                ).fetchone()
                if stored:
                    content = stored[0]
            docs.append((f, f["name"] + "\n" + content))
        text = m["subject"] + "\n" + m["body"]
        sources = [(None, text), *docs]
        links = []
        for project in q["projects"]:
            for f, source in sources:
                quote = excerpt(source, project)
                if quote:
                    links.append(
                        {
                            "project": project,
                            "quote": quote,
                            "hash": f["hash"] if f else "",
                        }
                    )
                    break
        if not links:
            continue
        check(len(rows) < 200, "超过 200 封匹配邮件，请缩小项目范围")
        dt = datetime.fromtimestamp(m["date"] / 1000, ZONE)
        row = {
            k: m[k]
            for k in ("account", "id", "subject", "sender", "address", "date", "files")
        }
        row.update(links=links, quarter=(dt.month - 1) // 3 + 1, metrics=[])
        for f, source in sources:
            digest.update(hashlib.sha256(source.encode()).digest())
            if not q["metric"]:
                continue
            for line in source.splitlines():
                if line.lstrip().startswith(">"):
                    continue
                quote = excerpt(line, q["metric"])
                if quote:
                    row["metrics"].append(
                        {"quote": quote, "hash": f["hash"] if f else ""}
                    )
                    check(
                        len(row["metrics"]) <= 40, "单封邮件指标命中过多，请细化指标词"
                    )
        digest.update(json.dumps(row, sort_keys=True).encode())
        rows.append(row)
    return {"scope": q, "rows": rows, "proof": digest.hexdigest()}


def saved(c, key):
    check(isinstance(key, str) and key, "请选择已存研究")
    return get(c, key, "research")


@router.get("/research")
def history():
    with db() as c:
        enabled = {a["id"] for a in items(c, "account") if not a.get("disabled")}
        return [
            {
                "id": x["id"],
                "rev": x["rev"],
                "updated": x["updated"],
                "scope": x["scope"] if x["scope"]["account"] in enabled else None,
            }
            for x in items(c, "research")
        ]


@router.post("/research/preview")
def preview(d: dict):
    with db() as c:
        c.execute("begin")
        old = saved(c, d["id"]) if d.get("id") else None
        result = report(c, old["scope"] if old else scope(d))
        if old:
            result.update(
                id=old["id"],
                rev=old["rev"],
                note=old["note"],
                stale=old["proof"] != result["proof"],
            )
        return result


@router.post("/research/save")
def review(d: dict):
    with db(True) as c:
        old = saved(c, d["id"]) if d.get("id") else {}
        check(d.get("rev", 0) == old.get("rev", 0), "其他设备已更新，请重新打开", 409)
        note = d.get("note", "")
        check(isinstance(note, str) and len(note) <= 2000, "结论最多 2000 字")
        q = old["scope"] if old else scope(d)
        current = report(c, q)
        check(
            current["rows"] and current["proof"] == d.get("proof"),
            "依据已变化，请重新检索并核对",
            409,
        )
        if old and old["proof"] != current["proof"]:
            check(d.get("reviewed") is True, "请重新核对过期结论", 409)
        return save(
            c, "research", dict(old, scope=q, note=note.strip(), proof=current["proof"])
        )


@router.post("/research/remove")
def remove(d: dict):
    with db(True) as c:
        old = saved(c, d.get("id"))
        check(old["rev"] == d.get("rev"), "其他设备已更新，请重新打开", 409)
        save(c, "research", old, True)
        return {"ok": True}
