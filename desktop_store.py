"""Local encrypted desktop reader. No outbound delivery API is used."""

import base64
import hashlib
import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet, InvalidToken

DEFAULT = "http://127.0.0.1:8787"
CACHE = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "NASMail" / "reader.db"
CATEGORIES = ("mail", "draft", "event", "task")


def address(url):
    url = url.strip().rstrip("/")
    parsed = urlsplit(url)
    if (
        not parsed.hostname
        or parsed.query
        or parsed.fragment
        or parsed.path
        or parsed.username
        or parsed.password
        or (parsed.scheme != "https" and url != DEFAULT)
    ):
        raise ValueError("请输入 HTTPS 服务地址，或使用默认本机服务")
    return url


def request(url, path, token="", body=None, method="GET"):
    try:
        response = httpx.request(
            method,
            address(url) + "/api/v1/" + path,
            headers={"Authorization": "Bearer " + token} if token else {},
            json=body,
            timeout=12,
            follow_redirects=False,
        )
    except httpx.HTTPError as ex:
        raise ConnectionError("服务不可达，可离线使用已保存资料") from ex
    if response.status_code in (401, 403):
        raise PermissionError("授权已失效，请重新配对")
    if response.status_code in (409, 412):
        raise ValueError("草稿、账号或服务版本已变化，保留本机稿，请另存副本")
    if not response.is_success:
        raise ValueError("无法同步，请核对服务版本和输入内容")
    return response.json()


def derive(password, salt):
    raw = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600000)
    return Fernet(base64.urlsafe_b64encode(raw))


class Library:
    def __init__(self, path=CACHE):
        self.path = path
        self.key = None
        self.cache = {}
        self.pending = {}
        self.profile = {}

    @contextmanager
    def connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(self.path, timeout=5)
        try:
            with c:
                yield c
        finally:
            c.close()

    def exists(self):
        if not self.path.is_file():
            return False
        with self.connect() as c:
            return bool(
                c.execute(
                    "select 1 from sqlite_master where type='table' and name='reader'"
                ).fetchone()
            )

    def unlock(self, password, url=DEFAULT):
        if not password or len(password.strip()) < 8:
            raise ValueError("本机口令至少 8 位")
        with self.connect() as c:
            c.execute("begin immediate")
            c.execute(
                "create table if not exists reader(id text primary key,value blob not null)"
            )
            rows = dict(c.execute("select id,value from reader"))
            if not rows:
                url = address(url)
                salt = os.urandom(16)
                self.key = derive(password, salt)
                c.execute("insert into reader values('salt',?)", (salt,))
                self.profile = {"url": url, "token": "", "revoked": False}
                self.write(c, "profile", self.profile)
                return
            secret = derive(password, rows["salt"])
            try:
                contents = {
                    k: json.loads(secret.decrypt(v))
                    for k, v in rows.items()
                    if k != "salt"
                }
            except InvalidToken as ex:
                raise ValueError("口令错误或离线库损坏") from ex
            self.key = secret
            self.profile = contents["profile"]
            self.cache = contents.get("snapshot", {})
            self.pending = {k: v for k, v in contents.items() if k.startswith("desk-")}

    def write(self, c, key, value):
        if not self.key:
            raise ValueError("请先解锁")
        c.execute(
            "insert or replace into reader values(?,?)",
            (key, self.key.encrypt(json.dumps(value, ensure_ascii=False).encode())),
        )

    def lock(self):
        self.key = None
        self.profile = {}
        self.cache = {}
        self.pending = {}

    def accept(self, profile, snapshot):
        if not snapshot.get("epoch") or not all(
            isinstance(snapshot.get(k), list) for k in (*CATEGORIES, "accounts")
        ):
            raise ValueError("无法读取当前服务的离线快照")
        with self.connect() as c:
            self.write(c, "snapshot", snapshot)
            self.write(c, "profile", profile)
        self.cache = snapshot
        self.profile = profile

    def revoke(self):
        profile = {**self.profile, "revoked": True, "token": ""}
        with self.connect() as c:
            self.write(c, "profile", profile)
            c.execute("delete from reader where id='snapshot'")
        self.profile = profile
        self.cache = {}

    def list(self, kind, query=""):
        rows = self.cache.get(kind, [])
        if kind == "draft":
            rows = sorted(self.pending.values(), key=lambda x: -x["updated"]) + [
                r for r in rows if r["id"] not in self.pending
            ]
        words = query.casefold().split()

        def match(row):
            text = " ".join(
                str(row.get(k, ""))
                for k in (
                    "title",
                    "subject",
                    "to",
                    "sender",
                    "address",
                    "place",
                    "person",
                    "body",
                    "attachments",
                )
            ).casefold()
            return all(w in text for w in words)

        return [r for r in rows if not words or match(r)]

    def stage(self, doc, copy=False):
        if not self.cache:
            raise ValueError("请先完成同步")
        if not any(
            x["id"] == doc["account"] and x.get("canSend")
            for x in self.cache["accounts"]
        ):
            raise ValueError("请选择可发信邮箱")
        new = copy or not doc.get("id")
        key = "desk-" + uuid4().hex if new else doc["id"]
        if not new and not doc.get("editable"):
            raise ValueError("该草稿只能另存副本")
        row = {k: doc.get(k, "") for k in ("subject", "body", "account", "to")}
        row.update(
            id=key,
            rev=0 if new else doc["rev"],
            epoch=self.cache["epoch"] if new else doc.get("epoch", self.cache["epoch"]),
            editable=True,
            updated=int(time.time() * 1000),
            edit=uuid4().hex,
        )
        with self.connect() as c:
            c.execute("begin immediate")
            old = c.execute("select value from reader where id=?", (key,)).fetchone()
            if (
                json.loads(self.key.decrypt(old[0]))["edit"] if old else None
            ) != doc.get("edit") and not new:
                raise ValueError("另一窗口已更新此草稿，请另存副本")
            self.write(c, key, row)
        self.pending[key] = row
        return row

    def finish(self, row, saved=None):
        with self.connect() as c:
            c.execute("begin immediate")
            old = c.execute(
                "select value from reader where id=?", (row["id"],)
            ).fetchone()
            if not old or json.loads(self.key.decrypt(old[0]))["edit"] != row["edit"]:
                raise ValueError("本机草稿又有改动，已保留")
            if saved:
                cached = {
                    **self.cache,
                    "draft": [
                        dict(saved, editable=True),
                        *[x for x in self.cache["draft"] if x["id"] != row["id"]],
                    ],
                }
                self.write(c, "snapshot", cached)
            c.execute("delete from reader where id=?", (row["id"],))
        if saved:
            self.cache = cached
        self.pending.pop(row["id"], None)


def pull(profile, code=""):
    profile = dict(profile)
    if code:
        try:
            pair = request(
                profile["url"],
                "devices/pair",
                code,
                {"name": "Windows 桌面阅读器"},
                "POST",
            )
        except PermissionError as exc:
            raise ValueError("配对失败，请核对配对码") from exc
        profile["token"] = pair["token"]
    snapshot = request(profile["url"], "desktop/snapshot", profile["token"])
    profile["revoked"] = False
    return profile, snapshot


def upload(profile, row):
    return request(
        profile["url"], "desktop/drafts/" + row["id"], profile["token"], row, "PUT"
    )
