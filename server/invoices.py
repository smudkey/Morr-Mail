"""Local invoice candidates. Monetary arithmetic remains decimal, never floating point."""

import json
import re
from decimal import Decimal

from fastapi import APIRouter

from .agent import messages
from .store import check, db, get, items

router = APIRouter()
HINT = re.compile(r"发票|收据|报销|行程单|退款|invoice|receipt|refund", re.IGNORECASE)
NUMBER = re.compile(
    r"(?:发票(?:号码|号|编号)|票据编号|invoice(?:\s*(?:no\.?|number|id|#))?)\s*[:：#]?\s*([A-Z0-9][A-Z0-9._/-]{2,48})",
    re.IGNORECASE,
)
ORDER = re.compile(
    r"(?:订单(?:号码|号|编号)|order\s*(?:no\.?|id|number|#))\s*[:：#]?\s*([A-Z0-9][A-Z0-9._/-]{2,48})",
    re.IGNORECASE,
)
TOTAL = re.compile(
    r"价税合计|实付|应付总额|总计|合计|grand total|total paid|amount paid|amount due",
    re.IGNORECASE,
)
REFUND = re.compile(r"已退|退款|退回|冲红|红字|refund|credit note", re.IGNORECASE)
CURRENCIES = {
    "¥": "CNY",
    "￥": "CNY",
    "人民币": "CNY",
    "元": "CNY",
    "RMB": "CNY",
    "美元": "USD",
    "美金": "USD",
    "US$": "USD",
    "欧元": "EUR",
    "€": "EUR",
    "英镑": "GBP",
    "£": "GBP",
    "港币": "HKD",
    "港元": "HKD",
    "日元": "JPY",
}
CODES = ("CNY", "USD", "EUR", "GBP", "HKD", "JPY", "AUD", "CAD", "SGD", "CHF")
UNIT = (
    "(?:"
    + "|".join(map(re.escape, sorted([*CODES, *CURRENCIES], key=len, reverse=True)))
    + ")"
)
NUM = r"-?(?:\d{1,3}(?:,\d{3})+|\d{1,12})(?:\.\d{1,2})?"
MONEY = re.compile(
    rf"(?P<prefix>{UNIT})\s*(?P<value>{NUM})(?![\d.])|(?<![\d.])(?P<number>{NUM})\s*(?P<suffix>{UNIT})",
    re.IGNORECASE,
)


def extract(m, c=None):
    text = m["subject"] + "\n" + m["body"][:100000]
    if c and not MONEY.search(text):
        for f in m.get("files", []):
            if (
                f["name"]
                .lower()
                .endswith((".pdf", ".jpg", ".png", ".jpeg", ".webp", ".docx"))
            ):
                content = c.execute(
                    "select content from file_text where hash=?", (f["hash"],)
                ).fetchone()
                if content:
                    text += "\n" + content[0][:30000]
    if not HINT.search(text + " " + " ".join(f["name"] for f in m["files"])):
        return []

    def reference(pattern):
        for line in text.splitlines():
            if line.lstrip().startswith(">"):
                continue
            for match in pattern.finditer(line):
                if any(c.isdigit() for c in match[1]):
                    return match
        return None

    inv = reference(NUMBER)
    order = reference(ORDER)
    matches = []
    for line in text.splitlines():
        # Quoted originals in replies must not add another invoice.
        if line.lstrip().startswith(">"):
            continue
        for match in MONEY.finditer(line):
            unit = (match["prefix"] or match["suffix"]).upper()
            amount = Decimal((match["value"] or match["number"]).replace(",", ""))
            refund = bool(
                REFUND.search(line) or REFUND.search(m["subject"]) or amount < 0
            )
            if refund:
                amount = -abs(amount)
            matches.append(
                {
                    "currency": CURRENCIES.get(unit, unit),
                    "amount": format(amount, ".2f"),
                    "evidence": line[
                        max(0, match.start() - 45) : match.end() + 45
                    ].strip(),
                    "total": bool(TOTAL.search(line)),
                    "refund": refund,
                }
            )
            if len(matches) >= 100:
                break
        if len(matches) >= 100:
            break
    totals = [x for x in matches if x["total"]]
    if totals:
        matches = totals
    if not matches:
        matches = [
            {
                "currency": "",
                "amount": "",
                "evidence": m["subject"],
                "refund": bool(REFUND.search(text)),
            }
        ]
    for i, x in enumerate(matches):
        x.update(
            id=m["id"] + ":" + str(i),
            mid=m["id"],
            index=i,
            invoice=inv[1] if inv else "",
            order=order[1] if order else "",
            sender=m["sender"],
            date=m["date"],
            subject=m["subject"],
            account=m["account"],
            choice="auto",
            rev=0,
            uncertain=len(matches) > 1 and bool(inv or totals),
        )
    return matches


