"""Owner-controlled limits apply to historical work, never to new inbox arrivals."""

import os
from datetime import datetime
from zoneinfo import ZoneInfo

if os.getenv("MORR_PLATFORM") != "android":
    import psutil
from fastapi import APIRouter

from .store import check, db, find, save

router = APIRouter()
KEY = "nas-resource-plan"
DEFAULTS = {
    "cpu": 100,
    "memory": 100,
    "start": 0,
    "end": 0,
    "batch": 40,
    "uploadMB": 25,
    "pause": False,
}


def plan(c):
    mobile = (
        {"batch": 10, "memory": 85} if os.getenv("MORR_PLATFORM") == "android" else {}
    )
    return {
        **DEFAULTS,
        **mobile,
        "id": KEY,
        "rev": 0,
        **(find(c, KEY, "resources") or {}),
    }


def usage():
    if os.getenv("MORR_PLATFORM") == "android":
        from .mobile import usage_android

        return {**usage_android(), "hour": datetime.now(ZoneInfo("Asia/Shanghai")).hour}
    return {
        "cpu": psutil.cpu_percent(interval=0.1),
        "memory": psutil.virtual_memory().percent,
        "hour": datetime.now(ZoneInfo("Asia/Shanghai")).hour,
    }


def blocked(p, u):
    if p["pause"]:
        return "已手动暂停历史回填"
    start, end, h = p["start"], p["end"], u["hour"]
    if start != end and not (
        start <= h < end if start < end else h >= start or h < end
    ):
        return "当前不在历史回填时段"
    if p["cpu"] < 100 and u["cpu"] >= p["cpu"]:
        return "CPU 达到暂停阈值"
    if p["memory"] < 100 and u["memory"] >= p["memory"]:
        return "内存达到暂停阈值"
    return ""


def validate_size(c, size):
    mb = plan(c)["uploadMB"]
    check(
        type(size) is int and 0 <= size <= mb * 1024**2,
        f"当前单个上传附件上限为 {mb} MB",
        413,
    )


@router.get("/resources")
def overview():
    u = usage()
    with db() as c:
        p = plan(c)
    return {"plan": p, "usage": u, "reason": blocked(p, u)}


@router.put("/resources")
def configure(body: dict):
    fields = {k: body.get(k) for k in DEFAULTS}
    check(type(fields["pause"]) is bool, "请核对回填开关")
    for k, low, high in (
        ("cpu", 10, 100),
        ("memory", 10, 100),
        ("start", 0, 23),
        ("end", 0, 23),
        ("batch", 1, 100),
        ("uploadMB", 1, 25),
    ):
        check(
            type(fields[k]) is int and low <= fields[k] <= high,
            "请核对资源阈值、时段和附件上限",
        )
    with db(True) as c:
        save(c, "resources", dict(fields, id=KEY, rev=body.get("rev", 0)))
    return overview()
