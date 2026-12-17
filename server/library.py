"""Read-only attachment catalogue plus local text extraction and archive tools."""

import difflib
import hashlib
import io
import json
import mailbox
import re
import threading
import zipfile
from email import policy
from email.parser import BytesHeaderParser
from pathlib import Path
from xml.etree import ElementTree as ET

from fastapi import APIRouter, UploadFile
from fastapi.responses import Response

from . import assets, office
from .mail import ingest, read
from .store import check, db, find, get, save

router = APIRouter()
pdf_lock = threading.Lock()
DOCUMENTS = {
    ".txt",
    ".md",
    ".csv",
    ".pdf",
    ".docx",
    ".pptx",
    ".xlsx",
    ".log",
    ".xml",
    ".json",
    ".ics",
}
IMAGE_TYPES = {
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".bmp",
    ".webp",
    ".tiff",
    ".tif",
    ".heic",
    ".avif",
}


def text_pdf(raw, page=None, split=False):
    import os

    if os.getenv("MORR_PLATFORM") == "android":
        from .mobile import pdf_android

        return pdf_android(raw, page, split)
    import pypdfium2 as pdf

    with pdf_lock:
        doc = pdf.PdfDocument(raw)
        try:
            if page is not None:
                check(0 <= page < len(doc), "页码超出范围")
                p = doc[page]
                pic = p.render(scale=min(2, 1800 / max(p.get_size()))).to_pil()
                out = io.BytesIO()
                pic.save(out, format="PNG")
                return out.getvalue()
            result = []
            for n in range(min(len(doc), 60)):
                p = doc[n]
                result.append(p.get_textpage().get_text_range()[:12000])
                p.close()
            if split:
                return result, len(doc)
            return "\n".join(result)[:150000], len(doc)
        finally:
            doc.close()


def extracted(raw, name):
    ext = Path(name.lower()).suffix
    if ext == ".pdf":
        return text_pdf(raw)
    if ext in (".md", ".csv", ".txt", ".log", ".ics", ".json", ".xml"):
        return raw[:150000].decode("utf-8-sig", "replace"), 1
    if ext in office.FORMATS:
        result = office.inspect(raw, ext)
        return result["text"], result["pages"]
    check(False, "此格式暂不支持文本预览")


def source(c, mid, h):
    m = get(c, mid, "mail")
    assets.available(c, m)
    f = next((x for x in m["files"] if x["hash"] == h), None)
    check(f, "此文件不属于所选原信", 404)
    return f


@router.get("/library/{mid}/{h}/page/{page}")
def pdf_page(mid: str, h: str, page: int):
    with db() as c:
        check(source(c, mid, h)["name"].lower().endswith(".pdf"), "仅适用于 PDF")
        raw = read(c, h)
    try:
        return Response(text_pdf(raw, page), media_type="image/png")
    except Exception:  # noqa: BLE001 - convert PDFium and image backend failures to a download fallback
        check(False, "无法渲染此页，请下载原文件", 422)


@router.post("/library/text")
def inspect(d: dict):
    with db() as c:
        f = source(c, d["mid"], d["hash"])
        check(
            Path(f["name"].lower()).suffix not in IMAGE_TYPES,
            "图片仅支持预览和下载",
            415,
        )
        cached = c.execute(
            "select * from file_text where hash=?", (f["hash"],)
        ).fetchone()
        ext = Path(f["name"].lower()).suffix
        if cached and ext not in office.FORMATS:
            return {"text": cached["content"], "pages": int(cached["engine"])}
        raw = read(c, f["hash"])
    try:
        if ext in office.FORMATS:
            result = office.inspect(raw, ext)
            content, pages = result["text"], result["pages"]
        else:
            content, pages = extracted(raw, f["name"])
            result = {"text": content, "pages": pages}
    except (
        ValueError,
        RuntimeError,
        zipfile.BadZipFile,
        ET.ParseError,
    ):
        check(False, "文件无法解析或处理超时", 422)
    with db(True) as c:
        source(c, d["mid"], f["hash"])
        c.execute(
            "insert or replace into file_text values(?,?,?)",
            (f["hash"], content, pages),
        )
    return result


