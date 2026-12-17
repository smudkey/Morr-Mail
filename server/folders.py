"""Read-only IMAP folder discovery and incremental local replication."""

import base64
import imaplib
import re

from . import outcomes
from .store import check, db, get

ROLES = {
    "inbox": "收件箱",
    "sent": "已发送",
    "archive": "归档",
    "trash": "垃圾箱",
    "remoteDraft": "远端草稿",
}


def label(wire):
    # RFC 3501 modified UTF-7; store the exact wire name for future SELECTs.
    def decode(match):
        part = match[1].replace(",", "/")
        if not part:
            return "&"
        try:
            return base64.b64decode(part + "===").decode("utf-16-be")
        except ValueError:
            return match[0]

    return re.sub("&([A-Za-z0-9+,]*)-", decode, wire)


def discover(box):
    folders = [{"wire": "INBOX", "label": "INBOX", "role": "inbox"}]
    try:
        status, lines = box.list()
    except (imaplib.IMAP4.error, OSError, ValueError, AttributeError, EOFError):
        return folders
    if status != "OK":
        return folders
    seen = {"INBOX"}
    for line in lines or []:
        if not isinstance(line, bytes):
            continue
        parsed = re.fullmatch(rb'\(([^)]*)\)\s+(?:NIL|"[^"]*")\s+(.+)', line)
        if not parsed:
            continue
        flags = parsed[1].lower().split()
        wire = parsed[2].decode("ascii", "replace")
        if wire.startswith('"') and wire.endswith('"'):
            wire = re.sub(r"\\(.)", r"\1", wire[1:-1])
        if (
            not wire
            or wire in seen
            or wire.upper() == "INBOX"
            or b"\\noselect" in flags
            or "\ufffd" in wire
            or not wire.isprintable()
        ):
            continue
        seen.add(wire)
        title = label(wire)
        role = next(
            (
                k
                for k, flag in [
                    ("sent", b"\\sent"),
                    ("archive", b"\\archive"),
                    ("trash", b"\\trash"),
                    ("remoteDraft", b"\\drafts"),
                ]
                if flag in flags
            ),
            "",
        )
        if not role:
            role = {
                "sent": "sent",
                "sent items": "sent",
                "已发送": "sent",
                "归档": "archive",
                "archive": "archive",
                "trash": "trash",
                "垃圾箱": "trash",
                "草稿箱": "remoteDraft",
                "drafts": "remoteDraft",
            }.get(re.split(r"[./]", title)[-1].lower(), "")
        folders.append({"wire": wire, "label": title, "role": role})
    return folders


def validate(mapping, catalog):
    check(
        isinstance(mapping, dict) and mapping.get("inbox") == "INBOX",
        "请保留收件箱映射",
    )
    valid = {x["wire"] for x in catalog}
    check(
        all(
            k in ROLES and isinstance(v, str) and v in valid for k, v in mapping.items()
        ),
        "包含未知的远端目录",
    )
    check(len(mapping) == len(set(mapping.values())), "一个远端目录只能使用一次")
    return mapping


def pull(box, a, wire, role, ingest, batch=40, reason=""):
    arg = (
        "INBOX"
        if wire == "INBOX"
        else '"' + wire.replace("\\", "\\\\").replace('"', '\\"') + '"'
    )
    ok, _ = box.select(arg, readonly=True)
    if ok != "OK":
        raise ValueError("目录不可用")
    gen = box.response("UIDVALIDITY")[1][0].decode()
    ok, data = box.uid("search", None, "ALL")
    if ok != "OK":
        raise ValueError("无法列出邮件")
    if not gen.isdigit() or not int(gen):
        raise ValueError("目录代际无效")
    remote = {int(n) for n in data[0].split()}
    with db(True) as c:
        if get(c, a["id"], "account")["rev"] != a["rev"]:
            raise InterruptedError()
        key = (a["id"], wire)
        last = c.execute(
            "select generation,high from folder_marks where account=? and folder=?", key
        ).fetchone()
        reset = bool(last and last[0] != gen)
        # Discard stale associations, never the locally retained original.
        c.execute(
            "delete from locations where account=? and folder=? and generation<>?",
            (*key, gen),
        )
        known = {
            r[0]
            for r in c.execute(
                "select uid from locations where account=? and folder=? and generation=?",
                (*key, gen),
            )
        }
        stale = known - remote
        if stale:
            c.executemany(
                "delete from locations where account=? and folder=? and generation=? and uid=?",
                ((*key, gen, n) for n in stale),
            )
        high = (
            last[1]
            if last and not reset
            else max(known, default=max(remote, default=0))
        )
        c.execute(
            "insert or replace into folder_marks values(?,?,?,?)", (*key, gen, high)
        )
    pending = sorted(remote - known, reverse=True)
    new = [n for n in pending if n > high]
    old = [n for n in pending if n <= high]
    initial = not known and (not last or reset) and role == "inbox"
    if initial and old:
        new.append(old.pop(0))
    todo = new[:40] + (old[:batch] if not reason else [])
    count = 0
    failed = 0
    fresh = 0
    for n in todo:
        ok, pieces = box.uid("fetch", str(n), "(BODY.PEEK[] FLAGS)")
        part = (
            next((x for x in pieces if isinstance(x, tuple)), None)
            if ok == "OK"
            else None
        )
        if not part:
            failed += 1
            continue
        meta, raw = part
        with db(True) as c:
            current = get(c, a["id"], "account")
            if current["rev"] != a["rev"]:
                raise InterruptedError()
            mid = ingest(
                c, raw, a["id"], role, seen=role != "inbox" or b"\\Seen" in meta
            )
            c.execute(
                "insert or ignore into locations values(?,?,?,?,?)", (*key, gen, n, mid)
            )
            if role == "sent":
                outcomes.found_copy(c, a["id"], mid)
            count += 1
            if n > high:
                fresh += 1
    pending_new = sum(n > high for n in new) - fresh
    if not pending_new:
        with db(True) as c:
            c.execute(
                "update folder_marks set high=max(high,?) where account=? and folder=? and generation=?",
                (max(remote, default=high), *key, gen),
            )
    return {
        "total": len(remote),
        "fetched": count,
        "remaining": len(pending) - count,
        "failed": failed,
        "new": fresh,
        "newRemaining": pending_new,
        "waiting": reason if old else "",
        "generation": gen,
        "rebuilt": reset,
        "removed": len(stale),
    }


def reset_connection(c, old, new):
    if old and (old.get("imap"), old.get("imapPort")) != (new["imap"], new["imapPort"]):
        c.execute("delete from locations where account=?", (old["id"],))
        c.execute("delete from folder_marks where account=?", (old["id"],))
        old.update(mapping={"inbox": "INBOX"}, stats={}, catalog=[], push=False)