def report(c, filters):
    edits = {r["id"]: r for r in c.execute("select * from invoice_edits")}
    rows = []
    seen = {}
    totals = {}
    disabled = {a["id"] for a in items(c, "account") if a.get("disabled")}
    for m in messages(c, filters):
        if m.get("sample") or m["account"] in disabled:
            continue
        for row in extract(m, c):
            old = edits.get(row["id"])
            if old:
                row.update(json.loads(old["doc"]))
                row["rev"] = old["rev"]
            amount = Decimal(row["amount"]) if row["amount"] else None
            reason = ""
            if amount is None:
                reason = "金额或币种待核对"
            else:
                row["refund"] = amount < 0
                ref = (row["invoice"] or row["order"]).casefold()
                key = (m["account"], ref, row["currency"], row["refund"])
                if row["uncertain"]:
                    reason = "多笔金额待核对"
                elif ref and key in seen and seen[key] != row["mid"]:
                    reason = "疑似重复"
                if row["choice"] == "include":
                    reason = ""
            if row["choice"] == "exclude":
                reason = "手动排除"
            if not reason:
                if ref:
                    seen[key] = row["mid"]
                totals[row["currency"]] = (
                    totals.get(row["currency"], Decimal(0)) + amount
                )
            row.update(reason=reason, included=not reason)
            rows.append(row)
    return {"rows": rows, "totals": {k: format(v, ".2f") for k, v in totals.items()}}


@router.post("/invoices")
def invoices(d: dict):
    with db() as c:
        c.execute("begin")
        return report(c, d)


@router.put("/invoices/{mid}/{index}")
def correct(mid: str, index: int, d: dict):
    with db(True) as c:
        rows = extract(get(c, mid, "mail"), c)
        check(0 <= index < len(rows), "该记录已失效", 409)
        key = rows[index]["id"]
        old = c.execute("select rev from invoice_edits where id=?", (key,)).fetchone()
        rev = old[0] if old else 0
        check(d.get("rev") == rev, "明细已在其他设备修改，请重新查询", 412)
        doc = {
            k: str(d.get(k, "")).strip()
            for k in ("invoice", "order", "currency", "amount", "choice")
        }
        check(doc["choice"] in ("include", "exclude", "auto"), "请选择入账方式")
        check(len(doc["invoice"]) <= 80 and len(doc["order"]) <= 80, "编号过长")
        if doc["amount"]:
            check(
                re.fullmatch(r"-?\d{1,12}(?:\.\d{1,2})?", doc["amount"])
                and doc["currency"] in CODES,
                "请填写币种和最多两位小数的金额",
            )
            doc["amount"] = format(Decimal(doc["amount"]), ".2f")
        else:
            check(doc["choice"] != "include", "入账需要填写金额")
        c.execute(
            "insert or replace into invoice_edits values(?,?,?)",
            (key, rev + 1, json.dumps({} if d.get("reset") else doc)),
        )
        return {"rev": rev + 1}