def file_stem(name):
    p = Path(name.lower())
    return re.sub(
        r"(?:[ _.-]?(?:v\d+(?:\.\d+)?|第\d+版|修订版|最终版|最新版|更新版|[\(（]\d+[\)）]))+$",
        "",
        p.stem,
    ), p.suffix


@router.post("/library/versions")
def versions(ref: dict):
    with db() as c:
        src = get(c, ref["mid"], "mail")
        name = source(c, src["id"], ref["hash"])["name"]
        stem = file_stem(name)
        rows = c.execute(
            """
          select r.*, t.seq, t.group_id=s.group_id same_thread
          from conversation s join conversation t on s.account=t.account
          join records r on r.id=t.mid
          where s.mid=? and not r.deleted and json_array_length(r.doc,'$.files')>0
          and (s.group_id=t.group_id or (?<>'' and lower(json_extract(r.doc,'$.address'))=lower(?)))
          and json_extract(r.doc,'$.box') in ('inbox','archive','sent')
          order by t.seq desc limit 501""",
            (src["id"], src["address"], src["address"]),
        ).fetchall()
        found = []
        recipients = {x.casefold() for x in src.get("toList", [])}
        for r in rows[:500]:
            m = json.loads(r["doc"])
            if (
                not r["same_thread"]
                and (m["box"] == "sent" or src["box"] == "sent")
                and recipients.isdisjoint(x.casefold() for x in m.get("toList", []))
            ):
                continue
            for f in m["files"]:
                if (r["id"] == src["id"] and f["hash"] == ref["hash"]) or file_stem(
                    f["name"]
                ) != stem:
                    continue
                origin = {
                    k: m[k] for k in ("account", "subject", "sender", "date", "box")
                }
                found.append(
                    dict(
                        origin,
                        id=r["id"],
                        file=f,
                        reason="同一会话" if r["same_thread"] else "同一发件地址",
                        identical=f["hash"] == ref["hash"],
                    )
                )
        return {"items": found[:60], "limited": len(rows) > 500 or len(found) > 60}


def comparable(ref):
    with db() as c:
        f = source(c, ref["mid"], ref["hash"])
        pdf = f["name"].lower().endswith(".pdf")
        if pdf:
            raw = read(c, ref["hash"])
    try:
        if pdf:
            pages, count = text_pdf(raw, split=True)
            return pages, len(pages) < count or any(len(s) >= 12000 for s in pages)
        if Path(f["name"].lower()).suffix in IMAGE_TYPES:
            return [], False
        content = inspect(ref)["text"]
        return [content], len(content) >= 150000
    except Exception:  # noqa: BLE001 - unsupported, encrypted or damaged: keep original available
        return [], False


@router.post("/library/compare")
def compare(d: dict):
    left, cl = comparable(d["left"])
    right, cr = comparable(d["right"])
    diffs = []
    budget = 60000
    visual = not left or not right
    limited = cl or cr
    if not visual:
        for i in range(max(len(left), len(right))):
            a = left[i] if i < len(left) else ""
            b = right[i] if i < len(right) else ""
            if not a.strip() or not b.strip():
                visual = True
            if a == b:
                continue
            old, new = a.splitlines(), b.splitlines()
            limited |= max(len(old), len(new)) > 2500
            text = "\n".join(
                difflib.unified_diff(
                    old[:2500],
                    new[:2500],
                    fromfile="原版",
                    tofile="对照版",
                    lineterm="",
                )
            )
            if not text:
                continue
            if len(text) > budget:
                limited = True
            diffs.append({"page": i + 1, "text": text[:budget]})
            budget -= len(text)
            if budget <= 0:
                limited = True
                break
    return {
        "changes": diffs,
        "limited": limited,
        "visual": visual,
        "pages": [len(left), len(right)],
        "diff": "\n".join(t["text"] for t in diffs)
        or ("请对照原件" if visual else "未发现文字差异"),
    }


