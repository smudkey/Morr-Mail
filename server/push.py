"""Opt-in IMAP IDLE listener on a dedicated, read-only INBOX connection."""

import threading
import time

from . import mail, oauth
from .store import db, items, now

lock = threading.Lock()
listeners = {}
states = {}


def active(a):
    return bool(
        a
        and a["id"] != "local"
        and a.get("push")
        and not any(a.get(k) for k in ("paused", "reauth", "disabled"))
    )


def report(key, state, delay=0):
    with lock:
        states[key] = {
            "label": state,
            "at": now(),
            "retry": now() + delay * 1000 if delay else 0,
        }


def status(a):
    if not active(a):
        return None
    with lock:
        return states.get(a["id"], {"label": "准备监听"})


def idle(sock, stop, ready):
    # Python 3.12 has no public IDLE method. Never hand this socket back to
    # imaplib for another command; sync uses its own connection.
    sock.sendall(b"NASIDLE IDLE\r\n")
    sock.settimeout(2)
    end = time.monotonic() + 20
    started = changed = False
    pending = b""
    while not stop.is_set() and time.monotonic() < end:
        try:
            data = sock.recv(8192)
        except TimeoutError:
            continue
        if not data:
            raise EOFError()
        pending += data
        if len(pending) > 65536:
            raise ValueError("IDLE response too large")
        while b"\r\n" in pending:
            line, pending = pending.split(b"\r\n", 1)
            parts = line.upper().split()
            if not parts:
                continue
            if parts[0] == b"+" and not started:
                started = True
                end = time.monotonic() + 25 * 60
                ready()
            elif parts[0] == b"NASIDLE" or parts[:2] == [b"*", b"BYE"]:
                raise ConnectionError("IDLE ended")
            elif (
                len(parts) >= 3
                and parts[0] == b"*"
                and parts[2] in (b"EXISTS", b"EXPUNGE")
            ):
                changed = True
        if started and changed:
            break
    if not started and not stop.is_set():
        raise TimeoutError()
    if started:
        sock.sendall(b"DONE\r\n")
    return changed and not stop.is_set()


def watch(a, stop):
    key = a["id"]
    try:
        box = mail.imap(a, oauth.credential(a))
        try:
            ok, caps = box.capability()
            if ok != "OK" or not any(
                b"IDLE" in line.upper().split() for line in caps if line
            ):
                report(key, "服务商未提供 IDLE · 改用轮询", 3600)
                return
            ok, _ = box.select("INBOX", readonly=True)
            if ok != "OK":
                raise ConnectionError()
            changed = idle(box.socket(), stop, lambda: report(key, "正在监听收件箱"))
        finally:
            box.shutdown()
        if changed:
            report(key, "有新变化 · 正在同步")
            while key in mail.busy and not stop.wait(1):
                pass
            if not stop.is_set():
                mail.sync(key)
        report(key, "正在续接监听")
    except Exception:  # noqa: BLE001 - a broken connection never stops the regular poller
        report(key, "监听中断 · 改用轮询", 120)
    finally:
        with lock:
            listeners.pop(key, None)


def monitor(stop):
    while not stop.is_set():
        with db() as c:
            wanted = {a["id"]: a for a in items(c, "account") if active(a)}
        with lock:
            for key, (halt, signature) in listeners.items():
                if key not in wanted or wanted[key].get("pushEpoch") != signature:
                    halt.set()
            for key in list(states):
                if key not in wanted:
                    states.pop(key, None)
            for key, a in wanted.items():
                if key in listeners or states.get(key, {}).get("retry", 0) > now():
                    continue
                halt = threading.Event()
                listeners[key] = (halt, a.get("pushEpoch"))
                threading.Thread(target=watch, args=(a, halt), daemon=True).start()
        stop.wait(4)
    with lock:
        for halt, _ in listeners.values():
            halt.set()
