"""A user-selected shelf under an application-owned directory on the NAS."""

import hashlib
import os
import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from . import assets, store
from .library import source
from .mail import blob, read
from .store import check, db, get, now

router = APIRouter()
types = {
    "pdf",
    "epub",
    "mobi",
    "azw3",
    "txt",
    "md",
    "docx",
    "xlsx",
    "pptx",
    "doc",
    "xls",
    "ppt",
    "odt",
    "ods",
    "odp",
    "rtf",
    "csv",
    "eml",
    "ics",
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "zip",
    "mp3",
    "mp4",
    "mov",
    "wav",
}
reserved = re.compile(r"^(?:com\d|lpt\d|con|aux|nul|prn)(?:\.|$)", re.IGNORECASE)


def root():
    folder = (
        Path(os.environ["NAS_SHELF"])
        if os.getenv("NAS_SHELF")
        else store.DATA / "shelf"
    )
    folder.mkdir(exist_ok=True, parents=True)
    return folder.resolve()


def directory(name, create=False):
    check(
        re.fullmatch(r"[\w -]{1,48}", name)
        and name == name.strip()
        and not reserved.match(name),
        "书库名请使用1到48个汉字、字母、数字、空格或短横线",
    )
    base = root()
    dest = base / name
    check(dest.resolve() == dest and not dest.is_symlink(), "不支持链接目录")
    if create:
        dest.mkdir(exist_ok=True)
    return dest


def allowed(name):
    return bool(
        0 < len(name) <= 180
        and not re.search(r'[\\/:*?"<>|\x00-\x1f]', name)
        and not reserved.match(name)
        and not name.startswith(".")
        and Path(name).suffix[1:].lower() in types
    )


def fingerprint(p):
    stat = p.stat()
    return f"{stat.st_size}-{stat.st_mtime_ns}"


class Entry(BaseModel):
    mid: str
    hash: str = ""
    rev: int | None = None


class Copy(BaseModel):
    folder: str
    entries: list[Entry] = (
        Field(min_length=1, max_length=150)
        if hasattr(BaseModel, "model_dump")
        else Field(min_items=1, max_items=150)
    )


def material(c, ref):
    m = get(c, ref.mid, "mail")
    if ref.hash:
        f = source(c, ref.mid, ref.hash)
        return f["name"], read(c, ref.hash), m
    check(m["rev"] == ref.rev, "原信已更新，请重新打开", 409)
    article = (
        m["subject"] + "\n" + m["sender"] + " <" + m["address"] + ">\n\n" + m["body"]
    )
    return m["subject"][:70] + ".txt", article.encode("utf-8-sig"), m


def safe_name(name):
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(" .")
    if reserved.match(name):
        name = "_" + name
    check(allowed(name), "文件名过长或格式不支持")
    p = Path(name)
    return p.stem[:70] + p.suffix


def publish(dest, filename, content, h):
    p = Path(filename)
    for i in range(1, 1001):
        name = p.name if i == 1 else f"{p.stem} ({i}){p.suffix}"
        path = dest / name
        try:
            with path.open("xb") as stream:
                try:
                    stream.write(content)
                    stream.flush()
                except OSError:
                    stream.close()
                    path.unlink(missing_ok=True)
                    raise
            return name, "saved"
        except FileExistsError:
            if (
                path.resolve() != path
                or not path.is_file()
                or path.stat().st_size != len(content)
            ):
                continue
            with path.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() == h:
                    return name, "duplicate"
    raise HTTPException(409, "同名文件过多，请选择其他书库")


@router.post("/shelf")
def copy(d: Copy):
    out = []
    for ref in d.entries:
        row = {
            "ref": ref.model_dump() if hasattr(ref, "model_dump") else ref.dict(),
            "status": "failed",
        }
        try:
            dest = directory(d.folder, True)
            with db() as c:
                name, content, m = material(c, ref)
            row["name"] = name
            name = safe_name(name)
            h = hashlib.sha256(content).hexdigest()
            name, status = publish(dest, name, content, h)
            with db(True) as c:
                c.execute(
                    "insert or replace into shelf_sources values(?,?,?,?,?,?)",
                    (d.folder, name, h, ref.mid, m["subject"], now()),
                )
            row.update(status=status, name=name)
        except HTTPException as e:
            row["error"] = e.detail
        except OSError:
            row["error"] = "目录不可用，请检查挂载、空间与写入权限"
        out.append(row)
    return out


@router.get("/shelf")
def catalogue(folder: str = "", q: str = "", offset: int = 0):
    try:
        base = root()
        folders = sorted(
            x.name
            for x in base.iterdir()
            if x.is_dir()
            and x.resolve() == x
            and re.fullmatch(r"[\w -]{1,48}", x.name)
            and not reserved.match(x.name)
            and x.name.strip() == x.name
        )
        rows = []
        for name in [folder] if folder else folders:
            location = directory(name)
            if not location.is_dir():
                continue
            for p in location.iterdir():
                if (
                    allowed(p.name)
                    and q.casefold() in p.name.casefold()
                    and p.resolve() == p
                    and p.is_file()
                ):
                    rows.append(
                        {
                            "folder": name,
                            "name": p.name,
                            "stamp": fingerprint(p),
                            "size": p.stat().st_size,
                            "at": int(p.stat().st_mtime * 1000),
                        }
                    )
        rows.sort(key=lambda x: (-x["at"], x["folder"], x["name"]))
        result = rows[max(offset, 0) : max(offset, 0) + 100]
        with db() as c:
            for x in result:
                x["sources"] = [
                    dict(r)
                    for r in c.execute(
                        "select distinct mid,subject from shelf_sources where folder=? and name=? order by at desc limit 10",
                        (x["folder"], x["name"]),
                    )
                ]
                x["sent"] = [
                    dict(r)
                    for r in c.execute(
                        """select distinct d.due,d.state,json_extract(d.payload,'$.subject') as subject
                    from deliveries d,json_each(d.payload,'$.files') j where d.state in ('accepted','partial') and json_extract(j.value,'$.shelf')=? order by d.due desc limit 10""",
                        (x["folder"] + "/" + x["name"],),
                    )
                ]
        return {"folders": folders, "total": len(rows), "items": result}
    except OSError:
        raise HTTPException(503, "无法读取书库，请检查 NAS 挂载与权限") from None


@router.post("/shelf/attach")
def attach(d: dict):
    try:
        dest = directory(str(d.get("folder", "")))
        name = str(d.get("name", ""))
        check(allowed(name), "不支持该文件")
        p = dest / name
        check(p.resolve() == p and p.is_file(), "文件不在书库", 404)
        check(fingerprint(p) == d.get("stamp"), "文件已变化，请刷新书库", 409)
        limit = 25 * 1024**2
        with p.open("rb") as f:
            raw = f.read(limit + 1)
        check(len(raw) <= limit, "单个文件最大25MB")
        check(fingerprint(p) == d.get("stamp"), "文件已更新，请重新选择", 409)
        with db(True) as c:
            return {
                **assets.register(c, blob(c, raw, name)),
                "shelf": dest.name + "/" + name,
            }
    except OSError:
        raise HTTPException(503, "文件不可用，请检查 NAS 挂载或刷新书库") from None