@router.get("/library")
def catalogue(
    q: str = "",
    account: str = "",
    ext: str = "",
    after: int = 0,
    before: int = 0,
    large: int = 0,
    offset: int = 0,
    collection: str = "",
    category: str = "",
):
    with db() as c:
        query = """select m.id,json_extract(m.doc,'$.box') as box,json_extract(m.doc,'$.subject') as subject,json_extract(m.doc,'$.sender') as sender,
            json_extract(m.doc,'$.account') as account,json_extract(m.doc,'$.date') as date,j.value as file,
            t.hash is not null as indexed
            from records m,json_each(m.doc,'$.files') j left join file_text t on t.hash=json_extract(j.value,'$.hash')
            where m.kind='mail' and not m.deleted and exists(select 1 from records a where a.kind='account' and not a.deleted and a.id=json_extract(m.doc,'$.account') and not coalesce(json_extract(a.doc,'$.disabled'),0))"""
        params = []
        if collection:
            members = get(c, collection, "collection")["members"]
            query += " and (m.id||'/'||json_extract(j.value,'$.hash')) in (select value from json_each(?))"
            params.append(json.dumps(members))
        if q:
            query += " and instr(lower(json_extract(j.value,'$.name')||' '||json_extract(m.doc,'$.subject')||' '||json_extract(m.doc,'$.sender')||' '||coalesce(t.content,'')),lower(?))>0"
            params.append(q)
        if account:
            query += " and json_extract(m.doc,'$.account')=?"
            params.append(account)
        for k, op, n in [("date", ">=", after), ("date", "<", before)]:
            if n:
                query += f" and json_extract(m.doc,'$.{k}'){op}?"
                params.append(n)
        if large:
            query += " and json_extract(j.value,'$.size')>=?"
            params.append(large)
        if category == "star":
            query += " and json_extract(m.doc,'$.star')=1"
        elif category == "notes":
            query += " and (instr(json_extract(j.value,'$.name'),'纪要') or instr(json_extract(m.doc,'$.subject'),'纪要'))"
        elif category in ("sheets", "design"):
            suffixes = (
                ("csv", "xlsx", "xls", "ods", "numbers")
                if category == "sheets"
                else ("jpg", "jpeg", "png", "webp", "svg", "fig", "psd", "ai", "sketch")
            )
            query += (
                " and ("
                + " or ".join(
                    "lower(json_extract(j.value,'$.name')) like ?" for _ in suffixes
                )
                + ")"
            )
            params.extend("%." + x for x in suffixes)
        if ext:
            query += " and lower(json_extract(j.value,'$.name')) like ?"
            params.append("%." + ext.lower().strip("."))
        data = [
            dict(r)
            for r in c.execute(
                query + " order by date desc,m.id limit 151 offset ?",
                (*params, max(0, offset)),
            )
        ]
        for row in data:
            row["file"] = json.loads(row["file"])
        return {"items": data[:150], "more": len(data) > 150}


def retained_files(c):
    # Independent references remain even if the user later empties mail trash.
    roots = {}
    for query, reason in (
        ("select json_extract(doc,'$.raw') from records where kind='mail'", "原始邮件"),
        (
            "select json_extract(j.value,'$.hash') from records r,json_each(r.doc,'$.files') j where r.kind='draft' and not r.deleted",
            "草稿",
        ),
        (
            "select json_extract(j.value,'$.hash') from versions v,json_each(v.doc,'$.files') j",
            "历史草稿",
        ),
        (
            "select json_extract(j.value,'$.hash') from deliveries d,json_each(d.payload,'$.files') j",
            "发件记录",
        ),
        (
            "select substr(j.value,instr(j.value,'/')+1) from records r,json_each(r.doc,'$.members') j where r.kind='collection' and not r.deleted",
            "资料集",
        ),
        (
            "select substr(json_extract(doc,'$.deskFile'),instr(json_extract(doc,'$.deskFile'),':')+1) from records where kind='task' and not deleted",
            "跟进指定附件",
        ),
        ("select hash from shelf_sources", "书库来源"),
        (
            "select json_extract(j.value,'$.hash') from records r,json_each(r.doc,'$.files') j where r.kind='mail' and r.deleted",
            "保留的历史记录",
        ),
    ):
        for (h,) in c.execute(query):
            if h:
                roots.setdefault(h, set()).add(reason)
    return roots


