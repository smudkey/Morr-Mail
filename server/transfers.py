"""Content-addressed transfer sessions for a single-owner NAS."""

import re
from hashlib import sha256

from fastapi import APIRouter, UploadFile
from fastapi.responses import Response

from . import assets, resources
from .mail import blob
from .store import check, db, now

router = APIRouter()
BLOCK = 512 * 1024
MAX_UPLOAD = 25 * 1024 * 1024


def digest(data):
    return sha256(data).hexdigest()


def validate(h):
    check(isinstance(h, str) and re.fullmatch("[a-f0-9]{64}", h), "文件摘要格式不正确")


@router.get("/files/{h}/manifest")
def manifest(h: str, mid: str = ""):
    validate(h)
    with db() as c:
        assets.require(c, h, mid, raw=True)
        row = c.execute(
            "select rowid,length(content) from blobs where hash=?", (h,)
        ).fetchone()
        check(row, "文件不存在", 404)
        parts = []
        if row[1]:
            with c.blobopen("blobs", "content", row[0], readonly=True) as f:
                while data := f.read(BLOCK):
                    parts.append(digest(data))
        return {"hash": h, "size": row[1], "block": BLOCK, "parts": parts}


@router.get("/files/{h}/parts/{index}")
def chunk(h: str, index: int, mid: str = ""):
    validate(h)
    check(0 <= index <= 100000, "无效分块", 416)
    with db() as c:
        assets.require(c, h, mid, raw=True)
        r = c.execute(
            "select substr(content,?,?) from blobs where hash=?",
            (index * BLOCK + 1, BLOCK, h),
        ).fetchone()
        check(r, "文件不存在", 404)
        check(r[0], "无效分块", 416)
        return Response(r[0], media_type="application/octet-stream")


@router.post("/uploads/prepare")
def prepare(d: dict):
    h = d.get("hash")
    validate(h)
    size = d.get("size")
    check(isinstance(size, int) and 0 < size <= MAX_UPLOAD, "附件上限为 25 MB")
    parts = d.get("parts")
    check(
        isinstance(parts, list) and len(parts) == (size + BLOCK - 1) // BLOCK,
        "分块数量错误",
    )
    for part in parts:
        validate(part)
    with db(True) as c:
        resources.validate_size(c, size)
        c.execute("delete from partial_files where updated<?", (now() - 7 * 86400000,))
        if (
            assets.uploaded(c, h)
            and c.execute(
                "select 1 from blobs where hash=? and length(content)=?", (h, size)
            ).fetchone()
        ):
            return {"missing": []}
        # Never trust a stale on-disk checksum after a power loss.
        good = {
            r[0]
            for r in c.execute(
                "select idx,content from partial_files where hash=?", (h,)
            )
            if 0 <= r[0] < len(parts) and digest(r[1]) == parts[r[0]]
        }
        return {"missing": [i for i in range(len(parts)) if i not in good]}


@router.put("/uploads/{h}/parts/{index}")
def receive(h: str, index: int, checksum: str, file: UploadFile):
    validate(h)
    validate(checksum)
    check(0 <= index < MAX_UPLOAD // BLOCK, "无效分块", 416)
    data = file.file.read(BLOCK + 1)
    check(
        0 < len(data) <= BLOCK and digest(data) == checksum, "分块校验失败，请重传", 422
    )
    with db(True) as c:
        resources.validate_size(c, index * BLOCK + len(data))
        c.execute(
            "insert or replace into partial_files(hash,idx,content,updated) values(?,?,?,?)",
            (h, index, data, now()),
        )
    return {"ok": True}


@router.post("/uploads/complete")
def complete(d: dict):
    h = d.get("hash")
    validate(h)
    check(isinstance(d.get("name"), str) and d["name"], "需要文件名")
    with db(True) as c:
        row = c.execute(
            "select content from blobs where hash=? and length(content)<=?",
            (h, MAX_UPLOAD),
        ).fetchone()
        content = (
            row[0]
            if row and assets.uploaded(c, h)
            else b"".join(
                r[0]
                for r in c.execute(
                    "select content from partial_files where hash=? order by idx", (h,)
                )
            )
        )
        check(
            len(content) == d.get("size") and digest(content) == h,
            "分块缺失或校验失败，请继续上传",
            409,
        )
        resources.validate_size(c, len(content))
        ref = blob(c, content, d["name"])
        c.execute("delete from partial_files where hash=?", (h,))
        return assets.register(c, ref)