@router.get("/library/space")
def space():
    with db() as c:
        c.execute("begin")
        roots = retained_files(c)
        files = {}
        groups = {}
        for r in c.execute("""
            select json_extract(m.doc,'$.account') a,strftime('%Y',json_extract(m.doc,'$.date')/1000,'unixepoch') y,j.value,
              json_extract(m.doc,'$.box') box, length(b.content) actual
              from records m,json_each(m.doc,'$.files') j left join blobs b on b.hash=json_extract(j.value,'$.hash')
              where m.kind='mail' and not m.deleted"""):
            f = json.loads(r["value"])
            h = f["hash"]
            key = (r["a"], r["y"], Path(f["name"]).suffix.lower() or "其他")
            item = files.setdefault(
                h,
                {
                    "name": f["name"],
                    "hash": h,
                    "size": r["actual"] or 0,
                    "count": 0,
                    "trash": 0,
                },
            )
            item["count"] += 1
            item["trash"] += int(r["box"] == "trash")
            g = groups.setdefault(
                key,
                {
                    "account": r["a"],
                    "year": r["y"],
                    "type": key[2],
                    "count": 0,
                    "bytes": 0,
                    "large": 0,
                    "hashes": set(),
                },
            )
            g["count"] += 1
            g["bytes"] += f["size"]
            g["large"] += int(f["size"] >= 10 * 1024**2)
            g["hashes"].add(h)
        rows = sorted(files.values(), key=lambda x: -x["size"])
        for x in rows:
            x["keep"] = sorted(roots.get(x["hash"], set()))
            if x["count"] > x["trash"]:
                x["keep"].append("垃圾箱外的邮件")
        for g in groups.values():
            subset = [files[h] for h in g.pop("hashes")]
            g["repeated"] = sum(1 for x in subset if x["count"] > 1)
            g["unique"] = sum(x["size"] for x in subset)
        return {
            "groups": sorted(groups.values(), key=lambda g: -g["bytes"]),
            "unique": sum(x["size"] for x in rows),
            "total": sum(g["bytes"] for g in groups.values()),
            "reclaimable": sum(x["size"] for x in rows if not x["keep"]),
            "largest": rows[:20],
            "repeated": [x for x in rows if x["count"] > 1][:50],
            "trash": [x for x in rows if x["trash"]][:50],
        }


@router.get("/library/impact/{h}")
def impact(h: str, offset: int = 0):
    with db() as c:
        rows = c.execute(
            """
          select distinct r.id,json_extract(r.doc,'$.account') account,json_extract(r.doc,'$.subject') subject,
          json_extract(r.doc,'$.box') box,json_extract(r.doc,'$.date') date
          from records r,json_each(r.doc,'$.files') j where r.kind='mail' and not r.deleted and json_extract(j.value,'$.hash')=?
          order by date desc,r.id limit 51 offset ?""",
            (h, max(0, offset)),
        ).fetchall()
        return {"items": [dict(r) for r in rows[:50]], "more": len(rows) > 50}


@router.post("/library/bundle")
def bundle(d: dict):
    refs = d.get("files", [])
    check(0 < len(refs) <= 200, "一次可选择 1 到 200 个附件")
    buf = io.BytesIO()
    total = 0
    with db() as c, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for i, r in enumerate(refs):
            f = source(c, r["mid"], r["hash"])
            total += f["size"]
            check(total <= 128 * 1024 * 1024, "单次打包不要超过 128 MB")
            z.writestr(str(i + 1) + "-" + f["name"], read(c, f["hash"]))
    return Response(buf.getvalue(), media_type="application/zip")


@router.post("/migration/scan")
def scan(file: UploadFile):
    raw = file.file.read(101 * 1024 * 1024)
    check(
        0 < len(raw) <= 100 * 1024 * 1024 and raw.startswith(b"From "),
        "请选不超过 100 MB 的 MBOX 文件",
    )
    key = hashlib.sha256(raw).hexdigest()
    from . import store

    root = store.DATA / "imports"
    root.mkdir(exist_ok=True)
    path = root / key
    if not path.exists():
        path.write_bytes(raw)
    box = mailbox.mbox(path, create=False)
    try:
        count = len(box)
        check(count > 0, "没有识别到邮件")
        examples = [
            str(
                BytesHeaderParser(policy=policy.default).parsebytes(box.get_bytes(i))[
                    "subject"
                ]
            )
            for i in range(min(count, 5))
        ]
    finally:
        box.close()
    with db() as c:
        state = find(c, "mbox" + key, "migration")
    return {
        "hash": key,
        "total": count,
        "examples": examples,
        "cursor": state["cursor"] if state else 0,
        "errors": state["errors"] if state else [],
        "imported": (state or {}).get("imported", 0),
        "duplicates": (state or {}).get("duplicates", 0),
    }


@router.post("/migration/step")
def migrate(d: dict):
    from . import store

    key = d.get("hash", "")
    check(re.fullmatch("[a-f0-9]{64}", key), "无效任务")
    path = store.DATA / "imports" / key
    check(path.is_file(), "请重新选择源文件", 404)
    box = mailbox.mbox(path, create=False)
    try:
        total = len(box)
        with db(True) as c:
            state = find(c, "mbox" + key, "migration") or {
                "id": "mbox" + key,
                "cursor": 0,
                "errors": [],
            }
            stop = min(total, state["cursor"] + 25)
            for i in range(state["cursor"], stop):
                c.execute("savepoint import_item")
                try:
                    raw = box.get_bytes(i)
                    headers = BytesHeaderParser(policy=policy.default).parsebytes(raw)
                    check(
                        any(
                            headers.get(k)
                            for k in ("subject", "from", "date", "to", "message-id")
                        ),
                        "缺少可识别的邮件头",
                    )
                    existed = c.execute(
                        "select 1 from records where kind='mail' and json_extract(doc,'$.account')='local' and json_extract(doc,'$.raw')=?",
                        (hashlib.sha256(raw).hexdigest(),),
                    ).fetchone()
                    ingest(c, raw, "local", "archive", True)
                    key_name = "duplicates" if existed else "imported"
                    state[key_name] = state.get(key_name, 0) + 1
                except Exception:  # noqa: BLE001 - roll back only the malformed item, preserve batch progress
                    c.execute("rollback to import_item")
                    state["errors"].append(i + 1)
                finally:
                    c.execute("release import_item")
            state["cursor"] = stop
            return save(c, "migration", state)
    finally:
        box.close()


@router.get("/migration/files")
def staging():
    from . import store

    root = store.DATA / "imports"
    if not root.exists():
        return []
    with db() as c:
        return [
            {
                "hash": p.name,
                "size": p.stat().st_size,
                "cursor": (find(c, "mbox" + p.name, "migration") or {}).get(
                    "cursor", 0
                ),
            }
            for p in root.iterdir()
            if re.fullmatch("[a-f0-9]{64}", p.name) and p.is_file()
        ]


@router.delete("/migration/files/{key}")
def release(key: str):
    from . import store

    check(re.fullmatch("[a-f0-9]{64}", key), "无效任务")
    try:
        (store.DATA / "imports" / key).unlink(missing_ok=True)
    except OSError:
        check(False, "文件正在使用，请稍后重试", 409)
    return {"ok": True}


@router.post("/library/archive")
def export_archive(d: dict):
    account, box = d.get("account", ""), d.get("box", "")
    start, end = d.get("start"), d.get("end")
    check(
        type(start) is int and type(end) is int and 0 < end - start <= 367 * 86400000,
        "请选择一年以内的时间范围",
    )
    check(box in ("", "inbox", "archive", "trash", "sent", "remoteDraft"), "未知文件夹")
    with db() as c:
        c.execute("begin")
        rows = c.execute(
            """
            select m.id,m.rev,length(b.content) as size,json_extract(m.doc,'$.files') as files
            from records m join blobs b on b.hash=json_extract(m.doc,'$.raw')
            where m.kind='mail' and not m.deleted and json_extract(m.doc,'$.date')>=?
              and json_extract(m.doc,'$.date')<? and (?='' or json_extract(m.doc,'$.account')=?)
              and (?='' or json_extract(m.doc,'$.box')=?) order by json_extract(m.doc,'$.date'),m.id limit 1001
        """,
            (start, end, account, account, box, box),
        ).fetchall()
        check(len(rows) <= 1000, "超过 1000 封，请缩小时间范围或选择单个目录")
        size = sum(r["size"] for r in rows)
        files = [f for r in rows for f in json.loads(r["files"])]
        if d.get("attachments"):
            size += sum(f["size"] for f in files)
        options = [
            account,
            box,
            start,
            end,
            bool(d.get("attachments")),
            bool(d.get("notes")),
        ]
        version = hashlib.sha256(
            json.dumps([options, [(r["id"], r["rev"]) for r in rows]]).encode()
        ).hexdigest()
        if not d.get("version"):
            return {
                "version": version,
                "size": size,
                "count": len(rows),
                "files": len(files),
            }
        check(version == d["version"], "邮件发生变化，请重新预览", 409)
        check(rows and size <= 128 * 1024 * 1024, "请选择有邮件且不超过 128 MB 的范围")
        mode = d.get("format", "eml")
        check(mode in ("print", "files", "eml"), "不支持的导出格式")
        if mode == "print":
            letters = []
            length = 0
            for r in rows:
                m = get(c, r["id"], "mail")
                fields = [
                    "sender",
                    "address",
                    "to",
                    "cc",
                    "subject",
                    "date",
                    "account",
                    "box",
                    "body",
                    "raw",
                ]
                if d.get("notes"):
                    fields.extend(("note", "star", "tags", "seen"))
                entry = {k: m.get(k, "") for k in fields}
                entry["attachments"] = [f["name"] for f in m["files"]]
                length += len(json.dumps(entry, ensure_ascii=False).encode())
                check(length <= 12 * 1024**2, "打印内容超过 12 MB，请缩小范围")
                letters.append(entry)
            return {"version": version, "letters": letters}
        if mode == "files":
            check(d.get("attachments") and files, "请勾选并预览包含附件的归档范围")
        buf = io.BytesIO()
        manifest = []
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for r in rows:
                m = get(c, r["id"], "mail")
                assets.available(c, m)
                name = m["id"] + "/original.eml"
                if mode == "eml":
                    z.writestr(name, read(c, m["raw"]))
                entry = {
                    "path": name,
                    "sha256": m["raw"],
                    "subject": m["subject"],
                    "date": m["date"],
                    "account": m["account"],
                    "box": m["box"],
                    "files": [],
                }
                if mode == "files":
                    entry.pop("path")
                    if not m["files"]:
                        continue
                if d.get("notes"):
                    entry.update(
                        note=m.get("note", ""),
                        star=m.get("star", False),
                        tags=m.get("tags", ""),
                        seen=m.get("seen", False),
                    )
                if d.get("attachments"):
                    for i, f in enumerate(m["files"]):
                        path = m["id"] + "/" + str(i + 1) + "-" + f["name"]
                        z.writestr(path, read(c, f["hash"]))
                        entry["files"].append({"path": path, "sha256": f["hash"]})
                manifest.append(entry)
            z.writestr(
                "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2)
            )
    return Response(buf.getvalue(), media_type="application/zip")
