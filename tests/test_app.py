import hashlib
import io
import json
import smtplib
import zipfile
from email.message import EmailMessage

import pytest
from fastapi.testclient import TestClient

from server import mail, main, store


@pytest.fixture()
def client(monkeypatch):
    import tempfile
    from pathlib import Path

    tmp = tempfile.TemporaryDirectory()
    tmp_path = Path(tmp.name)
    monkeypatch.setattr(store, "DATA", tmp_path)
    monkeypatch.setenv("NAS_NO_WORKER", "1")
    monkeypatch.delenv("NAS_TOKEN", raising=False)
    with TestClient(main.app, base_url="http://testserver/api/v1/") as c:
        yield c
    tmp.cleanup()


def workspace(c):
    return c.get("workspace").json()


def draft(c, account="local"):
    d = {
        "to": "one@example.org",
        "bcc": "two@example.org",
        "subject": "测试标题",
        "body": "核对正文",
        "account": account,
        "files": [],
    }
    r = c.put("records/draft/d1", json=d)
    assert r.status_code == 200
    return {"id": "d1", "rev": r.json()["rev"], "confirmed": True}


def due():
    with store.db(True) as c:
        c.execute("update deliveries set due=0")


def test_cancel_idempotency(client):
    d = draft(client)
    a = client.post("send-intents", json=d).json()
    assert client.post("send-intents", json=d).json() == a
    assert client.put("records/draft/d1", json=d).status_code == 409
    draft2 = client.post("send-intents/" + a["id"] + "/cancel", json={}).json()
    due()
    mail.deliver()
    assert not [m for m in workspace(client)["mail"] if m["box"] == "sent"]
    client.post("send-intents", json=dict(d, rev=draft2["rev"]))
    due()
    mail.deliver()
    w = workspace(client)
    assert len([m for m in w["mail"] if m["box"] == "sent"]) == 1 and not w["draft"]
    assert client.put("records/draft/d1", json=d).status_code == 412


@pytest.mark.parametrize("mode", ["unknown", "failed", "partial", "accepted"])
def test_smtp(client, monkeypatch, mode):
    calls = []

    class Server:
        def send_message(self, msg, from_addr, to_addrs):
            calls.append((msg, from_addr, to_addrs))
            if mode == "unknown":
                raise smtplib.SMTPServerDisconnected()
            if mode == "failed":
                raise smtplib.SMTPDataError(554, b"bad")
            return {"one@example.org": (500, b"bad")} if mode == "partial" else {}

        def close(self):
            pass

    with store.db(True) as c:
        store.save(
            c,
            "account",
            {"id": "second", "address": "me@studio.example", "canSend": True},
        )
    monkeypatch.setattr(mail, "smtp", lambda a, p: Server())
    d = draft(client, "second")
    client.post("send-intents", json=d)
    due()
    mail.deliver()
    store.init()
    client.post("send-intents", json=d)
    mail.deliver()
    assert len(calls) == 1
    msg, sender, to = calls[0]
    assert (
        sender == "me@studio.example" and "two@example.org" in to and "Bcc" not in msg
    )
    row = workspace(client)["deliveries"][0]
    assert row["state"] == mode
    assert row["messageId"] == msg["Message-ID"]
    if mode == "partial":
        retry = next(x for x in workspace(client)["draft"] if x["id"] == row["retryId"])
        assert retry["to"] == "one@example.org" and retry["bcc"] == ""
        changed = client.put(
            "records/draft/" + retry["id"], json=dict(retry, cc="TWO@example.org")
        ).json()
        assert (
            client.post("send-intents", json=dict(changed, confirmed=True)).status_code
            == 409
        )
    if mode == "unknown":
        assert (
            client.post(
                "send-intents/" + row["id"] + "/review", json={"sent": False}
            ).status_code
            == 200
        )
        assert workspace(client)["draft"][0]["locked"] is None
        mail.deliver()
        assert len(calls) == 1


def test_eml_attachments_export(client):
    msg = EmailMessage()
    msg["From"] = "测试 <user@example.org>"
    msg["Subject"] = "差旅报销"
    msg.set_content("离线检索验证")
    for i in [1, 2]:
        msg.add_attachment(
            b"abc", maintype="application", subtype="pdf", filename="发票.pdf"
        )
    raw = msg.as_bytes()

    def submit():
        return client.post("import", files={"file": ("a.eml", raw)}).json()

    m = submit()
    assert submit()["id"] == m["id"]
    assert client.get("search", params={"q": "离线检索"}).json()[0]["id"] == m["id"]
    data = client.post("exports", json={"ids": [m["id"]]}).content
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert len(manifest) == 3
        assert z.read(manifest[0]["path"]) == raw
        for line in manifest:
            assert hashlib.sha256(z.read(line["path"])).hexdigest() == line["sha256"]


def test_ics(client):
    for seq in [1, 3, 2, 3, 4]:
        method = "CANCEL" if seq == 4 else "REQUEST"
        msg = EmailMessage()
        msg["From"] = "organizer@example.org"
        msg.set_content("邀请")
        body = f"""BEGIN:VCALENDAR
VERSION:2.0
METHOD:{method}
BEGIN:VEVENT
UID:test
ORGANIZER:mailto:organizer@example.org
SEQUENCE:{seq}
DTSTART:2027010{seq}T110000Z
SUMMARY:第{seq}版
END:VEVENT
END:VCALENDAR"""
        msg.add_attachment(
            body.encode(), maintype="text", subtype="calendar", filename="e.ics"
        )
        client.post("import", files={"file": ("a.eml", msg.as_bytes())})
        events = [e for e in workspace(client)["event"] if "seq" in e]
        assert len(events) == 1
        e = events[0]
        assert e["seq"] == (3 if seq == 2 else seq) and e["cancelled"] == (seq == 4)


def test_conflict_atomic(client):
    m, n = workspace(client)["mail"][:2]
    client.put("records/mail/" + n["id"], json=dict(n, note="新备注"))
    assert (
        client.post(
            "batch", json={"items": [dict(x, box="trash") for x in [m, n]]}
        ).status_code
        == 412
    )
    assert all(x["box"] == "inbox" for x in workspace(client)["mail"])
    e = workspace(client)["event"][0]
    assert client.put("records/event/other", json=dict(e, rev=0)).status_code == 409
    assert (
        client.put(
            "records/event/other", json=dict(e, rev=0, allowConflict=True)
        ).status_code
        == 200
    )


def test_model(client, monkeypatch):
    from server import models

    monkeypatch.setattr(models, "probe", lambda cfg, key: None)
    cfg = {
        "url": "https://cloud.example/v1",
        "key": "test-value",
        "model": "tiny",
        "limit": 1,
    }
    res = client.post("models/cloudModel", json=cfg)
    assert "test-value" not in res.text
    calls = []

    def mock(cfg, key, instr, text):
        calls.append(text)
        return "ok"

    monkeypatch.setattr(models, "model_call", mock)
    m = workspace(client)["mail"][0]
    m = client.put("records/mail/" + m["id"], json=dict(m, note="PRIVATE")).json()
    task = {
        "id": m["id"],
        "rev": m["rev"],
        "action": "reply",
        "slot": "cloudModel",
        "modelRev": 1,
        "policyRev": 1,
    }
    assert client.post("agent", json=task).status_code == 403
    a = workspace(client)["account"][0]
    client.put("records/account/local", json=dict(a, routes={"reply": "cloudModel"}))
    assert client.post("agent", json=dict(task, action="translate")).status_code == 403
    assert client.post("agent", json=task).status_code == 200
    assert client.post("agent", json=task).status_code == 429
    assert len(calls) == 1 and "PRIVATE" not in calls[0]
    client.post(
        "models/cloudModel", json=dict(cfg, rev=1, key="", url="https://other.example")
    )
    assert workspace(client)["account"][0]["routes"]["reply"] == "off"
    assert not workspace(client)["model"][0]["hasKey"]


def test_sync_uid_change(client, monkeypatch):
    state = {"gen": b"1", "count": 0}

    class Inbox:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def select(self, name, readonly):
            return "OK", []

        def response(self, name):
            return "OK", [state["gen"]]

        def uid(self, cmd, *args):
            if cmd == "search":
                return "OK", [b"1 2"]
            state["count"] += 1
            if args[0] == "1" and state["count"] == 2:
                raise TimeoutError()
            return "OK", [
                (
                    b"FLAGS ()",
                    b"From: a@example.com\r\nSubject: "
                    + args[0].encode()
                    + b"\r\n\r\ncontent",
                )
            ]

    with store.db(True) as c:
        store.save(
            c,
            "account",
            {"id": "second", "address": "me@studio.example", "canSend": True},
        )
    monkeypatch.setattr(mail, "imap", lambda a, p: Inbox())
    mail.sync("second")
    assert workspace(client)["total"] == 4
    mail.sync("second")
    mail.sync("second")
    assert state["count"] == 3
    state["gen"] = b"2"
    mail.sync("second")
    assert workspace(client)["total"] == 5 and state["count"] == 5


def test_backup(client, monkeypatch):
    from server.backup import copy_db

    client.post("send-intents", json=draft(client))
    with store.db(True) as c:
        c.execute("insert into devices values ('old','phone','proof',1,1)")
    src = store.DATA
    copy_db(src, src / "snapshot")
    copy_db(src / "snapshot", src / "restored", True)
    monkeypatch.setattr(store, "DATA", src / "restored")
    with store.db() as c:
        assert c.execute("select count(*) from devices").fetchone()[0] == 0
    due()
    mail.deliver()
    assert workspace(client)["deliveries"][0]["state"] == "unknown"


def test_pairing(client, monkeypatch):
    monkeypatch.setenv("NAS_TOKEN", "sample-only")
    assert client.get("workspace").status_code == 401
    assert (
        client.get(
            "workspace", headers={"Authorization": "Bearer sample-only"}
        ).status_code
        == 200
    )


def test_thread_guard(client):
    def receive(address, price, parent=None):
        msg = EmailMessage()
        msg["From"] = "a@example.org"
        msg["Subject"] = "合同"
        msg["Message-ID"] = "<" + address + "@example.org>"
        msg["To"] = "Owner <me@nas.example>,cc@example.org"
        msg["Reply-To"] = "replies@example.org"
        if parent:
            msg["In-Reply-To"] = "<" + parent + "@example.org>"
        msg.set_content(str(price) + "元")
        return client.post("import", files={"file": ("a.eml", msg.as_bytes())}).json()

    src = receive("v1", 100)
    ctx = lambda: client.get("mail/" + src["id"] + "/thread").json()
    assert src["replyTo"] == ["replies@example.org"]
    d = {
        "account": "local",
        "source": src["id"],
        "sourceRev": src["rev"],
        "to": "a@example.org",
        "body": "OK",
        "contextVersion": ctx()["version"],
    }
    d = client.put("records/draft/quote", json=d).json()
    receive("v2", 110, "v1")
    response = client.post("send-intents", json=dict(d, confirmed=True))
    assert response.status_code == 409
    d = client.put(
        "records/draft/quote", json=dict(d, contextVersion=ctx()["version"])
    ).json()
    assert client.post("send-intents", json=dict(d, confirmed=True)).status_code == 200
    receive("v3", 120, "v2")
    due()
    mail.deliver()
    assert len(ctx()["items"]) == 3
    assert workspace(client)["deliveries"][0]["state"] == "cancelled"
    assert not workspace(client)["draft"][0]["locked"]


def test_paging_and_filter(client):
    with store.db(True) as c:
        for i in range(225):
            store.save(
                c,
                "mail",
                {
                    "subject": "测试分页",
                    "account": "local",
                    "box": "archive" if i < 2 else "inbox",
                    "date": i,
                    "seen": i % 2 == 0,
                    "files": [],
                },
            )

    def query(**params):
        return client.get("search", params=dict(page="true", q="分页", **params)).json()

    assert query(box="archive")["total"] == 2
    assert query(box="archive", unread=True)["total"] == 1
    assert query(after=100, before=200)["total"] == 100
    assert len(query(cursor=200)["items"]) == 25


def test_manage(client, monkeypatch):
    with store.db(True) as c:
        a = store.save(
            c,
            "account",
            {"id": "second", "address": "me@studio.example", "canSend": True},
        )
        store.secret(c, "second", "sample-only")
    d = draft(client, "second")
    client.post("send-intents", json=d)
    response = client.post(
        "accounts/second/manage", json={"action": "disable", "rev": a["rev"]}
    )
    assert response.json()["disabled"]
    assert workspace(client)["deliveries"][0]["state"] == "cancelled"
    with store.db() as c:
        assert not store.secret(c, "second")
    assert not workspace(client)["draft"][0]["locked"]


def test_folder_sync(client, monkeypatch):
    from server.folders import discover

    class Box:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            pass

        def list(self):
            return "OK", [b'(\\Sent) "/" "Sent Mail"', b'(\\Noselect) "/" "Other"']

        def select(self, name, readonly):
            assert readonly
            self.name = name
            return "OK", []

        def response(self, name):
            return "OK", [b"1"]

        def uid(self, cmd, *args):
            if cmd == "search":
                return "OK", [b"1"]
            return "OK", [
                (
                    b"",
                    b"From: a@example.com\r\nSubject: "
                    + self.name.encode()
                    + b"\r\n\r\ncontent",
                )
            ]

    catalog = discover(Box())
    assert len(catalog) == 2 and catalog[1]["role"] == "sent"
    with store.db(True) as c:
        a = store.save(
            c,
            "account",
            {"id": "second", "address": "me@studio.example", "catalog": catalog},
        )
    monkeypatch.setattr(mail, "imap", lambda a, p: Box())
    data = {
        "action": "mapping",
        "mapping": {"inbox": "INBOX", "sent": "Sent Mail"},
        "rev": a["rev"],
    }
    assert client.post("accounts/second/manage", json=data).status_code == 200
    mail.sync("second")
    assert sorted(
        x["box"] for x in workspace(client)["mail"] if x["account"] == "second"
    ) == ["inbox", "sent"]


def test_chunk_resume_and_corruption(client):
    from server.transfers import BLOCK, digest

    parts = [b"a" * BLOCK, b"b" * BLOCK, b"c"]
    raw = b"".join(parts)
    info = {
        "hash": digest(raw),
        "parts": list(map(digest, parts)),
        "size": len(raw),
        "name": "续传.bin",
    }

    def missing():
        return client.post("uploads/prepare", json=info).json()["missing"]

    def put(i, data):
        return client.put(
            "uploads/" + info["hash"] + "/parts/" + str(i),
            params={"checksum": info["parts"][i]},
            files={"file": ("part", data)},
        )

    assert missing() == [0, 1, 2]
    assert put(0, parts[0]).is_success
    assert put(1, b"corrupt").status_code == 422
    assert put(2, parts[2]).is_success
    assert client.post("uploads/complete", json=info).status_code == 409
    assert client.get("files/" + info["hash"]).status_code == 404
    store.init()
    assert missing() == [1]
    assert put(1, parts[1]).is_success
    with store.db(True) as c:
        c.execute("update partial_files set content=? where idx=0", (b"bad",))
    assert missing() == [0]
    assert put(0, parts[0]).is_success
    for _ in range(2):
        ref = client.post("uploads/complete", json=info).json()
        assert ref["size"] == len(raw)
    assert missing() == []
    path = "files/" + info["hash"]
    assert client.get(path + "/manifest").json()["parts"] == info["parts"]
    assert client.get(path + "/parts/3").status_code == 416
    assert (
        b"".join(client.get(path + "/parts/" + str(i)).content for i in range(3)) == raw
    )


def test_model_live_contract(client, monkeypatch):
    from httpx import Request, Response

    from server import models

    calls = []

    def provider(url, **kwargs):
        prompt = kwargs["json"]["messages"][1]["content"]
        calls.append(prompt)
        mid = kwargs["json"]["model"]
        text = (
            "bad"
            if mid == "invalid"
            else ('{"number":37}' if "编号：37" in prompt else "示例结果")
        )
        return Response(
            401 if mid == "unauthorized" else 200,
            request=Request("POST", url),
            json={"choices": [{"message": {"content": text}}]},
        )

    monkeypatch.setattr(models.httpx, "post", provider)
    path = "models/localModel"
    cfg = {
        "url": "http://localhost:9000/v1",
        "key": "controlled-value",
        "model": "valid",
        "limit": 3,
    }
    assert client.post(path, json=cfg).is_success
    assert len(calls) == 1 and "编号：37" in calls[0]
    for bad in ["invalid", "unauthorized"]:
        assert client.post(path, json=dict(cfg, rev=1, model=bad)).status_code == 502
        assert workspace(client)["model"][0]["rev"] == 1
    acc = workspace(client)["account"][0]
    authorized = client.put(
        "records/account/local", json=dict(acc, routes={"reply": "localModel"})
    ).json()
    m = next(
        x
        for x in workspace(client)["mail"]
        if any(f["name"].endswith(".csv") for f in x["files"])
    )
    ref = m["files"][0]["hash"]
    req = {
        "id": m["id"],
        "rev": m["rev"],
        "slot": "localModel",
        "modelRev": 1,
        "policyRev": 1,
        "action": "reply",
        "attachments": [ref],
    }
    assert client.post("agent", json=req).status_code == 403
    client.put("records/account/local", json=dict(authorized, allowText=True))
    assert client.post("agent", json=req).status_code == 409
    req.update(policyRev=2)
    assert (
        client.post("agent", json=dict(req, attachments=[m["raw"]])).status_code == 403
    )
    assert client.post("agent", json=req).is_success
    assert "项目,金额" in calls[-1]
    model = workspace(client)["model"][0]
    assert model["used"] == 1 and model["meter"][0]["attachments"] == 1
    assert model["meter"][0]["output_chars"] == 4
    assert client.post(path, json=dict(model, limit=0)).is_success
    assert client.post("agent", json=dict(req, modelRev=2)).status_code == 429
    assert client.post(path, json={"rev": 2, "remove": True}).is_success
    assert not workspace(client)["model"]
    assert workspace(client)["account"][0]["routes"]["reply"] == "off"
    with store.db() as c:
        assert not store.secret(c, "localModel")
    assert client.post(path, json=dict(cfg, rev=1)).status_code == 412
    assert client.post(path, json=dict(cfg, rev=3)).is_success
    assert workspace(client)["model"][0]["used"] == 1


def test_inflight_revocation_and_quota(client, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from server import models

    gate = threading.Event()
    entered = threading.Event()

    def fake(*args):
        entered.set()
        assert gate.wait(5)
        return "stale"

    monkeypatch.setattr(models, "model_call", fake)
    monkeypatch.setattr(models, "probe", lambda *args: None)
    assert client.post(
        "models/localModel",
        json={"url": "http://localhost/v1", "model": "sample", "limit": 1},
    ).is_success
    a = workspace(client)["account"][0]
    a = client.put(
        "records/account/local", json=dict(a, routes={"reply": "localModel"})
    ).json()
    m = workspace(client)["mail"][0]
    data = {
        "id": m["id"],
        "rev": m["rev"],
        "slot": "localModel",
        "modelRev": 1,
        "policyRev": 1,
        "action": "reply",
    }
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(client.post, "agent", json=data)
        try:
            assert entered.wait(4)
            assert client.post("agent", json=data).status_code == 429
            assert client.put(
                "records/account/local", json=dict(a, routes={})
            ).is_success
        finally:
            gate.set()
        result = pending.result()
        assert result.status_code == 409 and "stale" not in result.text
    assert workspace(client)["model"][0]["used"] == 1


def test_delta_cursor_and_receipts(client):
    base = workspace(client)

    def delta():
        return client.get(
            "workspace", params={"since": base["checkpoint"], "epoch": base["epoch"]}
        ).json()

    assert delta()["delta"] and not delta()["mail"]
    mail = base["mail"][0]
    change = {
        "id": mail["id"],
        "op": "star01",
        "kind": "mail",
        "action": "edit",
        "epoch": base["epoch"],
        "base": {"star": mail["star"]},
        "patch": {"star": not mail["star"]},
    }

    def send(op):
        return client.post("operations", json={"items": [op]}).json()["results"][0]

    first = send(change)
    assert first["state"] == "applied"
    assert send(change) == first
    assert send(dict(change, patch={"seen": True}))["state"] == "conflict"
    diff = delta()
    assert len(diff["mail"]) == 1 and diff["mail"][0]["rev"] == mail["rev"] + 1
    assert diff["mailOrder"] == [x["id"] for x in base["mail"]]
    assert not client.get(
        "workspace", params={"since": 999999, "epoch": base["epoch"]}
    ).json()["delta"]
    assert (
        send(dict(change, op="illegal", patch={"body": "changed"}))["state"]
        == "conflict"
    )
    assert send(dict(change, op="illegal2", kind="draft"))["state"] == "conflict"


def test_offline_three_way_merge(client):
    base = workspace(client)
    m = base["mail"][0]
    client.put("records/mail/" + m["id"], json=dict(m, box="archive", note="server"))
    change = {
        "id": m["id"],
        "op": "seen01",
        "kind": "mail",
        "action": "edit",
        "epoch": base["epoch"],
        "base": {"seen": m["seen"]},
        "patch": {"seen": True},
    }
    conflict = dict(change, op="note01", base={"note": None}, patch={"note": "phone"})
    another = dict(
        change,
        op="new",
        kind="task",
        id="localtask",
        action="create",
        base={},
        patch={"title": "offline", "done": False},
    )
    ops = [change, conflict, dict(change, op="later"), another]
    report = client.post("operations", json={"items": ops}).json()["results"]
    assert [r["state"] for r in report] == ["applied", "conflict", "applied"]
    assert report[1]["remote"]["note"] == "server"
    assert (
        client.post("operations", json={"items": [another]}).json()["results"][0]
        == report[2]
    )
    remote = next(x for x in workspace(client)["mail"] if x["id"] == m["id"])
    assert remote["box"] == "archive" and remote["note"] == "server" and remote["seen"]
    assert sum(t["title"] == "offline" for t in workspace(client)["task"]) == 1
    retry = dict(
        conflict,
        op="resolve01",
        base=report[1]["remote"],
        patch={"note": "server + phone"},
    )
    assert (
        client.post("operations", json={"items": [retry]}).json()["results"][0]["state"]
        == "applied"
    )
    assert client.get("mail/" + m["id"]).json()["note"] == "server + phone"


def test_deleted_offline_and_restore_generation(client, monkeypatch):
    from server.backup import copy_db

    base = workspace(client)
    t = base["task"][0]
    client.put("records/task/" + t["id"], json=dict(t, delete=True))
    edit = {
        "epoch": base["epoch"],
        "id": t["id"],
        "op": "late",
        "kind": "task",
        "action": "edit",
        "base": {"title": t["title"]},
        "patch": {"title": "local"},
    }

    def send(op):
        return client.post("operations", json={"items": [op]}).json()["results"][0]

    assert send(edit)["remote"] is None
    root = store.DATA
    copy_db(root, root / "snap")
    copy_db(root / "snap", root / "recovery", True)
    monkeypatch.setattr(store, "DATA", root / "recovery")
    assert workspace(client)["epoch"] != base["epoch"]
    op = dict(edit, id="task4", action="create", base={})
    assert send(op)["state"] == "conflict"
    assert not workspace(client)["task"]
    assert (
        send(dict(op, epoch=workspace(client)["epoch"], op="reviewed"))["state"]
        == "applied"
    )


def invite(
    c,
    detail,
    seq=1,
    method="REQUEST",
    uid="series@example.org",
    organizer="host@example.org",
):
    msg = EmailMessage()
    msg["From"] = "host@example.org"
    msg["Subject"] = "Design review"
    msg.set_content("Discussion")
    body = f"""BEGIN:VCALENDAR
VERSION:2.0
METHOD:{method}
BEGIN:VEVENT
UID:{uid}
ORGANIZER:mailto:{organizer}
ATTENDEE;RSVP=TRUE:mailto:me@nas.example
SEQUENCE:{seq}
SUMMARY:Design review
{detail}
END:VEVENT
END:VCALENDAR"""
    msg.add_attachment(
        body.encode(), maintype="text", subtype="calendar", filename="invite.ics"
    )
    assert c.post("import", files={"file": ("a.eml", msg.as_bytes())}).is_success
    return sorted(
        [
            e
            for e in workspace(c)["event"]
            if e.get("calUid") == uid and not e["cancelled"]
        ],
        key=lambda e: e["start"],
    )


SERIES = """DTSTART;TZID=America/New_York:20270307T090000
DTEND;TZID=America/New_York:20270307T100000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=America/New_York:20270328T090000"""


def test_series_dst_and_exceptions(client):
    rows = invite(client, SERIES)
    assert len(rows) == 3
    assert rows[1]["start"] - rows[0]["start"] == 167 * 3600000
    assert all(x["origin"].endswith("09:00") for x in rows)
    move = """RECURRENCE-ID;TZID=America/New_York:20270314T090000
DTSTART;TZID=America/New_York:20270314T113000"""
    changed = invite(client, move, 3)
    assert [x["id"] for x in rows] == [x["id"] for x in changed]
    assert changed[1]["start"] == rows[1]["start"] + 9000000
    assert changed[1]["previousStart"] == rows[1]["start"]
    assert changed[0] == rows[0] and changed[2] == rows[2]
    after = invite(client, "RECURRENCE-ID:20270321T130000Z", 4, "CANCEL")
    assert len(after) == 2
    assert invite(client, SERIES, 2)[1]["seq"] == 3
    assert not invite(client, "STATUS:CANCELLED", 5, "CANCEL")
    assert not invite(client, move, 4)


def test_all_day_and_wrong_sender(client):
    detail = "DTSTART;VALUE=DATE:20270301\nDTEND;VALUE=DATE:20270304"
    assert not invite(client, detail, organizer="different@example.org")
    [event] = invite(client, detail)
    assert (
        event["allDay"]
        and event["startDay"] == "2027-03-01"
        and event["endDay"] == "2027-03-04"
    )


def test_calendar_answer(client):
    from icalendar import Calendar

    row = invite(client, SERIES)[1]
    path = "events/" + row["id"] + "/respond"
    req = {"answer": "TENTATIVE", "rev": row["rev"]}
    r = client.post(path, json=req)
    assert r.json()["attendance"] == "TENTATIVE" and not workspace(client)["deliveries"]
    req.update(
        {
            "rev": r.json()["rev"],
            "notify": True,
            "to": "host@example.org",
            "from": "me@nas.example",
        }
    )
    assert client.post(path, json=req).status_code == 400
    req["confirmed"] = True
    assert client.post(path, json=dict(req, to="wrong@example.org")).status_code == 409
    pending = client.post(path, json=req).json()
    assert client.post(path, json=req).status_code == 409
    assert client.post("send-intents/" + pending["id"] + "/cancel", json={}).is_success
    assert not workspace(client)["draft"]
    assert client.post(path, json=req).is_success
    due()
    mail.deliver()
    w = workspace(client)
    sent = next(m for m in w["mail"] if m["box"] == "sent")
    payload = client.get("files/" + sent["files"][0]["hash"]).content
    cal = Calendar.from_ical(payload)
    assert cal["method"] == "REPLY"
    reply = cal.walk("VEVENT")[0]
    assert reply["attendee"].params["PARTSTAT"] == "TENTATIVE"
    assert reply.decoded("recurrence-id").timestamp() * 1000 == row["start"]
    assert (
        next(e for e in w["event"] if e["id"] == row["id"])["answered"] == "TENTATIVE"
    )


def test_schedule_change_cancels_pending_reply(client):
    e = invite(client, SERIES)[0]
    data = {
        "rev": e["rev"],
        "answer": "ACCEPTED",
        "confirmed": True,
        "notify": True,
        "to": "host@example.org",
        "from": "me@nas.example",
    }
    assert client.post("events/" + e["id"] + "/respond", json=data).is_success
    invite(client, "STATUS:CANCELLED", 2, "CANCEL")
    due()
    mail.deliver()
    w = workspace(client)
    assert w["deliveries"][0]["state"] == "cancelled"
    assert not w["draft"] and not any(m["box"] == "sent" for m in w["mail"])


def test_upgrade_legacy_invitation(client):
    from icalendar import vText

    rows = invite(client, SERIES)
    key = str(("local", "host@example.org", vText("series@example.org"), ""))
    legacy = "ics" + hashlib.sha256(key.encode()).hexdigest()
    with store.db(True) as c:
        c.execute("pragma user_version=4")
        c.execute(
            "delete from records where kind='series' or json_extract(doc,'$.calUid') is not null"
        )
        store.save(
            c,
            "event",
            {
                "id": legacy,
                "seq": 1,
                "account": "local",
                "offset": 30,
                "source": rows[0]["source"],
                "cancelled": False,
            },
        )
    store.init()
    store.init()
    upgraded = [e for e in workspace(client)["event"] if "seq" in e]
    assert len(upgraded) == 3 and all(
        e.get("calUid") and e["offset"] == 30 for e in upgraded
    )
    assert not workspace(client)["deliveries"]


def test_personal_series_atomic_conflict_and_single_change(client):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    start = int(
        datetime(2030, 3, 3, 10, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000
    )
    cfg = {
        "title": "Weekly",
        "timezone": "America/New_York",
        "start": start,
        "end": start + 3600000,
        "repeat": "week",
        "count": 4,
        "offset": 15,
    }
    assert client.put("records/event/weekly", json=cfg).is_success
    assert (
        client.put(
            "records/event/second",
            json=dict(
                cfg, start=start - 7 * 86400000, end=start - 7 * 86400000 + 3600000
            ),
        ).status_code
        == 409
    )
    rows = sorted(
        [e for e in workspace(client)["event"] if e.get("personalSeries")],
        key=lambda e: e["index"],
    )
    assert len(rows) == 4 and rows[1]["start"] - rows[0]["start"] == 167 * 3600000
    assert client.put(
        "records/event/" + rows[1]["id"], json=dict(rows[1], title="Changed")
    ).is_success
    assert client.put(
        "records/event/" + rows[3]["id"], json=dict(rows[3], delete=True)
    ).is_success
    assert sorted(
        e["title"] for e in workspace(client)["event"] if e.get("personalSeries")
    ) == ["Changed", "Weekly", "Weekly"]


def add(c, subject, content):
    msg = EmailMessage()
    msg["From"] = "王经理 <wang@example.org>"
    msg["Subject"] = subject
    msg.set_content(content)
    return c.post("import", files={"file": ("test.eml", msg.as_bytes())}).json()


def plan(c):
    return c.post("agent/plans", json={"action": "archive_subscriptions"}).json()


def approve(c, p, **kwargs):
    data = {
        "approve": True,
        "selected": [x["id"] for x in p["targets"]],
        "digest": p["digest"],
    }
    return c.post("agent/plans/" + p["id"] + "/confirm", json={**data, **kwargs})


def test_preview_protection(client):
    one = add(client, "本月订阅", "天气预报")
    add(client, "订阅 · 航班变更", "航班推迟到周五")
    star = add(client, "订阅星标", "测试")
    task = add(client, "订阅待处理", "测试")
    client.put("records/mail/" + star["id"], json=dict(star, star=True))
    client.put(
        "records/task/task1",
        json={"title": "跟进", "source": task["id"], "done": False},
    )
    p = plan(client)
    assert len(p["targets"]) == 1 and p["targets"][0]["id"] == one["id"]
    assert len(p["excluded"]) == 3
    assert approve(client, p, approve=False).status_code == 400
    assert approve(client, p, selected=[star["id"]]).status_code == 409
    assert approve(client, p, digest="invalid").status_code == 409
    assert client.post("agent/plans/" + p["id"] + "/cancel", json={}).is_success
    assert approve(client, p).status_code == 410
    assert not client.get("agent/history").json()
    assert all(m["box"] == "inbox" for m in workspace(client)["mail"])


def test_frozen_plan_and_undo(client):
    a = add(client, "订阅 A", "折扣")
    b = add(client, "订阅 B", "预告")
    stale = plan(client)
    client.put("records/mail/" + a["id"], json=dict(a, seen=True))
    assert approve(client, stale).status_code == 409
    assert all(m["box"] == "inbox" for m in workspace(client)["mail"])
    p = plan(client)
    extra = add(client, "订阅 C", "预告")
    first = approve(client, p).json()
    assert len(first["items"]) == 2 and approve(client, p).json() == first
    assert client.get("mail/" + extra["id"]).json()["box"] == "inbox"
    edited = client.get("mail/" + a["id"]).json()
    client.put("records/mail/" + a["id"], json=dict(edited, note="do not overwrite"))
    path = "agent/plans/" + p["id"] + "/undo"
    result = client.post(path, json={}).json()
    assert result == client.post(path, json={}).json()
    assert sorted(x["outcome"] for x in result["items"]) == ["已变化，跳过", "已恢复"]
    assert client.get("mail/" + b["id"]).json()["box"] == "inbox"
    assert client.get("mail/" + a["id"]).json()["note"] == "do not overwrite"


def test_expiry_and_task_added_after_preview(client):
    a = add(client, "Newsletter", "hello")
    p = plan(client)
    client.put("records/task/task2", json={"title": "跟进", "source": a["id"]})
    assert approve(client, p).status_code == 409
    with store.db(True) as c:
        c.execute("update agent_plans set expires=0")
    assert approve(client, p).status_code == 410


def test_money_review(client):
    def report():
        return client.post("invoices", json={}).json()

    assert report()["totals"] == {}  # Sample receipts must never inflate real expenses.
    add(client, "住宿发票", "发票号码：CN10001 订单号 AB980\n实付：CNY 1,200.20")
    add(client, "转发住宿发票", "发票号码：CN10001 订单号 AB980\n实付：CNY 1,200.20")
    add(client, "Invoice #US001", "Total paid: USD 39.90")
    add(client, "部分退款", "订单号 AB980\n退款：30.10 元")
    add(client, "补充发票", "请查看 PDF 20261216")
    result = report()
    assert result["totals"] == {"CNY": "1170.10", "USD": "39.90"}
    duplicate = next(x for x in result["rows"] if x["reason"] == "疑似重复")
    assert duplicate["invoice"] == "CN10001" and duplicate["order"] == "AB980"
    assert any(not x["amount"] and not x["included"] for x in result["rows"])
    url = "invoices/" + duplicate["mid"] + "/" + str(duplicate["index"])
    assert client.put(
        url, json=dict(duplicate, choice="include", amount="15.02")
    ).is_success
    assert client.put(url, json=duplicate).status_code == 412
    assert report()["totals"]["CNY"] == "1185.12"
    assert client.put(url, json=dict(duplicate, rev=1, reset=True)).is_success
    assert report()["totals"] == result["totals"]


def test_sender_file_date(client):
    msg = EmailMessage()
    msg["From"] = "王经理 <wang@example.org>"
    msg["Subject"] = "供应商报价单"
    msg.set_content("报价已更新")
    msg.add_attachment(
        b"abc", maintype="application", subtype="pdf", filename="报价单.pdf"
    )
    m = client.post("import", files={"file": ("q.eml", msg.as_bytes())}).json()
    query = {
        "sender": "王经理",
        "keywords": "报价单",
        "ext": "pdf",
        "after": m["date"] - 1,
    }
    assert client.post("agent/lookup", json=query).json()["items"][0]["id"] == m["id"]
    assert not client.post("agent/lookup", json=dict(query, before=m["date"])).json()[
        "items"
    ]


def test_invoice_number_stays_on_its_line(client):
    from pathlib import Path

    raw = (
        Path(__file__).resolve().parents[1] / "examples" / "agent" / "example-6.eml"
    ).read_bytes()
    m = client.post("import", files={"file": ("invoice.eml", raw)}).json()
    report = client.post("invoices", json={}).json()
    record = next(x for x in report["rows"] if x["mid"] == m["id"])
    assert (
        record["invoice"] == "RX9981"
        and record["currency"] == "USD"
        and record["amount"] == "39.90"
    )


def test_devices_and_metrics(client, monkeypatch):
    monkeypatch.setenv("NAS_TOKEN", "owner-test")
    owner = {"Authorization": "Bearer owner-test"}

    def connect(name):
        r = client.post("devices/pair", json={"name": name}, headers=owner)
        assert r.is_success
        return r.json()["id"], {"Authorization": "Bearer " + r.json()["token"]}

    first, a = connect("phone")
    _, b = connect("desktop")
    assert client.get("workspace", headers=a).is_success
    assert (
        client.post("devices/pair", headers=a, json={"name": "other"}).status_code
        == 403
    )
    assert client.delete("devices/" + first, headers=b).is_success
    assert client.get("workspace", headers=a).status_code == 401
    assert client.get("workspace", headers=b).is_success
    result = client.get("ops", headers=b)
    assert (
        result.json()["index"] == 3
        and result.json()["stats"]
        and "owner-test" not in result.text
    )


def test_editor_versions_and_schedule(client):
    a = workspace(client)["account"][0]
    a = client.put(
        "records/account/local",
        json=dict(
            a,
            alias="alias@example.org",
            displayName="My Name",
            replyAddress="response@example.org",
        ),
    ).json()
    d = draft(client)
    revised = dict(
        workspace(client)["draft"][0],
        senderAlias="alias@example.org",
        rich=True,
        signature="Signature",
        body="**Bold** <script>",
        schedule=store.now() + 600000,
    )
    x = client.put("records/draft/d1", json=revised).json()
    assert len(client.get("drafts/d1/versions").json()) == 2
    with store.db() as c:
        msg, _ = mail.message(c, a, x)
        assert msg["Reply-To"] == "response@example.org"
        html = msg.get_body("html").get_content()
        assert (
            "<strong>Bold</strong>" in html
            and "<script>" not in html
            and "Signature" in html
        )
    r = client.post("send-intents", json=dict(d, rev=x["rev"])).json()
    assert r["due"] == x["schedule"]
    mail.deliver()
    assert workspace(client)["deliveries"][0]["state"] == "hold"
    due()
    mail.deliver()
    assert workspace(client)["deliveries"][0]["state"] == "cancelled"


def test_pdf_and_library_bundle(client):
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (90, 70), "blue").save(buf, format="PDF")
    m = EmailMessage()
    m["From"] = "author@example.org"
    m["Subject"] = "PDF sample"
    m.set_content("file")
    m.add_attachment(
        buf.getvalue(), maintype="application", subtype="pdf", filename="test.pdf"
    )
    src = client.post("import", files={"file": ("a.eml", m.as_bytes())}).json()
    result = client.get("library?ext=pdf").json()
    assert len(result["items"]) == 1
    ref = {"mid": src["id"], "hash": src["files"][0]["hash"]}
    assert client.post("library/text", json=ref).json()["pages"] == 1
    assert client.get(
        "library/" + src["id"] + "/" + ref["hash"] + "/page/0"
    ).content.startswith(b"\x89PNG")
    zipdata = client.post("library/bundle", json={"files": [ref]}).content
    assert zipfile.ZipFile(io.BytesIO(zipdata)).read("1-test.pdf") == buf.getvalue()
    assert (
        client.post("library/text", json=dict(ref, hash=src["raw"])).status_code == 404
    )


def test_mbox_pause_and_resume(client):
    data = b"".join(
        b"From user@example.org Fri Dec  1 08:00:00 2023\nFrom: user@example.org\nSubject: #"
        + str(i).encode()
        + b"\n\nDemo content\n\n"
        for i in range(28)
    )

    def scan():
        return client.post("migration/scan", files={"file": ("demo.mbox", data)}).json()

    initial = scan()
    assert initial["total"] == 28 and workspace(client)["total"] == 3
    assert client.post("migration/step", json=initial).json()["cursor"] == 25
    assert scan()["cursor"] == 25
    assert client.post("migration/step", json=initial).json()["cursor"] == 28
    assert workspace(client)["total"] == 31
    assert client.get("migration/files").json()[0]["cursor"] == 28
    assert client.delete("migration/files/" + initial["hash"]).is_success
    assert not client.get("migration/files").json()
    assert client.post("migration/step", json=initial).status_code == 404
    assert scan()["cursor"] == 28 and workspace(client)["total"] == 31


def test_watch_rule_and_protection(client):
    rule = {
        "sender": "wang@example.org",
        "phrase": "",
        "effect": "archive",
        "title": "王经理",
        "enabled": True,
    }
    assert client.post("rules/preview", json=rule).json()["total"] == 0
    assert client.put("records/rule/r01", json=rule).is_success
    a = add(client, "一般信息", "本月报告")
    b = add(client, "航班变更", "明天请确认")
    assert a["box"] == "archive" and b["box"] == "inbox"
    history = client.get("rules/history").json()
    assert len(history) == 1
    assert client.post("rules/undo/" + history[0]["id"]).is_success
    assert client.get("mail/" + a["id"]).json()["box"] == "inbox"
    assert client.put("records/rule/r02", json=dict(rule, effect="watch")).is_success
    add(client, "合同进展", "新版本")
    add(client, "合同进展", "再更新")
    assert sum(t.get("lane") == "watch" for t in workspace(client)["task"]) == 1


def test_scope_and_archive(client):
    m = EmailMessage()
    m["From"] = "a@example.org"
    m["Date"] = "Wed, 18 Sep 2019 01:00:00 +0000"
    m.set_content("Note")
    m.add_attachment(
        b"test", maintype="application", subtype="octet-stream", filename="demo.bin"
    )
    raw = m.as_bytes()
    item = client.post("import", files={"file": ("a.eml", raw)}).json()
    params = {
        "start": 1568764800000,
        "end": 1568851200000,
        "account": "local",
        "box": "inbox",
        "attachments": True,
    }
    addr = "library/archive"
    assert client.post(addr, json=dict(params, box="trash")).json()["count"] == 0
    pre = client.post(addr, json=params).json()
    assert pre["count"] == pre["files"] == 1
    request = dict(params, version=pre["version"])
    with zipfile.ZipFile(io.BytesIO(client.post(addr, json=request).content)) as z:
        entry = json.loads(z.read("manifest.json"))[0]
        assert "note" not in entry and z.read(entry["path"]) == raw
        assert z.read(entry["files"][0]["path"]) == b"test"
    assert client.put(
        "records/mail/" + item["id"], json=dict(item, note="private")
    ).is_success
    assert client.post(addr, json=request).status_code == 409
    assert client.post(addr, json=dict(request, notes=True)).status_code == 409


def test_verified_citations(client, monkeypatch):
    from server import models

    def answer(cfg, key, instructions, body):
        if "编号：37" in body:
            return '{"number":37}'
        assert "不应外发" not in body
        return "[1]「报价三百元」 [2]「报价四百元」 [3]「虚构的原文」"

    monkeypatch.setattr(models, "model_call", answer)
    assert client.post(
        "models/localModel",
        json={"url": "http://localhost:9000/v1", "model": "mock", "limit": 3},
    ).is_success
    acc = workspace(client)["account"][0]
    client.put(
        "records/account/local", json=dict(acc, routes={"summary": "localModel"})
    )
    refs = []
    for msg in ("报价三百元", "报价五百元"):
        m = EmailMessage()
        m.set_content(msg)
        data = client.post("import", files={"file": ("a.eml", m.as_bytes())}).json()
        saved = client.put(
            "records/mail/" + data["id"], json=dict(data, note="不应外发")
        ).json()
        refs.append({"id": saved["id"], "rev": saved["rev"]})
    req = dict(
        **refs[0],
        slot="localModel",
        action="summary",
        modelRev=1,
        policyRev=1,
        question="报价？",
        sources=refs[1:],
    )
    assert client.post("agent", json=dict(req, sources=refs[:1])).status_code == 409
    assert client.post("agent", json=req).json()["evidence"] == [
        {"index": 1, "id": refs[0]["id"], "quote": "报价三百元"}
    ]
    assert workspace(client)["model"][0]["used"] == 1


def test_cancel_worker_race(client):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    d = draft(client)
    before = store.now()
    row = client.post("send-intents", json=d).json()
    assert before + 10000 <= row["due"] <= store.now() + 10000
    due()
    barrier = threading.Barrier(2)

    def deliver():
        barrier.wait()
        mail.deliver()

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(deliver)
        barrier.wait()
        cancelled = client.post("send-intents/" + row["id"] + "/cancel", json={})
        future.result()
    w = workspace(client)
    assert w["deliveries"][0]["state"] == (
        "cancelled" if cancelled.is_success else "accepted"
    )
    assert len([m for m in w["mail"] if m["box"] == "sent"]) == int(
        not cancelled.is_success
    )
    assert (
        client.post("send-intents/" + row["id"] + "/cancel", json={}).status_code == 409
    )


def test_reminder_defaults(client):
    a = workspace(client)["account"][0]
    assert client.put(
        "records/account/local", json=dict(a, reminderOffset=30)
    ).is_success
    rows = invite(client, SERIES)
    assert all(x["offset"] == 30 for x in rows)
    event = rows[1]
    assert client.put(
        "records/event/" + event["id"], json=dict(event, offset=-1)
    ).is_success
    changed = invite(
        client,
        "RECURRENCE-ID;TZID=America/New_York:20270314T090000\nDTSTART;TZID=America/New_York:20270314T113000",
        3,
    )
    assert [x["offset"] for x in changed] == [30, -1, 30]


def test_jobs_resume_undo(client, monkeypatch):
    from server import jobs
    from server.backup import copy_db

    with store.db(True) as c:
        for i in range(410):
            store.save(
                c,
                "mail",
                {
                    "id": "batch" + str(i),
                    "raw": mail.blob(c, b"Subject: Test\n\nBody", "mail.eml")["hash"],
                    "date": i,
                    "account": "local",
                    "box": "inbox",
                    "subject": "批量测试",
                    "sender": "user",
                    "seen": False,
                    "files": [],
                },
            )
    preview = client.post(
        "jobs",
        json={
            "scope": {"q": "批量测试", "box": "inbox", "unread": True},
            "exclude": ["batch0"],
            "action": "archive",
        },
    ).json()
    assert preview["total"] == 409 and preview["excluded"] == 1
    url = "jobs/" + preview["id"]
    with store.db(True) as c:
        m = store.get(c, "batch4")
        store.save(c, "mail", dict(m, star=True))
        store.save(c, "mail", dict(m, id="later", rev=0))
    assert not jobs.step()
    assert client.post(url + "/start").is_success
    assert jobs.step()
    assert client.post(url + "/pause").json()["counts"]["applied"] == 200
    assert not jobs.step()
    assert client.post(url + "/resume").is_success
    src = store.DATA
    copy_db(src, src / "snapshot")
    copy_db(src / "snapshot", src / "restored", True)
    with monkeypatch.context() as mp:
        mp.setattr(store, "DATA", src / "restored")
        assert not jobs.step()
        assert client.post(url + "/resume").status_code == 409
    store.init()
    while jobs.step():
        pass
    assert client.get(url).json()["counts"] == {"applied": 408, "conflict": 1}
    assert client.post(url + "/start").status_code == 409
    with store.db(True) as c:
        assert all(
            store.get(c, k)["box"] == "inbox" for k in ("batch0", "batch4", "later")
        )
        m = store.get(c, "batch1")
        assert m["rev"] == 2
        store.save(c, "mail", dict(m, star=True))
    assert client.post(url + "/undo").is_success
    while jobs.step():
        pass
    assert client.get(url).json()["counts"] == {
        "undone": 407,
        "conflict": 1,
        "undoConflict": 1,
    }


def test_jobs_exports_retry(client, monkeypatch):
    from server import jobs

    preview = client.post(
        "jobs", json={"scope": {"files": True}, "action": "files"}
    ).json()
    url = "jobs/" + preview["id"]
    client.post(url + "/start")
    original = jobs.process

    def fail(c, job, row, *args):
        if row["mid"] == preview["items"][0]["mid"]:
            raise ValueError()
        return original(c, job, row, *args)

    with monkeypatch.context() as mp:
        mp.setattr(jobs, "process", fail)
        jobs.step()
    assert client.get(url).json()["counts"]["failed"] == 1
    assert client.post(url + "/retry").json()["counts"]["pending"] == 1
    jobs.step()
    result = client.get(url).json()
    assert result["counts"]["applied"] == preview["total"]
    with zipfile.ZipFile(io.BytesIO(client.get(url + "/download/1").content)) as z:
        for f in json.loads(z.read("manifest.json")):
            assert hashlib.sha256(z.read(f["path"])).hexdigest() == f["sha256"]
    assert client.post(url + "/undo").status_code == 409


def test_offline_manifest(client):
    w = workspace(client)
    m = next(x for x in w["mail"] if x["files"])
    f = m["files"][0]
    client.put(
        "records/collection/project",
        json={"title": "项目", "members": [m["id"] + "/" + f["hash"]]},
    )
    plan = client.post(
        "offline/plan", json={"mode": "project", "collection": "project"}
    ).json()
    assert [r["id"] for r in plan["mails"]] == [m["id"]] and plan["files"] == [f]
    assert not client.post(
        "offline/plan", json={"mode": "folder", "box": "inbox", "limit": 0}
    ).json()["files"]
    req = {"epoch": plan["epoch"], "refs": plan["mails"]}
    assert client.post("offline/chunk", json=req).json()[0]["body"] == m["body"]
    assert client.post("offline/chunk", json=dict(req, epoch="old")).status_code == 409
    client.put("records/mail/" + m["id"], json=dict(m, note="新备注"))
    assert client.post("offline/chunk", json=req).status_code == 409
    events = invite(client, SERIES)
    weekly = client.post(
        "offline/plan",
        json={
            "mode": "week",
            "after": events[0]["start"],
            "before": events[1]["start"],
            "unanswered": True,
        },
    ).json()
    assert len(weekly["events"]) == len(weekly["mails"]) == 1


def test_weekly_and_expiry(client, monkeypatch):
    from server import rules

    t = store.now()
    monkeypatch.setattr(rules, "now", lambda: t)

    def parse(text):
        return client.post("rules/parse", json={"text": text})

    assert not parse("不要归档来自小王的邮件").is_success
    assert parse("关注包含退款的邮件").json()["phrase"] == "退款"
    rule = parse("每周五汇总项目沟通").json()
    assert rule["weekday"] == 4 and rule["phrase"] == "项目"
    saved = client.put("records/rule/week", json=dict(rule, enabled=True)).json()
    watch = dict(parse("关注包含退款的邮件").json(), enabled=True, expires=t + 1000)
    assert client.put("records/rule/refund", json=watch).is_success
    t = saved["nextRun"] + 10
    email = EmailMessage()
    email["From"] = "source@example.org"
    email["Subject"] = "项目退款"
    email.set_content("核对应收")
    from email.utils import formatdate

    email["Date"] = formatdate(t / 1000 - 60)
    m = client.post("import", files={"file": ("a.eml", email.as_bytes())}).json()
    assert not m["star"]
    rules.tick()
    rules.tick()
    reports = client.get("rules/reports").json()
    assert len(reports) == 1 and m["id"] in [r["id"] for r in reports[0]["sources"]]
    assert not next(r for r in workspace(client)["rule"] if r["id"] == "refund")[
        "enabled"
    ]
    assert not workspace(client)["deliveries"]


def test_manual_archive_suggestions(client):
    rows = []
    for i in range(3):
        m = client.post(
            "import",
            files={
                "file": (
                    "m.eml",
                    f"From: xyz@example.org\nSubject: Z{i}\n\nBody".encode(),
                )
            },
        ).json()
        rows.append(dict(m, box="archive"))
    assert not client.get("rules/suggestions").json()
    result = client.post("batch", json={"items": rows}).json()
    suggestions = client.get("rules/suggestions").json()
    assert len(suggestions) == 1 and suggestions[0]["count"] == 3
    client.post("batch", json={"items": [dict(result[0], box="inbox")]})
    assert not client.get("rules/suggestions").json()


def test_completed_mail_keeps_its_day_until_reopened(client, monkeypatch):
    item = workspace(client)["mail"][0]
    with store.db(True) as c:
        first = store.save(c, "mail", dict(item, done=True))
        later = first["updated"] + 86400000
        monkeypatch.setattr(store, "now", lambda: later)
        starred = store.save(c, "mail", dict(first, star=True))
        assert starred["doneAt"] == first["updated"]
        reopened = store.save(c, "mail", dict(starred, done=False))
        assert not reopened.get("doneAt")
        assert store.save(c, "mail", dict(reopened, done=True))["doneAt"] == later


def test_hub_reminders_and_library_filters(client):
    w = workspace(client)
    e = w["event"][0]
    saved = client.post(
        "events/reminders",
        json={
            "events": [{"id": e["id"], "rev": e["rev"]}],
            "offsets": [15, 5, 1],
        },
    )
    assert saved.is_success
    updated = next(x for x in workspace(client)["event"] if x["id"] == e["id"])
    assert updated["offset"] == 1 and updated["extraOffsets"] == [5, 15]
    sheets = client.get("library?category=sheets").json()["items"]
    designs = client.get("library?category=design").json()["items"]
    assert len(sheets) == 1 and sheets[0]["file"]["name"].endswith(".csv")
    assert len(designs) == 3 and all(
        r["file"]["name"].endswith(".jpg") for r in designs
    )
    src = next(m for m in w["mail"] if m["id"] == sheets[0]["id"])
    assert client.put("records/mail/" + src["id"], json=dict(src, star=True)).is_success
    assert client.get("library?category=star").json()["items"][0]["id"] == src["id"]


def test_reminders_atomic_and_dedup(client):
    rows = invite(client, SERIES)
    body = {
        "offsets": [1440, 10, 10],
        "device": "phone",
        "events": [{"id": e["id"], "rev": e["rev"]} for e in rows],
    }
    assert client.post("events/reminders", json=body).json()["count"] == 3
    assert client.post("events/reminders", json=body).status_code == 409
    updated = [e for e in workspace(client)["event"] if e.get("calUid")]
    assert all(
        e["offset"] == 10
        and e["extraOffsets"] == [1440]
        and e["reminderDevice"] == "phone"
        for e in updated
    )
    body.update(offsets=[], events=[{"id": e["id"], "rev": e["rev"]} for e in updated])
    body["events"][-1]["rev"] -= 1
    assert client.post("events/reminders", json=body).status_code == 409
    assert all(e["offset"] == 10 for e in workspace(client)["event"] if e.get("calUid"))
    body["events"][-1]["rev"] += 1
    assert client.post("events/reminders", json=body).is_success
    assert all(
        e["offset"] == -1 and not e["extraOffsets"]
        for e in workspace(client)["event"]
        if e.get("calUid")
    )


def test_shelf_copy_attach_and_collision(client, monkeypatch):
    folder = "合同与票据"
    root = store.DATA / "shelf"
    monkeypatch.setenv("NAS_SHELF", str(root))
    m = next(x for x in workspace(client)["mail"] if x["files"])
    f = m["files"][0]
    target = root / folder
    target.mkdir(parents=True)
    (target / f["name"]).write_bytes(b"existing file")
    entry = {"mid": m["id"], "hash": f["hash"]}
    requests = [entry, dict(entry, hash="bad"), {"mid": m["id"], "rev": m["rev"]}]

    def export(name=folder):
        return client.post("shelf", json={"folder": name, "entries": requests}).json()

    rows = export()
    assert [r["status"] for r in rows] == ["saved", "failed", "saved"]
    assert (
        "(2)" in rows[0]["name"]
        and (target / f["name"]).read_bytes() == b"existing file"
    )
    assert export()[0]["status"] == "duplicate"
    assert all(r["status"] == "failed" for r in export("../outside"))
    files = client.get("shelf").json()
    assert files["total"] == 3
    x = next(r for r in files["items"] if r["name"] == rows[0]["name"])
    assert client.post("shelf/attach", json=x).json()["hash"] == f["hash"]
    (target / x["name"]).write_bytes(b"changed")
    assert client.post("shelf/attach", json=x).status_code == 409


def test_style_boundary(client, monkeypatch):
    from server import models

    monkeypatch.setattr(models, "probe", lambda cfg, key: None)
    calls = []

    def mock(cfg, key, instr, text):
        calls.append(instr + " " + text)
        return "示例"

    monkeypatch.setattr(models, "model_call", mock)
    assert client.post(
        "models/localModel",
        json={"url": "http://localhost:9000/v1", "model": "tiny", "limit": 5},
    ).is_success
    w = workspace(client)
    a = client.put(
        "records/account/local",
        json=dict(
            w["account"][0], alias="b@example.org", routes={"reply": "localModel"}
        ),
    ).json()
    with store.db(True) as c:
        refs = []
        for address, body in (
            (a["address"], "您好，PRIVATE-A。谢谢"),
            (a["alias"], "Hi, PRIVATE-B"),
        ):
            msg = EmailMessage()
            msg["From"] = address
            msg.set_content(body)
            refs.append(mail.ingest(c, msg.as_bytes(), "local", "sent"))

    def learn(identity, ids):
        return client.put(
            "accounts/local/style",
            json={"identity": identity, "ids": ids, "rev": a["rev"]},
        )

    assert learn(a["address"], refs).status_code == 409
    a = learn(a["address"], refs[:1]).json()
    a = learn(a["alias"], refs[1:]).json()
    assert len(a["styles"]) == 2 and "PRIVATE" not in str(a["styles"])
    m = w["mail"][0]
    req = {
        "action": "reply",
        "slot": "localModel",
        "modelRev": 1,
        "id": m["id"],
        "rev": m["rev"],
        "policyRev": a["policyRev"],
        "useStyle": True,
    }
    assert client.post("agent", json=req).is_success
    assert "开头：您好" in calls[-1] and "PRIVATE" not in calls[-1]
    a = learn(a["address"], []).json()
    assert client.post("agent", json=req).status_code == 409
    req["policyRev"] = a["policyRev"]
    assert client.post("agent", json=req).status_code == 409
    assert client.post("agent", json=dict(req, identity=a["alias"])).is_success
    assert "开头：Hi" in calls[-1] and "PRIVATE" not in calls[-1]


def test_organizer_series_and_cancel(client):
    from icalendar import Calendar

    start = store.now() + 42 * 86400000
    path = "records/event/demo"
    event = client.put(
        path,
        json={
            "title": "现场评审",
            "start": start,
            "end": start + 3600000,
            "offset": 10,
        },
    ).json()
    url = "events/demo/organize"

    def prepare(e, method="REQUEST"):
        request = {
            "rev": e["rev"],
            "account": "local",
            "to": "guest@example.org",
            "method": method,
        }
        preview = client.post(url, json=request).json()
        assert preview["organizer"] == "me@nas.example"
        return dict(request, confirmed=True, preview=preview)

    req = prepare(event)
    assert not workspace(client)["deliveries"]
    assert client.post(url, json=dict(req, to="other@example.org")).status_code == 409
    assert client.post(url, json=req).is_success
    assert client.post(url, json=req).status_code == 409
    event = client.put(path, json=dict(event, place="三楼")).json()
    due()
    mail.deliver()
    assert workspace(client)["deliveries"][0]["state"] == "cancelled"
    for i, method in enumerate(["REQUEST", "REQUEST", "CANCEL"]):
        if i == 1:
            event = client.put(path, json=dict(event, place="四楼")).json()
        req = prepare(event, method)
        assert req["preview"]["hostSeq"] == i
        assert client.post(url, json=req).is_success
        due()
        mail.deliver()
        with store.db() as c:
            event = store.get(c, "demo", "event")
            assert event["hostSeq"] == i and event["cancelled"] == (i == 2)
            sent = next(m for m in store.items(c, "mail") if m["box"] == "sent")
            ics = Calendar.from_ical(mail.read(c, sent["files"][0]["hash"]))
            item = ics.walk("VEVENT")[0]
            assert (
                str(ics["method"]) == method
                and str(item["uid"]) == "demo@nasmail.local"
            )
            assert int(item["sequence"]) == i
        if not i:
            assert client.put(path, json=dict(event, delete=True)).status_code == 409
    assert client.get("events/demo/ics").status_code == 409


def test_mail_archive_counts(client):
    header = b"From a@example.org Fri Dec  1 08:00:00 2023\n"
    msg = header + b"From: a@example.org\nSubject: Demo\n\nBody\n\n"
    data = msg + msg + header + b"missing headers\n\n"
    initial = client.post("migration/scan", files={"file": ("a.mbox", data)}).json()
    state = client.post("migration/step", json=initial).json()
    assert (state["imported"], state["duplicates"], state["errors"]) == (1, 1, [3])
    assert not workspace(client)["deliveries"]


def test_glance_and_collection_privacy(client):
    w = workspace(client)
    m = next(x for x in w["mail"] if x["files"])
    evt = w["event"][0]
    draft(client)
    glance = client.get("glance").json()
    assert glance["drafts"] == 1 and glance["events"]
    assert all(
        set(r) == {"title", "id", "allDay", "start", "end"} for r in glance["events"]
    )
    client.put("records/event/" + evt["id"], json=dict(evt, delete=True))
    assert evt["id"] not in [r["id"] for r in client.get("glance").json()["events"]]
    keys = [m["id"] + "/mail", m["id"] + "/" + m["files"][0]["hash"]]
    record = client.put(
        "records/collection/fileSet", json={"title": "现场", "members": keys}
    ).json()
    assert all(record["refs"][k]["rev"] == m["rev"] for k in keys)
    assert len(client.get("library?collection=fileSet").json()["items"]) == 1
    assert client.put(
        "records/collection/fileSet", json=dict(record, members=keys[1:])
    ).is_success
    assert client.get("mail/" + m["id"]).is_success
    assert client.post(
        "offline/plan", json={"mode": "project", "collection": "fileSet"}
    ).json()["files"] == [m["files"][0]]


def test_pst_isolated_archive(client, monkeypatch):
    from server import history

    def converted(src, dest):
        assert src.read_bytes() == b"!BDNsample"
        for name in ("Projects", "Archive"):
            folder = dest / name
            folder.mkdir()
            (folder / "item.eml").write_bytes(
                f"From: hello@example.org\nSubject: {name}\n\nEmail".encode()
            )
        (dest / "dup.eml").write_bytes((dest / "Projects" / "item.eml").read_bytes())
        (dest / "bad.eml").write_bytes(b"bad")
        (dest / "contact.vcf").write_bytes(b"Person")
        return False

    monkeypatch.setattr(history, "convert", converted)
    before = workspace(client)

    def upload():
        return client.post("pst", files={"file": ("test.pst", b"!BDNsample")}).json()

    r = upload()
    assert (r["total"], r["duplicates"], r["skipped"], r["errors"]) == (2, 1, 1, 1)
    assert {row["name"] for row in r["issues"]} >= {"bad.eml", "contact.vcf"}
    assert upload()["id"] == r["id"]
    url = "pst/" + r["id"]
    assert (
        client.post(url + "/confirm", json={"folders": ["Archive"]}).json()["total"]
        == 1
    )
    entry = client.get(url + "?q=Email").json()["items"][0]
    assert entry["folder"] == "Archive"
    assert b"Subject: Archive" in client.get(url + "/eml/" + entry["id"]).content
    assert client.delete(url).is_success
    assert not client.get("pst").json()["items"]
    assert client.get(url + "/eml/" + entry["id"]).status_code == 404
    after = workspace(client)
    assert all(
        before[k] == after[k] for k in ("total", "mail", "task", "event", "deliveries")
    )


def test_conflict_ranges_and_boundaries(client):
    from datetime import UTC, datetime

    t = int(datetime(2031, 1, 5, 9, tzinfo=UTC).timestamp() * 1000)

    def create(name, start, end, override=False):
        return client.put(
            "records/event/" + name,
            json={
                "title": name,
                "start": t + start * 60000,
                "end": t + end * 60000,
                "timezone": "UTC",
                "offset": 10,
                "allowConflict": override,
            },
        )

    assert create("meetingA", 0, 60).is_success
    assert create("meetingB", 0, 30, True).is_success
    assert create("meetingC", 60, 90).is_success
    conflict = create("meetingD", 10, 40)
    assert conflict.status_code == 409
    detail = conflict.json()["detail"]
    assert (
        "2 场" in detail
        and "09:10" in detail
        and "09:30" in detail
        and "09:40" in detail
    )
    assert "meetingA" in detail and "meetingB" in detail and "meetingC" not in detail
    assert not any(e["id"] == "meetingD" for e in workspace(client)["event"])
    assert create("meetingD", 10, 40, True).is_success


@pytest.mark.parametrize(
    ("provider", "platform"),
    [
        ("google", ""),
        ("microsoft", ""),
        ("outlook", ""),
        ("outlook", "windows"),
        ("microsoft", "android"),
    ],
)
def test_provider_connect_rotate_revoke(client, monkeypatch, provider, platform):
    import httpx

    from server import oauth

    app = "GOOGLE" if provider == "google" else "MICROSOFT"
    monkeypatch.setenv("NAS_" + app + "_CLIENT_ID", "demo-id")
    monkeypatch.setenv("NAS_" + app + "_CLIENT_SECRET", "demo-config")
    if platform:
        from server import mobile

        monkeypatch.setenv("MORR_PLATFORM", platform)
        monkeypatch.setattr(mobile, "listen_for_auth", lambda: None)
        if platform == "windows":
            monkeypatch.setenv("MORR_SESSION", "test-app")
            client.headers["x-morr-app"] = "test-app"
        callback = "http://localhost:18787/oauth/callback"
        monkeypatch.delenv("MORR_MICROSOFT_CLIENT_ID", raising=False)
        monkeypatch.setattr(oauth, "BUNDLED_MICROSOFT_ID", "")
        assert not oauth.config(provider)["client_id"]
        client.put(
            "oauth/microsoft/app",
            json={"clientId": "01234567-abcd-4123-a123-123456789abc"},
        ).raise_for_status()
        assert oauth.config(provider)["redirect_uri"] == callback
    monkeypatch.setattr(mail, "sync", lambda x: None)
    monkeypatch.setattr(mail, "probe", lambda a, p: {"imap": True, "smtp": True})
    calls = []

    def exchange(url, **kwargs):
        calls.append(kwargs["data"])
        body = {
            "access_token": "sample-access",
            "refresh_token": "sample-refresh",
            "expires_in": 2,
        }
        if len(calls) == 3:
            body = {"error": "invalid_grant"}
        return httpx.Response(200, json=body)

    monkeypatch.setattr(oauth.httpx, "post", exchange)

    def connect():
        flow = client.post(
            "oauth/start", json={"address": "qa@example.org", "provider": provider}
        ).json()
        assert "code_challenge=" in flow["url"] and "demo-config" not in flow["url"]
        params = {"code": "sample-code", "state": flow["state"]}
        url = "http://testserver/oauth/callback"
        assert client.post("oauth/status", json=flow).json() == {"ready": False}
        assert client.get(url, params=params).is_success
        assert client.post("oauth/status", json=flow).json() == {"ready": True}
        assert client.get(url, params=params).status_code == 410
        assert (
            client.post("oauth/finish", json=dict(flow, proof="bad")).status_code == 410
        )
        result = client.post("oauth/finish", json=flow)
        assert result.is_success and "sample-refresh" not in result.text
        return result.json()

    a = connect()
    if provider == "outlook":
        assert a["smtp"] == "smtp-mail.outlook.com"
    with store.db(True) as c:
        a = store.save(
            c, "account", dict(a, mapping={"inbox": "INBOX", "sent": "Sent Items"})
        )
    assert (
        oauth.credential(a) == "sample-access"
        and calls[1]["grant_type"] == "refresh_token"
    )
    with pytest.raises(main.HTTPException):
        oauth.credential(a)
    w = workspace(client)
    assert next(x for x in w["account"] if x["id"] == a["id"])["reauth"]
    assert next(x for x in w["account"] if x["id"] == "local")["canSend"]
    restored = connect()
    if platform:
        assert all("client_secret" not in entry for entry in calls)
        assert calls[0]["redirect_uri"] == callback
    assert restored["id"] == a["id"] and restored["mapping"] == a["mapping"]
    assert not restored["paused"] and not restored["reauth"]
    assert "sample-access" not in client.get("workspace").text


def test_copy_with_lost_receipt(client, monkeypatch):
    import imaplib

    with store.db(True) as c:
        store.save(
            c,
            "account",
            {
                "id": "dest",
                "address": "dest@example.org",
                "imap": "imap.example.org",
                "mapping": {"inbox": "INBOX"},
            },
        )
        store.secret(c, "dest", "sample")
    remote = {}
    attempts = []

    class Box:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def select(self, name, readonly):
            assert name == '"INBOX"' and readonly
            return "OK", []

        def uid(self, *args):
            return "OK", [b"42" if args[-1] in remote else b""]

        def append(self, folder, flags, date, raw):
            marker = raw.split(b"\r\n")[0].split(b": ")[1].decode()
            attempts.append(marker)
            remote[marker] = date
            if len(attempts) == 1:
                raise imaplib.IMAP4.abort("lost")
            return "OK", []

    monkeypatch.setattr(mail, "imap", lambda *args: Box())
    p = client.post(
        "copies",
        json={"source": "local", "box": "inbox", "target": "dest", "folder": "INBOX"},
    ).json()
    path = "copies/" + p["id"] + "/step"
    assert not attempts
    assert client.post(path, json={"rev": p["rev"]}).status_code == 400
    assert (
        client.post(path, json={"rev": p["rev"], "confirmed": True}).status_code == 503
    )
    p = client.get("copies").json()[0]
    assert p["waiting"] and p["cursor"] == 0
    result = client.post(path, json={"rev": p["rev"], "confirmed": True}).json()
    assert result["skipped"] == 1 and result["copied"] == 2
    assert len(remote) == len(attempts) == 3 and workspace(client)["total"] == 3
    assert (
        client.post(path, json={"rev": p["rev"], "confirmed": True}).status_code == 409
    )


def test_direct_handoff(client, monkeypatch):
    with store.db(True) as c:
        a = store.save(
            c,
            "account",
            {
                "id": "direct1",
                "address": "device@example.org",
                "smtp": "smtp.example.org",
                "smtpPort": 465,
                "canSend": True,
            },
        )
    msg = draft(client, "direct1")
    monkeypatch.setenv("NAS_TOKEN", "test-owner")
    owner = {"Authorization": "Bearer test-owner"}

    def pair(name):
        r = client.post("devices/pair", headers=owner, json={"name": name}).json()
        return {"Authorization": "Bearer " + r["token"]}

    one, two = pair("one"), pair("two")
    url = "direct/direct1/transfer"
    a = client.post(
        url, headers=one, json={"confirmed": True, "take": True, "rev": a["rev"]}
    ).json()
    release = {"confirmed": True, "take": False, "rev": a["rev"]}
    task = client.post("send-intents", headers=one, json=msg).json()
    due()
    mail.deliver()
    path = "direct/" + task["id"]
    assert client.post(path + "/claim", headers=two).status_code == 403
    assert client.post(url, headers=two, json=release).status_code == 409
    got = client.post(path + "/claim", headers=one)
    assert got.is_success and len(got.json()["people"]) == 2
    import base64

    raw = base64.b64decode(got.json()["mime"])
    assert b"two@example.org" not in raw
    assert (
        client.post(
            "send-intents/" + task["id"] + "/review", headers=one, json={"sent": False}
        ).status_code
        == 409
    )
    assert client.post(path + "/claim", headers=one).status_code == 409
    assert client.post(url, headers=one, json=release).status_code == 409
    assert client.post(
        path + "/receipt", headers=one, json={"outcome": "accepted"}
    ).is_success
    assert (
        client.post(
            path + "/receipt", headers=one, json={"outcome": "accepted"}
        ).status_code
        == 409
    )
    sent = next(
        m
        for m in client.get("workspace", headers=one).json()["mail"]
        if m["box"] == "sent"
    )
    assert sent["raw"] == hashlib.sha256(raw).hexdigest()
    assert client.post(url, headers=two, json=release).is_success
    assert (
        client.get("workspace", headers=owner).json()["deliveries"][0]["state"]
        == "accepted"
    )


def test_copy_revoked_mid_batch(client, monkeypatch):
    from datetime import UTC, datetime

    account = {
        "id": "dest",
        "address": "dest@example.org",
        "imap": "imap.example.org",
        "mapping": {"inbox": "INBOX"},
    }

    def reconnect(password):
        with store.db(True) as c:
            store.save(
                c,
                "account",
                dict(
                    account, rev=(store.find(c, "dest", "account") or {}).get("rev", 0)
                ),
            )
            store.secret(c, "dest", password)

    reconnect("first")
    remote = {}
    logins = []

    class Box:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def select(self, name, readonly):
            return "OK", []

        def uid(self, *args):
            return "OK", [b""]

        def append(self, folder, flags, date, raw):
            assert raw not in remote
            remote[raw] = date
            if len(remote) == 1:
                with store.db(True) as c:
                    store.save(
                        c,
                        "account",
                        dict(store.get(c, "dest", "account"), paused=True, reauth=True),
                    )
                    c.execute("delete from vault where id=?", ("dest",))
            return "OK", []

    def login(a, p):
        logins.append(p)
        return Box()

    monkeypatch.setattr(mail, "imap", login)
    before = workspace(client)["mail"]
    plan = client.post(
        "copies",
        json={"source": "local", "box": "inbox", "target": "dest", "folder": "INBOX"},
    ).json()
    path = "copies/" + plan["id"] + "/step"

    def proceed():
        rev = client.get("copies").json()[0]["rev"]
        return client.post(path, json={"rev": rev, "confirmed": True})

    assert proceed().status_code == 409
    assert client.get("copies").json()[0]["cursor"] == 1
    assert proceed().status_code == 409
    assert len(remote) == 1
    reconnect("second")
    result = proceed().json()
    assert result["state"] == "done" and result["copied"] == len(remote) == 3
    assert logins == ["first", "second"]
    assert list(remote.values()) == [
        datetime.fromtimestamp(x["date"] / 1000, UTC) for x in plan["entries"]
    ]
    assert before == workspace(client)["mail"]


def test_provider_settings_invalid_base(client, monkeypatch):
    for base in ["https://[", "http://example.org", "https://example.org:bad"]:
        monkeypatch.setenv("NAS_PUBLIC_URL", base)
        opts = client.get("oauth").json()
        assert {x["id"] for x in opts} == {"google", "microsoft", "outlook"}
        assert all(not x["ready"] and "error" in x for x in opts)
        assert (
            client.post(
                "oauth/start",
                json={"provider": "google", "address": "demo@example.org"},
            ).status_code
            == 400
        )
        assert workspace(client)["total"] == 3


def test_direct_revoked_then_return_to_nas(client, monkeypatch):
    with store.db(True) as c:
        a = store.save(
            c,
            "account",
            {
                "id": "direct1",
                "address": "device@example.org",
                "smtp": "smtp.example.org",
                "smtpPort": 465,
                "canSend": True,
            },
        )
    msg = draft(client, "direct1")
    monkeypatch.setenv("NAS_TOKEN", "test-owner")
    owner = {"Authorization": "Bearer test-owner"}
    paired = client.post("devices/pair", headers=owner, json={"name": "phone"}).json()
    phone = {"Authorization": "Bearer " + paired["token"]}
    assert (
        client.get("workspace", headers=phone).json()["currentDevice"] == paired["id"]
    )
    url = "direct/direct1/transfer"
    a = client.post(
        url, headers=phone, json={"confirmed": True, "take": True, "rev": a["rev"]}
    ).json()
    task = client.post("send-intents", headers=phone, json=msg).json()
    assert client.delete("devices/" + paired["id"], headers=owner).is_success
    assert (
        client.post("direct/" + task["id"] + "/claim", headers=phone).status_code == 401
    )
    due()
    mail.deliver()
    assert (
        client.get("workspace", headers=owner).json()["deliveries"][0]["state"]
        == "hold"
    )
    unlocked = client.post(
        "send-intents/" + task["id"] + "/cancel", headers=owner
    ).json()
    msg["rev"] = unlocked["rev"]
    assert client.post("send-intents", headers=owner, json=msg).status_code == 409
    assert client.post(
        url, headers=owner, json={"confirmed": True, "take": False, "rev": a["rev"]}
    ).is_success
    retry = client.post("send-intents", headers=owner, json=msg).json()
    row = next(
        x
        for x in client.get("workspace", headers=owner).json()["deliveries"]
        if x["id"] == retry["id"]
    )
    assert row["state"] == "hold" and not row["directOwner"]


def test_schedule_change_and_shared_minutes(client):
    base = {
        "title": "评审",
        "start": 1970000000000,
        "end": 1970003600000,
        "offset": 15,
        "place": "三楼",
        "eventType": "travel",
    }
    path = "records/event/demo"
    assert client.put(path, json=dict(base, eventType="deadline")).status_code == 400
    a = client.put(path, json=base).json()
    assert a["eventType"] == "travel"
    b = client.put(path, json=dict(a, place="四楼", start=a["start"] + 60000)).json()
    assert b["previousPlace"] == "三楼" and b["previousStart"] == a["start"]
    create = {"body": "决定：周三交付", "eventId": "demo"}
    note = client.put("records/minutes/first", json=create).json()
    assert note["title"] == "评审"
    assert client.put("records/minutes/second", json=create).status_code == 409
    assert client.put(
        "records/minutes/first", json=dict(note, body="待确认：日期")
    ).is_success
    assert client.put("records/minutes/first", json=note).status_code == 412
    assert workspace(client)["minutes"][0]["body"] == "待确认：日期"
    assert not workspace(client)["deliveries"]


def test_invitation_location_change(client):
    first = invite(client, SERIES + "\nLOCATION:Room A")
    second = invite(client, SERIES + "\nLOCATION:Room B", 4)
    assert [x["id"] for x in first] == [x["id"] for x in second]
    assert all(
        x["previousPlace"] == "Room A" and x["place"] == "Room B" for x in second
    )


def mailbox13():
    with store.db(True) as c:
        return store.save(
            c,
            "account",
            {
                "id": "studio",
                "address": "me@studio.example",
                "canSend": True,
                "mapping": {"inbox": "INBOX", "sent": "Sent Items"},
                "imap": "imap.example.org",
                "smtp": "smtp.example.org",
            },
        )


def send13(client, monkeypatch, mode, doc=None):
    class Gateway:
        def send_message(self, msg, from_addr, to_addrs):
            if isinstance(mode, Exception):
                raise mode
            return mode

        def close(self):
            pass

    monkeypatch.setattr(mail, "smtp", lambda a, p: Gateway())
    if not doc:
        doc = client.put(
            "records/draft/follow",
            json={
                "account": "studio",
                "to": "one@example.org, two@example.org",
                "cc": "three@example.org",
                "body": "Hi",
                "subject": "确认合同",
                "follow": True,
                "followHours": 4,
            },
        ).json()
    intent = client.post(
        "send-intents", json={"id": doc["id"], "rev": doc["rev"], "confirmed": True}
    ).json()
    due()
    mail.deliver()
    return next(x for x in workspace(client)["deliveries"] if x["id"] == intent["id"])


def test_partial_retry_chain(client, monkeypatch):
    mailbox13()
    a = send13(
        client,
        monkeypatch,
        {"two@example.org": (450, b"later"), "three@example.org": (550, b"invalid")},
    )
    assert [r["reason"] for r in json.loads(a["recipients"])] == [
        "accepted",
        "temporary",
        "permanent",
    ]
    w = workspace(client)
    task = next(t for t in w["task"] if t.get("tracking"))
    assert [x["address"] for x in task["tracking"]] == ["one@example.org"]
    assert task["due"] - task["startedAt"] == 14400000
    retry = next(x for x in w["draft"] if x["id"] == a["retryId"])
    assert (
        retry["follow"]
        and retry["to"] == "two@example.org"
        and retry["cc"] == "three@example.org"
    )
    b = send13(client, monkeypatch, {"three@example.org": (550, b"invalid")}, retry)
    restore = next(x for x in workspace(client)["draft"] if x["id"] == b["retryId"])
    assert restore["to"] == "" and restore["cc"] == "three@example.org"
    wrong = client.put(
        "records/draft/" + restore["id"], json=dict(restore, bcc="ONE@example.org")
    ).json()
    assert (
        client.post("send-intents", json=dict(wrong, confirmed=True)).status_code == 409
    )
    final = client.put(
        "records/draft/" + restore["id"],
        json=dict(wrong, bcc="", cc="fixed@example.org"),
    ).json()
    assert send13(client, monkeypatch, {}, final)["state"] == "accepted"
    tasks = [t for t in workspace(client)["task"] if t.get("tracking")]
    assert {t["tracking"][0]["address"] for t in tasks} == {
        "one@example.org",
        "two@example.org",
        "fixed@example.org",
    }


def test_reply_progress(client, monkeypatch):
    mailbox13()
    row = send13(client, monkeypatch, {"three@example.org": (550, b"invalid")})

    def receive(who, idx, auto=False):
        msg = EmailMessage()
        msg["From"] = who + "@example.org"
        msg["Message-ID"] = f"<reply{idx}@example.org>"
        msg["In-Reply-To"] = row["messageId"]
        msg["Subject"] = "Re: 确认合同"
        if auto:
            msg["Auto-Submitted"] = "auto-replied"
        msg.set_content(str(idx))
        with store.db(True) as c:
            return mail.ingest(c, msg.as_bytes(), "studio")

    def current():
        return next(x for x in workspace(client)["task"] if x.get("tracking"))

    receive("one", 0, True)
    receive("three", 1)
    assert current()["lane"] == "waiting"
    one = receive("one", 2)
    assert current()["lane"] == "partial"
    two = receive("TWO", 3)
    assert current()["lane"] == "review" and not current()["done"]
    signed = receive("one", 4)
    t = current()
    assert {r["id"] for x in t["tracking"] for r in x["replies"]} == {one, two, signed}
    assert not t["done"]
    client.put("records/task/" + t["id"], json=dict(t, done=True))
    receive("two", 5)
    assert current()["done"]


def test_account_capabilities_and_index(client, monkeypatch):
    a = mailbox13()

    def auth(a, p):
        raise smtplib.SMTPAuthenticationError(535, b"denied")

    monkeypatch.setattr(mail, "smtp", auth)
    payload = draft(client, "studio")
    client.post("send-intents", json=payload)
    due()
    mail.deliver()
    w = workspace(client)
    a = next(x for x in w["account"] if x["id"] == "studio")
    assert not a["canSend"] and not a.get("paused")
    assert next(x for x in w["account"] if x["id"] == "local")["canSend"]
    assert w["deliveries"][0]["state"] == "failed" and not w["draft"][0]["locked"]
    with store.db(True) as c:
        mid = mail.ingest(c, b"From: a@example.org\nSubject: Demo\n\nBody", "studio")
    path = "accounts/studio/"
    r = client.get(path + "health").json()
    assert r["indexed"] == r["total"] == 1
    with store.db(True) as c:
        c.execute("delete from words where id=?", (mid,))
    assert client.get(path + "health").json()["indexed"] == 0
    before = client.get("mail/" + mid).json()
    assert client.post(path + "reindex").json()["repaired"] == 1
    assert client.post(path + "reindex").json()["repaired"] == 0
    assert client.get(path + "health").json()["indexed"] == 1
    assert client.get("mail/" + mid).json() == before

    class Smtp:
        def close(self):
            pass

    monkeypatch.setattr(mail, "smtp", lambda a, p: Smtp())
    assert client.post(path + "smtp", json={"rev": a["rev"]}).json()["canSend"]
    assert len(workspace(client)["deliveries"]) == 1


def test_full_refusal(client, monkeypatch):
    mailbox13()
    failure = smtplib.SMTPRecipientsRefused(
        {
            x + "@example.org": (450 if x == "one" else 550, b"private server text")
            for x in ("one", "two", "three")
        }
    )
    r = send13(client, monkeypatch, failure)
    assert r["state"] == "failed" and "private server text" not in str(r)
    assert [x["reason"] for x in json.loads(r["recipients"])] == [
        "temporary",
        "permanent",
        "permanent",
    ]
    assert not any(t.get("tracking") for t in workspace(client)["task"])


def test_unknown_verify_sent(client, monkeypatch):
    mailbox13()
    r = send13(client, monkeypatch, smtplib.SMTPServerDisconnected())
    path = "send-intents/" + r["id"]

    class Box:
        owner = "other@example.org"

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def select(self, name, readonly):
            assert name == '"Sent Items"' and readonly
            return "OK", []

        def uid(self, *args):
            if args[0] == "search":
                return "OK", [b"350"]
            assert args[0] == "fetch" and "BODY.PEEK" in args[2]
            header = f"From: {self.owner}\r\nMessage-ID: {r['messageId']}\r\n\r\n"
            return "OK", [(b"350", header.encode())]

    box = Box()
    monkeypatch.setattr(mail, "imap", lambda *args: box)
    assert not client.post(path + "/verify").json()["found"]
    box.owner = "me@studio.example"
    assert client.post(path + "/verify").json()["found"]
    assert client.post(path + "/review", json={"sent": False}).status_code == 409
    assert workspace(client)["deliveries"][0]["state"] == "unknown"
    assert client.post(path + "/review", json={"sent": True}).is_success
    assert not workspace(client)["draft"]
    assert client.post(path + "/verify").status_code == 409


def test_unknown_evidence_from_sync(client, monkeypatch):
    account = mailbox13()
    row = send13(client, monkeypatch, smtplib.SMTPServerDisconnected())
    msg = EmailMessage()
    msg["From"] = account["address"]
    msg["Message-ID"] = row["messageId"]
    msg["Subject"] = "确认合同"
    msg.set_content("Hi")

    class Box:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def select(self, name, readonly):
            self.sent = name == '"Sent Items"'
            return "OK", []

        def response(self, key):
            return "OK", [b"1"]

        def uid(self, op, *args):
            if op == "search":
                return "OK", [b"42" if self.sent else b""]
            assert op == "fetch"
            return "OK", [(b"42", msg.as_bytes())]

    monkeypatch.setattr(mail, "imap", lambda *args: Box())
    mail.sync(account["id"])
    w = workspace(client)
    delivery = w["deliveries"][0]
    evidence = json.loads(delivery["evidence"])
    assert delivery["state"] == "unknown"
    assert evidence["found"] and evidence["mail"] == next(
        m["id"] for m in w["mail"] if m["box"] == "sent"
    )
    assert (
        client.post(
            "send-intents/" + row["id"] + "/review", json={"sent": False}
        ).status_code
        == 409
    )
    assert not any(t.get("tracking") for t in w["task"])


def test_sender_disambiguation(client):
    for i, who in enumerate(("a", "b", "a")):
        msg = EmailMessage()
        msg["From"] = f"王经理 <{who}@example.org>"
        msg["Subject"] = f"报价单 {i}"
        msg.set_content("采购参考")
        msg.add_attachment(
            b"abc", maintype="application", subtype="pdf", filename="报价单.pdf"
        )
        client.post(
            "import", files={"file": ("a.eml", msg.as_bytes())}
        ).raise_for_status()
    args = {"sender": "王经理", "ext": "pdf", "keywords": "报价单"}

    def lookup(**changes):
        return client.post("agent/lookup", json=dict(args, **changes)).json()

    group = lookup()
    assert not group["items"] and {x["address"] for x in group["people"]} == {
        "a@example.org",
        "b@example.org",
    }
    assert len(lookup(senderAddress="A@example.org")["items"]) == 2
    assert len(lookup(senderAddress="b@example.org")["items"]) == 1
    assert len(lookup(sender="")["items"]) == 3
    assert not lookup(senderAddress="a@example.org", ext="xlsx")["items"]
    assert not workspace(client)["deliveries"]


def test_encoded_preview_is_private_and_read_only(client):
    w = workspace(client)
    m = next(x for x in w["mail"] if x["files"])
    f = dict(m["files"][0], originId=m["id"], originSubject=m["subject"])
    doc = {
        "account": "local",
        "to": "to@example.org",
        "bcc": "hidden@example.org",
        "body": "**已核对** <img src=x>",
        "signature": "QA",
        "subject": "确认",
        "files": [f],
        "skippedQuestions": {"1": "PERSONAL COMMENT"},
        "note": "PRIVATE",
        "rich": True,
    }
    url = "drafts/preview"
    p = client.post(url, json=doc).json()
    assert p["size"] > f["size"] and "<strong>已核对</strong>" in p["html"]
    assert "<img" not in p["html"] and p["text"].count("QA") == 1
    assert not any(
        x in str(p) for x in ("PRIVATE", "PERSONAL COMMENT", "hidden@example.org")
    )
    assert not workspace(client)["deliveries"] and not workspace(client)["draft"]
    wrong = client.post(url, json=dict(doc, files=[dict(f, originId="missing")])).json()
    assert wrong["size"] is None and wrong["notice"]
    draft = client.put("records/draft/check", json=doc).json()
    assert draft["skippedQuestions"] == doc["skippedQuestions"]
    assert client.post("send-intents", json=dict(draft, confirmed=True)).is_success
    assert workspace(client)["deliveries"][0]["wireSize"] > f["size"]
    due()
    mail.deliver()
    sent = next(x for x in workspace(client)["mail"] if x["box"] == "sent")
    with store.db() as c:
        from email import policy
        from email.parser import BytesParser

        msg = BytesParser(policy=policy.default).parsebytes(mail.read(c, sent["raw"]))
    assert msg["Bcc"] is None
    assert not any(
        x in msg.get_body().get_content() for x in ("PRIVATE", "PERSONAL COMMENT")
    )
    assert p["html"] == msg.get_body().get_content().rstrip()


def test_translation_integrity(client, monkeypatch):
    from server import models

    monkeypatch.setattr(models, "probe", lambda cfg, key: None)
    client.post(
        "models/localModel",
        json={"url": "http://localhost/v1", "model": "tiny", "limit": 5},
    ).raise_for_status()
    a = workspace(client)["account"][0]
    client.put(
        "records/account/local", json=dict(a, routes={"translate": "localModel"})
    ).raise_for_status()
    raw = b"From: person@example.com\nSubject: Quote\n\nPay $48.50 by 12:45 at https://example.org/bill?id=2"
    m = client.post("import", files={"file": ("a.eml", raw)}).json()
    task = {
        "id": m["id"],
        "rev": m["rev"],
        "slot": "localModel",
        "modelRev": 1,
        "policyRev": 1,
        "action": "translate",
    }
    ok = "报价：请在 $48.50 对应的单据中核实 12:45 和 https://example.org/bill?id=2"
    for reply in [
        ok.replace("$48.50", "$480.50"),
        ok.replace("example.org", "other.org"),
        ok.replace("$", "€"),
        ok,
    ]:
        monkeypatch.setattr(models, "model_call", lambda *args, reply=reply: reply)
        r = client.post("agent", json=task)
        assert r.status_code == (200 if reply == ok else 422), r.text
        if reply != ok:
            assert reply not in r.text


def test_partition_batch_and_date_order(client):
    rows = sorted(workspace(client)["mail"], key=lambda x: x["date"])
    for row, tags in zip(
        rows, ["合同，采购", "采购, 合同续期", "合同, 财务"], strict=True
    ):
        client.put(
            "records/mail/" + row["id"], json=dict(row, tags=tags)
        ).raise_for_status()

    def find(label, oldest=False):
        return [
            r["id"]
            for r in client.get(
                "search", params={"label": label, "oldest": oldest}
            ).json()
        ]

    assert find("合同", True) == [rows[0]["id"], rows[2]["id"]]
    assert find("合同") == [rows[2]["id"], rows[0]["id"]]
    assert find("采购", True) == [rows[0]["id"], rows[1]["id"]]
    assert not find("采")
    plan = client.post(
        "jobs", json={"action": "star", "scope": {"box": "inbox", "label": "合同"}}
    )
    assert plan.is_success and plan.json()["total"] == 2, plan.text
    m = client.get("mail/" + rows[0]["id"]).json()
    client.put("records/mail/" + m["id"], json=dict(m, tags="采购")).raise_for_status()
    assert find("合同") == [rows[2]["id"]]
    assert (
        rows[0]["id"] in find("采购")
        and client.get("mail/" + m["id"]).json()["box"] == "inbox"
    )


def receive_notice(client, title, text, address="notice@example.org", account="local"):
    msg = EmailMessage()
    msg["From"] = address
    msg["Subject"] = title
    msg.set_content(text)
    with store.db(True) as c:
        return mail.ingest(c, msg.as_bytes(), account)


def life_row(client, tab, mid):
    return next(
        x for x in client.get("life", params={"tab": tab}).json() if x["id"] == mid
    )


def control_life(client, item, action, version=0, link=0, **data):
    return client.post(
        "life/" + item["id"],
        json={
            "action": action,
            "tab": item["tab"],
            "key": item["key"],
            "rev": item["rev"],
            "version": version,
            "linkRev": link,
            "time": item["time"],
            "title": item["subject"],
            **data,
        },
    )


def test_life_rebook_conflict(client):
    first = receive_notice(client, "航班确认", "预订号 AIR-841：2031-03-08 10:00 起飞")
    m = life_row(client, "行程", first)
    assert m["time"] and m["reference"] == "AIR-841"
    tracker = control_life(client, m, "track", end=m["time"] + 3600000).json()
    hotel = life_row(
        client,
        "行程",
        receive_notice(client, "酒店入住", "预订号 HOT-008，2031年3月8日 15:00"),
    )
    assert control_life(client, hotel, "track", end=hotel["time"] + 3600000).is_success
    changed = life_row(
        client,
        "行程",
        receive_notice(
            client,
            "航班改签",
            "预订号 AIR-841，原 2031-03-08 10:00 改为 2031-03-08 15:30",
        ),
    )
    assert changed["key"] == m["key"] and changed["time"] == hotel["time"] + 1800000
    assert control_life(client, m, "close", 1, 1).status_code == 409
    args = {"end": changed["time"] + 3600000}
    result = control_life(client, changed, "track", 1, 1, **args)
    assert result.status_code == 409 and "酒店入住" in result.text
    result = control_life(
        client, changed, "track", 1, 1, allowConflict=True, **args
    ).json()
    assert result["link"] == tracker["link"] and len(result["history"]) == 2
    w = workspace(client)
    e = next(x for x in w["event"] if x["id"] == tracker["link"])
    assert e["previousStart"] == m["time"] and e["start"] == changed["time"]
    assert any(x["id"] == changed["id"] and changed in x["life"] for x in w["mail"])
    assert control_life(client, changed, "close", 2, e["rev"]).is_success
    assert next(x for x in workspace(client)["event"] if x["id"] == tracker["link"])[
        "cancelled"
    ]
    assert not workspace(client)["deliveries"]


def test_bill_isolated_and_settled(client):
    mailbox13()
    a = life_row(
        client,
        "账单",
        receive_notice(
            client, "本期账单", "账期 2030-07 应缴 120.00 元，还款日 2030-08-03"
        ),
    )
    assert a["period"] == "2030-07" and a["time"] and a["amounts"] == ["120.00 元"]
    track = control_life(client, a, "track").json()
    b = life_row(
        client,
        "账单",
        receive_notice(client, "扣款成功", "账期 2030-07 支付成功 120.00 元"),
    )
    c = life_row(
        client,
        "账单",
        receive_notice(
            client, "扣款成功", "账期 2030-07 支付成功 120.00 元", account="studio"
        ),
    )
    other = life_row(
        client, "账单", receive_notice(client, "扣款失败", "账期 2030-08 还款未成功")
    )
    assert a["key"] == b["key"] and len({a["key"], c["key"], other["key"]}) == 3
    assert b["status"] == "已扣款" and other["status"] == "扣款失败"
    task = lambda: next(
        t for t in workspace(client)["task"] if t["id"] == track["link"]
    )
    assert not task()["done"]
    assert control_life(client, b, "close", 1, 1).is_success and task()["done"]
    assert control_life(client, b, "close", 1, 1).status_code == 409
    assert not workspace(client)["deliveries"]


def test_return_keeps_proof(client):
    order = life_row(
        client,
        "订单",
        receive_notice(client, "订单发货", "订单号 X2028，物流单号 Y2000"),
    )
    assert order["numbers"] == ["X2028", "Y2000"]
    returned = life_row(
        client, "订单", receive_notice(client, "已退货", "订单号 X2028")
    )
    assert control_life(client, returned, "close").is_success
    warranty = life_row(
        client,
        "订单",
        receive_notice(client, "保修提示", "订单号 X2028 保修至 2032-03-01"),
    )
    assert warranty["key"] == order["key"] and warranty["time"]
    assert control_life(client, warranty, "track", 1).status_code == 409
    assert client.get("mail/" + order["id"]).is_success
    assert control_life(client, warranty, "reopen", 1).is_success
    assert control_life(client, warranty, "track", 2).is_success


def test_exact_mute_excludes_bills_and_similar_addresses(client):
    rule = {
        "title": "仅静音指定地址",
        "sender": "notice@example.org",
        "effect": "mute",
        "account": "local",
        "exactSender": True,
        "enabled": True,
    }
    active = client.put("records/rule/news", json=rule).json()
    normal = receive_notice(client, "每周订阅", "本期更新")
    other = receive_notice(client, "每周订阅", "另一来源", "xnotice@example.org")
    bill = receive_notice(client, "本月账单", "应缴 120 元")
    assert client.get("mail/" + normal).json()["priority"] == -1
    assert client.get("mail/" + other).json().get("priority") != -1
    assert client.get("mail/" + bill).json().get("priority") != -1
    assert client.put("records/rule/news", json=dict(active, enabled=False)).is_success
    fresh = receive_notice(client, "每周订阅", "下期更新")
    assert client.get("mail/" + fresh).json().get("priority") != -1
    stats = client.get("center", params={"tab": "订阅", "account": "local"}).json()
    assert next(x for x in stats if x["address"] == "notice@example.org")["last30"] == 2


def test_profiles_are_account_local(client):
    mailbox13()
    a = {
        "account": "local",
        "addresses": ["old@example.org", "NEW@example.org"],
        "company": "总部",
        "project": "报价",
    }
    p = client.put("records/profile/one", json=a).json()
    assert p["addresses"][1] == "new@example.org"
    assert client.put("records/profile/another", json=a).status_code == 409
    assert client.put("records/profile/two", json=dict(a, account="studio")).is_success
    assert (
        client.put("records/profile/one", json=dict(p, account="studio")).status_code
        == 400
    )
    assert client.put(
        "records/profile/one", json=dict(p, addresses=["old@example.org"])
    ).is_success
    assert client.put(
        "records/profile/other", json=dict(a, addresses=["new@example.org"])
    ).is_success
    assert len(workspace(client)["profile"]) == 3


def test_selected_trip_pack(client):
    old = receive_notice(client, "航班", "预订号 HX1111 2030年5月10日 09:00")
    new = receive_notice(client, "航班改签", "预订号 HX1111 改为 2030年5月10日 12:00")
    notice = life_row(client, "行程", new)
    assert control_life(
        client, notice, "track", end=notice["time"] + 3600000
    ).is_success
    r = client.post(
        "offline/plan", json={"mode": "suggested", "selection": [new, new], "limit": 0}
    ).json()
    assert (
        len(r["mails"]) == len(r["events"]) == 1
        and r["events"][0]["source"] == r["mails"][0]["id"] == new
    )
    assert not r["files"] and old != new
    assert (
        client.post(
            "offline/plan", json={"mode": "suggested", "selection": []}
        ).status_code
        == 400
    )


def test_life_stale_link(client):
    bill = life_row(
        client,
        "账单",
        receive_notice(client, "续费账单", "应缴 120 元，截止 2030-07-26"),
    )
    tracker = control_life(client, bill, "track").json()

    def task():
        return next(t for t in workspace(client)["task"] if t["id"] == tracker["link"])

    initial = task()
    changed = dict(initial, due=initial["due"] + 3600000, title="已协商新截止时间")
    assert client.put("records/task/" + initial["id"], json=changed).is_success
    for action in ("close", "track"):
        assert (
            control_life(
                client, bill, action, tracker["rev"], initial["rev"]
            ).status_code
            == 409
        )
    updated = task()
    assert (
        updated["due"] == changed["due"]
        and updated["title"] == changed["title"]
        and not updated["done"]
    )
    assert control_life(
        client, bill, "close", tracker["rev"], updated["rev"]
    ).is_success
    assert task()["done"]


def test_independent_price_change_and_other_device_reply(client):
    mailbox13()
    mid = receive_notice(client, "海港项目报价", "合同编号 HA-355，报价 120 元")

    def context():
        return client.get("mail/" + mid + "/thread").json()

    original = context()
    receive_notice(client, "海港项目报价", "报价 199 元", account="studio")
    receive_notice(client, "海港项目报价", "报价 199 元", address="another@example.org")
    receive_notice(client, "无关项目报价", "合同编号 HC-355")
    assert context()["version"] == original["version"]
    d = client.put(
        "records/draft/quote",
        json={
            "account": "local",
            "to": "notice@example.org",
            "body": "同意原报价",
            "source": mid,
            "sourceRev": original["rev"],
            "contextVersion": original["version"],
        },
    ).json()
    revision = receive_notice(client, "海港项目报价（修订版）", "最新报价 150 元")
    assert client.post("send-intents", json=dict(d, confirmed=True)).status_code == 409
    updated = receive_notice(client, "最终条款", "合同编号 HA-355，截止 2031-02-20")
    view = context()
    assert [r["id"] for r in view["related"]] == [updated, revision]
    assert len(view["items"]) == 1
    d = client.put(
        "records/draft/quote",
        json=dict(d, schedule=store.now() + 600000, contextVersion=view["version"]),
    ).json()
    assert client.post("send-intents", json=dict(d, confirmed=True)).is_success
    other = EmailMessage()
    other["Subject"] = "Re: 海港项目报价"
    other["To"] = "notice@example.org"
    other["From"] = "me@nas.example"
    other.set_content("稍后确认")
    with store.db(True) as c:
        mail.ingest(c, other.as_bytes(), "local", "sent", True)
        c.execute("update deliveries set due=?", (store.now() - 200,))
    assert context()["related"][0]["sent"]
    mail.deliver()
    w = workspace(client)
    assert w["deliveries"][0]["state"] == "cancelled"
    assert w["draft"][0]["body"] == "同意原报价" and not w["draft"][0]["locked"]


def test_late_schedule_returns_to_review(client):
    d = draft(client)
    saved = client.put(
        "records/draft/d1", json=dict(d, schedule=store.now() + 120000)
    ).json()
    assert client.post("send-intents", json=dict(saved, confirmed=True)).is_success
    due()
    mail.deliver()
    w = workspace(client)
    assert w["deliveries"][0]["state"] == "cancelled" and not w["draft"][0]["locked"]


def test_recipient_timezone_schedule(client):
    from datetime import datetime

    def save_time(wall, utc, rev):
        return client.put(
            "records/draft/zone",
            json={
                "rev": rev,
                "account": "local",
                "to": "to@example.org",
                "body": "复核",
                "scheduleWall": wall,
                "scheduleZone": "America/New_York",
                "schedule": int(
                    datetime.fromisoformat(utc + "+00:00").timestamp() * 1000
                )
                if utc
                else 0,
            },
        ).json()

    d = save_time("2030-03-10T02:30", "2030-03-10T07:30", 0)
    assert client.post("send-intents", json=dict(d, confirmed=True)).status_code == 400
    d = save_time("2030-11-03T01:30", "", d["rev"])
    assert client.post("send-intents", json=dict(d, confirmed=True)).status_code == 400
    assert not workspace(client)["deliveries"]
    times = []
    for hour in ("05", "06"):
        d = save_time("2030-11-03T01:30", "2030-11-03T" + hour + ":30", d["rev"])
        intent = client.post("send-intents", json=dict(d, confirmed=True)).json()
        times.append(intent["due"])
        d = client.post("send-intents/" + intent["id"] + "/cancel", json={}).json()
    assert times[1] - times[0] == 3600000


def test_home_defer_and_handoff(client):
    msg = EmailMessage()
    msg["From"] = "supplier@example.org"
    msg["Subject"] = "报价附件"
    msg["Message-ID"] = "<price@example.org>"
    msg.set_content("请查看附件")
    msg.add_attachment(
        b"first", maintype="application", subtype="octet-stream", filename="price.txt"
    )
    msg.add_attachment(
        b"second", maintype="application", subtype="octet-stream", filename="price.txt"
    )
    mid = client.post("import", files={"file": ("a.eml", msg.as_bytes())}).json()
    token = "1:" + mid["files"][1]["hash"]
    epoch = workspace(client)["epoch"]

    def apply(kind, id, action, patch):
        op = {
            "op": store.uid(),
            "kind": kind,
            "action": action,
            "id": id,
            "patch": patch,
            "base": {},
            "epoch": epoch,
        }
        return client.post("operations", json={"items": [op]}).json()["results"][0][
            "state"
        ]

    task = {
        "title": "电脑确认",
        "source": mid["id"],
        "lane": "desktop",
        "deskDevice": "browser",
        "deskFile": token,
        "deskNote": "只供自己查看",
    }
    assert (
        apply(
            "task",
            "version",
            "create",
            dict(task, deskFile="0:" + mid["files"][1]["hash"]),
        )
        == "conflict"
    )
    assert apply("task", "version", "create", task) == "applied"
    when = store.now() + 3600000
    assert (
        apply("mail", mid["id"], "edit", {"snoozeView": "未读:time", "snooze": when})
        == "applied"
    )
    msg["In-Reply-To"] = msg["Message-ID"]
    msg.replace_header("Message-ID", "<new@example.org>")
    msg.replace_header("Subject", "自动回复")
    client.post("import", files={"file": ("b.eml", msg.as_bytes())})
    get = lambda: client.get("mail/" + mid["id"]).json()
    assert get()["snooze"] == when
    msg.replace_header("Message-ID", "<newer@example.org>")
    msg.replace_header("Subject", "进度")
    reply = client.post("import", files={"file": ("c.eml", msg.as_bytes())}).json()
    result = get()
    assert (
        result["snooze"] == 0
        and result["wokenBy"] == reply["id"]
        and result["snoozeView"] == "未读:time"
    )
    assert "deskNote" not in result
    assert (
        next(t for t in workspace(client)["task"] if t["id"] == "version")["deskFile"]
        == token
    )


def test_promise_transfer_requires_review(client):
    def notice(subject, parent=None):
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = "supplier@example.org"
        msg["Message-ID"] = "<" + store.uid() + "@example.org>"
        if parent:
            msg["In-Reply-To"] = parent["messageId"]
        msg.set_content(subject)
        return client.post("import", files={"file": ("a.eml", msg.as_bytes())}).json()

    origin = notice("由王明负责，提交报价")
    unrelated = notice("由其他人负责提交报价")
    base = {
        "source": origin["id"],
        "promiseRef": origin["id"],
        "lane": "promise",
        "repeatDays": 3,
        "person": "王明",
        "due": store.now(),
        "title": "提交报价",
    }
    save = lambda data: client.put("records/task/promise", json=data)
    assert save(base).is_success
    changed = notice("改由李红负责，提交合同", origin)

    def task():
        return next(t for t in workspace(client)["task"] if t["id"] == "promise")

    before = task()
    assert before["person"] == "王明" and before["promisePending"] == changed["id"]
    assert save(dict(before, promiseRef=unrelated["id"])).status_code == 400
    newer = notice("最新交付期", changed)
    assert save(dict(task(), promiseRef=changed["id"])).status_code == 409
    final = save(
        dict(task(), promiseRef=newer["id"], person="李红", due=base["due"] + 3600000)
    ).json()
    assert "promisePending" not in final
    assert (
        final["promiseHistory"][0]["promiseRef"] == origin["id"]
        and final["promiseHistory"][0]["person"] == "王明"
    )
    finished = save(dict(final, done=True, remindAfter=store.now() + 60000)).json()
    assert finished["done"] and not finished["remindAfter"]
    assert workspace(client)["deliveries"] == []


def quote_pdf(price):
    # Two pages sharing a font; only the second page changes.
    def page(text):
        content = f"BT /F1 14 Tf 40 170 Td ({text}) Tj ET"
        return f"<< /Length {len(content)} >>\nstream\n{content}\nendstream"

    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 320 250] /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>",
        "<< /Type /Page /Parent 2 0 R /Contents 7 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        page("Contract quote"),
        page(f"Price: {price} USD"),
    ]
    result = "%PDF-1.4\n"
    offsets = []
    for i, entry in enumerate(objects, 1):
        offsets.append(len(result))
        result += f"{i} 0 obj\n{entry}\nendobj\n"
    start = len(result)
    result += "xref\n0 8\n0000000000 65535 f \n" + "".join(
        f"{n:010} 00000 n \n" for n in offsets
    )
    return (
        result + f"trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"
    ).encode()


def test_catalogue_version_history(client):
    mailbox13()

    def quote(name, price, account="local", address="sales@example.net"):
        m = EmailMessage()
        m["Subject"] = "报价更新" + str(price)
        m["From"] = address
        m.set_content("请查看附件")
        m.add_attachment(
            quote_pdf(price), maintype="application", subtype="pdf", filename=name
        )
        with store.db(True) as c:
            mid = mail.ingest(c, m.as_bytes(), account)
            return {"mid": mid, "hash": store.get(c, mid, "mail")["files"][0]["hash"]}

    left = quote("报价.pdf", 120)
    right = quote("报价_v2.pdf", 180)
    quote("报价.pdf", 200, "studio")
    quote("报价.pdf", 210, address="other@example.net")
    versions = client.post("library/versions", json=right).json()
    assert [r["id"] for r in versions["items"]] == [left["mid"]]
    result = client.post("library/compare", json={"left": left, "right": right}).json()
    assert [x["page"] for x in result["changes"]] == [2]
    assert "-Price: 120 USD" in result["diff"] and "+Price: 180 USD" in result["diff"]
    assert (
        client.post("library/versions", json=dict(left, hash=right["hash"])).status_code
        == 404
    )


def test_space_estimate_preserves_references(client):
    def attach(title):
        m = EmailMessage()
        m["From"] = "supplier@example.org"
        m["Subject"] = title
        m.set_content("合同")
        m.add_attachment(
            b"agreement",
            maintype="application",
            subtype="octet-stream",
            filename="agreement.txt",
        )
        return client.post("import", files={"file": ("a.eml", m.as_bytes())}).json()

    def report():
        return client.get("library/space").json()

    base = report()
    a = attach("文本一")
    b = attach("文本二")
    ref = a["files"][0]
    assert client.put("records/mail/" + a["id"], json=dict(a, box="trash")).is_success
    r = report()
    assert r["total"] - base["total"] == 2 * ref["size"]
    assert r["unique"] - base["unique"] == ref["size"]
    assert r["reclaimable"] == base["reclaimable"]
    rows = client.get("library/impact/" + ref["hash"]).json()["items"]
    assert {row["id"] for row in rows} == {a["id"], b["id"]}
    assert client.put("records/mail/" + b["id"], json=dict(b, box="trash")).is_success
    assert report()["reclaimable"] == base["reclaimable"] + ref["size"]
    assert client.put(
        "records/draft/retained", json={"account": "local", "files": [ref]}
    ).is_success
    held = report()
    assert held["reclaimable"] == base["reclaimable"]
    assert (
        "草稿" in next(x for x in held["repeated"] if x["hash"] == ref["hash"])["keep"]
    )


def test_distinct_recipients_have_independent_versions(client):
    def sent(to):
        msg = EmailMessage()
        msg["Subject"] = "合同"
        msg["From"] = "me@nas.example"
        msg["To"] = to
        msg.set_content("随附合同")
        msg.add_attachment(
            to.encode(),
            maintype="application",
            subtype="octet-stream",
            filename="合同.txt",
        )
        with store.db(True) as c:
            mid = mail.ingest(c, msg.as_bytes(), "local", "sent", True)
            return {"mid": mid, "hash": store.get(c, mid, "mail")["files"][0]["hash"]}

    first = sent("a@example.net")
    sent("b@example.net")
    assert client.post("library/versions", json=first).json()["items"] == []


def test_compact_replay_and_attention(client):
    mid = receive_notice(client, "服务报价", "服务费 120 元")
    d = workspace(client)

    def delta():
        return client.get(
            "workspace",
            params={"epoch": d["epoch"], "since": d["checkpoint"], "compact": 1},
        ).json()

    task = client.put(
        "records/task/scheduled", json={"title": "跟进报价", "source": mid}
    ).json()
    diff = delta()
    assert diff["task"] == [task] and not diff["event"]
    assert workspace(client)["account"] == diff["account"]
    assert client.put("records/task/scheduled", json=dict(task, delete=True)).is_success
    assert delta()["removed"]["task"] == ["scheduled"] and not delta()["task"]
    changed = receive_notice(client, "服务报价（更新）", "服务费 150 元")
    req = {
        "epoch": d["epoch"],
        "events": [],
        "drafts": [{"id": "local", "source": mid, "cursor": d["cursor"]}],
    }
    row = client.post("sync/attention", json=req).json()["changes"][0]
    assert (
        row["latest"]["id"] == changed
        and row["original"]["id"] == mid
        and "files" not in row["latest"]
    )
    assert client.post("sync/attention", json=dict(req, epoch="old")).json() == {
        "reset": True,
        "changes": [],
    }
    assert not client.get(
        "workspace", params={"compact": 1, "since": d["checkpoint"], "epoch": "old"}
    ).json()["delta"]


def model_setup17(client, monkeypatch):
    from server import models

    monkeypatch.setattr(models, "probe", lambda *args: None)
    for slot in ("localModel", "cloudModel"):
        client.post(
            "models/" + slot,
            json={
                "url": "https://model.example/v1",
                "limit": 8,
                "model": "mock",
                "inputRate": 1,
                "outputRate": 2,
                "autoProbe": True,
            },
        ).raise_for_status()
    a = workspace(client)["account"][0]
    client.put(
        "records/account/local",
        json=dict(
            a,
            routes={
                "summary": "localModel",
                "reply": "cloudModel",
                "task": "localModel",
            },
        ),
    ).raise_for_status()
    mid = receive_notice(
        client,
        "服务报价",
        "合同编号 C-235，合同金额 120 元，交付日期 2030-07-12。暂未批准这笔款项。",
    )
    return {
        "id": mid,
        "rev": client.get("mail/" + mid).json()["rev"],
        "slot": "localModel",
        "modelRev": 1,
        "policyRev": 1,
        "action": "summary",
        "structured": True,
    }


def test_model_recovery_and_cache_cost(client, monkeypatch):
    from server import models

    req = model_setup17(client, monkeypatch)
    calls = []

    def mock(cfg, key, instructions, body):
        calls.append(body)
        if cfg["id"] == "cloudModel":
            raise models.HTTPException(504, "连接超时")
        return json.dumps(
            {
                "items": [
                    {
                        "kind": "重点",
                        "text": "暂未批准",
                        "index": 1,
                        "quote": "暂未批准这笔款项",
                    }
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(models, "model_call", mock)
    cloud = dict(req, slot="cloudModel", action="reply", structured=False)
    assert client.post("agent", json=cloud).status_code == 504
    assert client.post("agent", json=cloud).status_code == 503
    assert client.post("agent", json=req).json()["claims"][0]["verified"]
    assert client.post("agent", json=req).json()["cached"]
    assert len(calls) == 2
    data = {m["id"]: m for m in workspace(client)["model"]}
    row = data["localModel"]["meter"][0]
    assert row["hits"] == row["requests"] == 1
    assert row["price"] == pytest.approx(
        (row["input_chars"] + 2 * row["output_chars"]) / 10000
    )
    assert data["cloudModel"]["health"]["retry"] > store.now()
    assert client.post("models/cloudModel/recheck", json={"rev": 0}).status_code == 409
    assert client.post("models/cloudModel/recheck", json={"rev": 1}).is_success
    assert not any(m["health"].get("issue") for m in workspace(client)["model"])
    assert len(calls) == 2 and not workspace(client)["deliveries"]


def test_model_validates_actions_and_clause_conflicts(client, monkeypatch):
    from server import models

    req = model_setup17(client, monkeypatch)
    row = {"kind": "待办", "text": "批准这笔款项", "index": 1, "quote": "批准这笔款项"}
    monkeypatch.setattr(
        models, "model_call", lambda *args: json.dumps({"items": [row]})
    )
    task = dict(req, action="task")
    assert not client.post("agent", json=task).json()["claims"][0]["verified"]
    row.update(text="1200 元", quote="合同金额 120 元")
    assert not client.post("agent", json=task).json()["claims"][0]["verified"]
    row["send"] = True
    assert client.post("agent", json=task).status_code == 422
    assert client.post("agent", json=dict(task, action="send")).status_code == 403
    row.clear()
    row.update(
        kind="变化", text="交付日期 2030-07-14", quote="交付日期 2030-07-14", index=2
    )
    mid = receive_notice(
        client, "服务报价更新", "合同编号 C-235，合同金额 160 元，交付日期 2030-07-14"
    )
    multi = dict(req, sources=[{"id": mid, "rev": 1}], question="有何变化？")
    result = client.post("agent", json=multi).json()
    assert result["claims"][0]["verified"]
    assert {x["label"] for x in result["contrasts"]} == {"交付日期", "合同金额"}
    assert not workspace(client)["deliveries"]


def test_rule_runs_and_invoices_are_reversible(client):
    base = {
        "account": "local",
        "title": "收发票",
        "sender": "notice@example.org",
        "enabled": True,
        "effect": "invoice",
    }
    for k in ("first", "second"):
        client.put("records/rule/" + k, json=base).raise_for_status()
    receive_notice(client, "新闻", "普通内容")
    first = receive_notice(client, "发票", "价税合计 100 元")
    second = receive_notice(client, "收据", "已支付 30 元")
    history = client.get("rules/history").json()
    assert len(history) == 2
    run = next(x for x in history if x["source"] == first)
    assert client.post("rules/undo/" + run["id"]).is_success
    assert client.post("rules/undo/" + run["id"]).status_code == 409
    group = next(x for x in workspace(client)["collection"] if "invoiceOwner" in x)
    assert group["members"] == [second + "/mail"]
    assert client.get("mail/" + first).is_success
    client.put(
        "records/rule/task-rule", json=dict(base, effect="desktop")
    ).raise_for_status()
    other = receive_notice(client, "版本复核", "请查看")
    log = next(x for x in client.get("rules/history").json() if x["source"] == other)
    task = next(t for t in workspace(client)["task"] if t["id"] == log["task"])
    assert client.put(
        "records/task/" + task["id"], json=dict(task, title="已调整")
    ).is_success
    assert client.post("rules/undo/" + log["id"]).status_code == 409
    assert client.get("mail/" + other).json()["star"]


def test_priority_preference_and_correction(client):
    rule = {
        "account": "local",
        "title": "本地址",
        "sender": "notice@example.org",
        "enabled": True,
        "effect": "priority",
        "level": 1,
        "exactSender": True,
    }
    client.put("records/rule/narrow", json=rule).raise_for_status()
    client.put(
        "records/rule/broad",
        json=dict(rule, title="所有", sender="example.org", level=3, exactSender=False),
    ).raise_for_status()
    mid = receive_notice(client, "新消息", "资料")
    m = client.get("mail/" + mid).json()
    assert m["priority"] == 1 and m["priorityTrail"][0]["rule"] == "narrow"
    changed = client.put("records/mail/" + mid, json=dict(m, priority=0)).json()
    assert changed["priorityTrail"][0]["old"] == 1
    assert (
        client.post(
            "rules/undo/" + client.get("rules/history").json()[0]["id"]
        ).status_code
        == 409
    )


def test_automatic_translation_scoped_and_manual_recovery(client, monkeypatch):
    from server import automatic, models

    model_setup17(client, monkeypatch)
    a = workspace(client)["account"][0]
    rule = {
        "title": "翻译",
        "sender": "notice@example.org",
        "effect": "translation",
        "account": a["id"],
        "enabled": True,
        "exactSender": True,
    }
    path = "records/rule/translate"
    assert client.put(path, json=rule).status_code == 403
    a = client.put(
        "records/account/local", json=dict(a, routes={"translate": "localModel"})
    ).json()
    assert client.put(path, json=rule).status_code == 409
    rule.update(confirmedTranslation=True, policyRev=a["policyRev"], modelRev=1)
    for k in ("translate", "same"):
        client.put("records/rule/" + k, json=rule).raise_for_status()
    calls = []

    def translate(cfg, key, instr, text):
        calls.append(text)
        assert cfg["id"] == "localModel"
        return "收到通知"

    monkeypatch.setattr(models, "model_call", translate)
    receive_notice(client, "Status", "Unrelated", address="xnotice@example.org")
    receive_notice(client, "Hello", "Review this")
    automatic.translate_one()
    automatic.translate_one()
    assert calls == ["Hello\nReview this\n"]
    history = client.get("rules/history").json()
    assert len(history) == 1 and "translation" not in history[0]
    job = history[0]["id"]
    assert client.get("rules/translation/" + job).json()["text"] == "收到通知"
    client.post("rules/undo/" + job).raise_for_status()
    assert client.get("rules/translation/" + job).status_code == 404
    receive_notice(client, "Another", "Do not transmit")
    client.put("records/account/local", json=dict(a, routes={})).raise_for_status()
    automatic.translate_one()
    assert len(calls) == 1 and not workspace(client)["deliveries"]


def test_idle_push_and_fallback(client, monkeypatch):
    import threading

    from server import push

    a = mailbox13()
    a = client.post(
        "accounts/" + a["id"] + "/manage",
        json={"rev": a["rev"], "action": "push", "enabled": True},
    ).json()

    class IMAP:
        caps = b"IMAP4rev1 IDLE"

        def __init__(self):
            self.sent = []
            self.chunks = [b"+ idl", b"ing\r\n* 4 EXISTS\r\n"]

        def capability(self):
            return "OK", [self.caps]

        def select(self, name, readonly):
            assert name == "INBOX" and readonly
            return "OK", []

        def socket(self):
            return self

        def sendall(self, b):
            self.sent.append(b)

        def settimeout(self, n):
            pass

        def recv(self, n):
            return self.chunks.pop(0)

        def shutdown(self):
            pass

    box = IMAP()
    arrivals = []
    monkeypatch.setattr(mail, "imap", lambda *args: box)
    monkeypatch.setattr(mail, "sync", arrivals.append)
    push.watch(a, threading.Event())
    assert arrivals == [a["id"]] and box.sent == [b"NASIDLE IDLE\r\n", b"DONE\r\n"]
    box.caps = b"IMAP4rev1"
    push.watch(a, threading.Event())
    assert "轮询" in push.status(a)["label"] and len(arrivals) == 1
    assert not push.active(dict(a, paused=True))
    push.states.pop(a["id"])


def test_nas_budgets_and_uploads(client):
    from server.resources import blocked

    p = client.get("resources").json()["plan"]
    cfg = dict(p, start=22, end=6, cpu=80, memory=70, uploadMB=1, batch=10)
    r = client.put("resources", json=cfg)
    assert r.is_success and r.json()["plan"]["rev"] == 1
    assert client.put("resources", json=cfg).status_code == 412
    for hour in (23, 0, 5):
        assert not blocked(cfg, {"hour": hour, "cpu": 50, "memory": 50})
    for hour, cpu, mem in [(6, 30, 30), (10, 20, 20), (0, 80, 40), (0, 30, 70)]:
        assert blocked(cfg, {"hour": hour, "cpu": cpu, "memory": mem})
    assert (
        client.put("resources", json=dict(cfg, rev=1, uploadMB=26)).status_code == 400
    )
    raw = b"x" * (1024**2 + 1)
    assert client.post("uploads", files={"file": ("a.bin", raw)}).status_code == 413
    parts = [
        hashlib.sha256(raw[i : i + 524288]).hexdigest()
        for i in range(0, len(raw), 524288)
    ]
    assert (
        client.post(
            "uploads/prepare",
            json={
                "hash": hashlib.sha256(raw).hexdigest(),
                "size": len(raw),
                "parts": parts,
            },
        ).status_code
        == 413
    )


def test_burst_drains_while_history_paused(client, monkeypatch):
    from contextlib import nullcontext

    from server import resources

    a = mailbox13()
    with store.db(True) as c:
        store.save(c, "account", dict(a, mapping={"inbox": "INBOX"}))
        c.execute("insert into folder_marks values('studio','INBOX','1',2)")

    class Gateway:
        def select(self, name, readonly):
            return "OK", []

        def response(self, name):
            return "OK", [b"1"]

        def uid(self, cmd, key, *args):
            if cmd == "search":
                return "OK", [b" ".join(str(i).encode() for i in range(1, 46))]
            return "OK", [(b"", f"Subject: burst {key}\r\n\r\nhello".encode())]

    monkeypatch.setattr(mail, "imap", lambda *a: nullcontext(Gateway()))
    monkeypatch.setattr(mail, "_catchup", {})
    monkeypatch.setattr(resources, "blocked", lambda *a: "暂停")
    tick = store.now()
    monkeypatch.setattr(mail, "now", lambda: tick)
    mail.sync("studio")
    assert not mail.due_arrivals()
    tick += 5000
    assert mail.due_arrivals() == ["studio"]
    mail.sync("studio")
    tick += 5000
    assert not mail.due_arrivals()
    messages = client.get("search?account=studio&page=true").json()
    assert messages["total"] == 43
    assert {m["subject"] for m in messages["items"]} == {
        f"burst {n}" for n in range(3, 46)
    }


def test_paused_backfill_new_arrivals_and_generation(client, monkeypatch):
    from server import folders

    a = mailbox13()

    class Inbox:
        gen = b"4"

        def __init__(self):
            self.remote = [1, 2, 3, 4, 5]

        def select(self, name, readonly):
            return "OK", []

        def response(self, name):
            return "OK", [self.gen]

        def uid(self, cmd, *args):
            if cmd == "search":
                return "OK", [" ".join(map(str, self.remote)).encode()]
            uid = args[0]
            m = EmailMessage()
            m["From"] = "supplier@example.org"
            m["Subject"] = (
                "new quote" if self.gen == b"5" and uid == "1" else "mail-" + uid
            )
            m.set_content("Reference details")
            return "OK", [(b"FLAGS ()", m.as_bytes())]

    box = Inbox()

    def pull(paused=False):
        return folders.pull(
            box, a, "INBOX", "inbox", mail.ingest, 2, "暂停" if paused else ""
        )

    assert pull(True)["remaining"] == 4
    box.remote.append(6)
    latest = pull(True)
    assert latest["fetched"] == 1 and latest["remaining"] == 4
    assert pull()["remaining"] == 2 and pull()["remaining"] == 0
    old = next(x for x in workspace(client)["mail"] if x["subject"] == "mail-1")
    client.put(
        "records/mail/" + old["id"], json=dict(old, star=True, note="private")
    ).raise_for_status()
    box.gen = b"5"
    box.remote = [1, 2]
    assert pull()["rebuilt"]
    with store.db() as c:
        assert (
            c.execute(
                "select count(*) from locations where account='studio'"
            ).fetchone()[0]
            == 2
        )
        mid = c.execute(
            "select mid from locations where account='studio' and uid=1"
        ).fetchone()[0]
        new = store.get(c, mid, "mail")
        assert new["subject"] == "new quote" and not new.get("note") and not new["star"]
        assert store.get(c, old["id"], "mail")["note"] == "private"
    assert pull()["fetched"] == 0


def test_recipient_preference_and_group_proof(client):
    account = mailbox13()
    a = client.put(
        "records/account/studio",
        json=dict(account, accountGroup="工作", alias="sales@example.net"),
    ).json()
    b = next(x for x in workspace(client)["account"] if x["id"] == "local")
    b = client.put("records/account/local", json=dict(b, accountGroup="生活")).json()
    for x in (a, b):
        saved = client.post(
            "accounts/" + x["id"] + "/identities",
            json={
                "rev": x["rev"],
                "identity": x.get("alias") or x["address"],
                "recipient": "CLIENT@example.org",
            },
        ).json()
        assert saved["preferredFrom"]["client@example.org"] == (
            x.get("alias") or x["address"]
        )
    source = receive_notice(client, "项目资料", "核对", account="studio")
    d = {
        "account": "local",
        "to": "client@example.org",
        "subject": "分享",
        "body": "核对",
        "citations": [{"id": source}],
    }
    result = client.post("drafts/sources", json=d).json()
    assert result["sources"][0]["cross"] and result["sources"][0]["group"] == "工作"
    path = "records/draft/group1"
    m = client.put(path, json=d).json()
    assert client.post("send-intents", json=dict(m, confirmed=True)).status_code == 409
    m = client.put(path, json=dict(m, sourceCheck=result["proof"])).json()
    assert client.post("send-intents", json=dict(m, confirmed=True)).is_success
    other = next(x for x in workspace(client)["account"] if x["id"] == "studio")
    updated = client.put(
        "records/account/studio", json=dict(other, accountGroup="采购", alias="")
    ).json()
    assert not updated["preferredFrom"]
    due()
    mail.deliver()
    assert workspace(client)["deliveries"][0]["state"] == "cancelled"


def test_distinct_folder_paths_and_missing_archive(client, monkeypatch):
    monkeypatch.setattr(mail, "sync", lambda _: None)
    from server import folders

    class Box:
        def list(self):
            return "OK", [
                b'() "/" "Personal/Sent"',
                b'() "/" "Work/Sent"',
                b'() "/" "Work/Sent"',
                b'(\\Noselect) "/" "Archive"',
            ]

    entries = folders.discover(Box())
    assert [r["wire"] for r in entries if r["role"] == "sent"] == [
        "Personal/Sent",
        "Work/Sent",
    ]
    assert not any(r["role"] == "archive" for r in entries)
    a = mailbox13()
    a = client.put("records/account/studio", json=dict(a, accountGroup="工作")).json()
    with store.db(True) as c:
        a = store.save(c, "account", dict(a, catalog=entries))
    select = {
        "action": "mapping",
        "rev": a["rev"],
        "mapping": {"inbox": "INBOX", "sent": "Work/Sent"},
    }
    url = "accounts/studio/manage"
    assert (
        client.post(
            url,
            json=dict(select, mapping={**select["mapping"], "archive": "Work/Sent"}),
        ).status_code
        == 400
    )
    assert client.post(url, json=select).json()["mapping"] == select["mapping"]


def test_preview_images_no_extraction(client):
    image = next(
        r
        for r in client.get("library").json()["items"]
        if r["file"]["name"].lower().endswith(".jpg")
    )
    ref = {"mid": image["id"], "hash": image["file"]["hash"]}
    assert client.post("library/text", json=ref).status_code == 415
    assert client.post("library/compare", json={"left": ref, "right": ref}).json()[
        "visual"
    ]
    with store.db() as c:
        assert not c.execute(
            "select 1 from file_text where hash=?", (ref["hash"],)
        ).fetchone()
    assert client.get("files/" + ref["hash"]).content.startswith(b"\xff\xd8")


def test_scoped_files_and_disable_preview(client):
    a = mailbox13()

    def add(account):
        m = EmailMessage()
        m["From"] = "receipts@example.org"
        m["Subject"] = "Shared quote"
        m.set_content("accompanying letter")
        m.add_attachment(
            b"same document",
            maintype="application",
            subtype="octet-stream",
            filename="ref.txt",
        )
        with store.db(True) as c:
            mid = mail.ingest(c, m.as_bytes(), account)
            return store.get(c, mid, "mail")

    b = add("studio")
    x = add("local")
    file = x["files"][0]
    h = file["hash"]
    assert b["files"][0]["hash"] == h
    paths = ["files/" + h + s for s in ("", "/manifest", "/parts/0")]
    for path in paths:
        assert client.get(path).status_code == 403
        assert client.get(path, params={"mid": b["id"]}).is_success
    assert client.put(
        "records/profile/p",
        json={"account": "studio", "addresses": ["buyer@example.org"]},
    ).is_success
    path = "records/recipientGroup/team"
    group = {
        "account": "studio",
        "title": "财务",
        "addresses": ["buyer@example.org", "Buyer@example.org"],
    }
    assert not client.put(path, json=dict(group, addresses=["a,b"])).is_success
    saved = client.put(path, json=group).json()
    assert saved["addresses"] == ["buyer@example.org"]
    assert client.put(path + "2", json=group).status_code == 409
    assert not client.put(path, json=dict(saved, account="local")).is_success
    receive_notice(client, "出差发票", "发票号 F12345 合计 89.00 元", account="studio")
    assert client.post("invoices", json={}).json()["totals"] == {"CNY": "89.00"}
    impact = client.get("accounts/studio/impact").json()
    assert impact["recipientGroup"] == 1
    req = {
        "action": "disable",
        "version": impact["version"],
        "rev": a["rev"],
        "discard": ["profile", "recipientGroup"],
    }
    receive_notice(client, "新增通知", "请核对", account="studio")
    assert client.post("accounts/studio/manage", json=req).status_code == 409
    assert client.post(
        "accounts/studio/manage",
        json=dict(req, version=client.get("accounts/studio/impact").json()["version"]),
    ).is_success
    assert not workspace(client)["profile"] and not workspace(client)["recipientGroup"]
    assert client.put(path + "3", json=group).status_code == 409
    assert client.post("invoices", json={}).json()["totals"] == {}
    for path in paths:
        assert client.get(path, params={"mid": b["id"]}).status_code == 403
        assert client.get(path, params={"mid": x["id"]}).is_success
    assert (
        client.post("library/text", json={"mid": b["id"], "hash": h}).status_code == 403
    )
    assert client.post("exports", json={"ids": [b["id"]]}).status_code == 403
    assert client.post(
        "library/bundle", json={"files": [{"mid": x["id"], "hash": h}]}
    ).is_success


def test_expense_pause_resume_and_stale_sources(client):
    from concurrent.futures import ThreadPoolExecutor

    first = receive_notice(client, "出差发票", "发票号 F12345 合计 89.00 元")
    request = {
        "scope": {"account": "local", "after": 0, "before": 0},
        "expected": 2,
        "title": "出行报销",
        "nonce": store.uid(),
        "confirmed": True,
    }
    check = lambda data: client.post("expenses/preview", json=data).json()["plan"]
    p = check(request)
    assert p["missing"] == 1 and p["totals"] == {"CNY": "89.00"}
    assert not client.get("expenses").json()
    task = client.post("expenses/collect", json=dict(request, proof=p["proof"])).json()
    step = {
        "id": task["id"],
        "rev": task["rev"],
        "proof": p["proof"],
        "confirmed": True,
    }
    assert client.post("expenses/draft", json=step).status_code == 409
    receive_notice(client, "住宿发票", "发票号 F77777 合计 110.00 元")
    assert client.post("expenses/collect", json=step).status_code == 409
    plan = check(step)
    args = dict(step, proof=plan["proof"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda _: client.post("expenses/collect", json=args).json(), range(2)
            )
        )
        assert (
            results[0]["collection"] == results[1]["collection"] == task["collection"]
        )
        args["rev"] = results[0]["rev"]
        saved = list(
            pool.map(
                lambda _: client.post("expenses/draft", json=args).json(), range(2)
            )
        )
    assert saved[0]["id"] == saved[1]["id"] and "199.00" in saved[0]["body"]
    assert not saved[0]["to"] and not workspace(client)["deliveries"]

    edit = client.put(
        "records/draft/" + saved[0]["id"],
        json=dict(saved[0], to="finance@example.org", body="手动补充"),
    ).json()
    client.put(
        "invoices/" + first + "/0",
        json={"rev": 0, "choice": "include", "amount": "95.00", "currency": "CNY"},
    ).raise_for_status()
    assert (
        client.post("send-intents", json=dict(edit, confirmed=True)).status_code == 409
    )
    assert (
        next(t for t in workspace(client)["draft"] if t["id"] == edit["id"])["body"]
        == "手动补充"
    )
    assert not workspace(client)["deliveries"]


def test_manual_archive_history(client, monkeypatch):
    from server import agent

    a = add(client, "项目纪要", "A")
    b = add(client, "旧邮件", "B")
    client.put("records/mail/" + b["id"], json=dict(b, box="trash")).raise_for_status()
    epoch = workspace(client)["epoch"]
    ops = [
        {
            "op": "archive" + m["id"],
            "kind": "mail",
            "id": m["id"],
            "action": "edit",
            "epoch": epoch,
            "base": {"box": box},
            "patch": {"box": "archive"},
        }
        for m, box in [(a, "inbox"), (b, "trash")]
    ]
    for _ in range(2):
        result = client.post("operations", json={"items": ops}).json()
        assert all(r["state"] == "applied" for r in result["results"])
    (receipt,) = client.get("agent/history").json()
    key = receipt["id"]
    assert client.get("agent/history", params={"plan": key}).json() == [receipt]
    assert any(
        x.get("archivePlan") and x["source"] == key
        for x in workspace(client)["activity"]
    )
    path = "agent/plans/" + key + "/undo"
    with monkeypatch.context() as mp:
        mp.setattr(agent, "now", lambda: receipt["until"] + 1)
        assert client.post(path, json={}).status_code == 410
    client.post(path, json={}).raise_for_status()
    assert client.get("mail/" + a["id"]).json()["box"] == "inbox"
    assert client.get("mail/" + b["id"]).json()["box"] == "trash"
    assert not client.get("rules/suggestions").json()


def test_model_pool_manual_consent(client, monkeypatch):
    from server import models

    req = model_setup17(client, monkeypatch)
    calls = []

    def mock(cfg, *args):
        calls.append(cfg["id"])
        return "ok"

    monkeypatch.setattr(models, "model_call", mock)
    url = "models/cloudModel2"
    cfg = {
        "model": "small",
        "limit": 5,
        "url": "https://model.example/v1",
        "capabilities": ["reply"],
        "inputRate": 0.1,
    }
    client.post(url, json=cfg).raise_for_status()

    def policy(**kwargs):
        account = workspace(client)["account"][0]
        return client.put("records/account/local", json=dict(account, **kwargs))

    req.update(
        action="reply",
        structured=False,
        slot="cloudModel2",
        confirmBackup=True,
        primaryRev=1,
    )
    assert client.post("agent", json=req).status_code == 409
    assert (
        policy(
            backups={"summary": {"slot": "cloudModel2", "mode": "limited"}}
        ).status_code
        == 409
    )
    rule = {"slot": "cloudModel2", "mode": "limited"}
    a = policy(backups={"reply": rule}).json()
    req["policyRev"] = a["policyRev"]
    assert client.post("agent", json=req).status_code == 409
    a = policy(backups={"reply": dict(rule, mode="cost")}).json()
    req.update(
        policyRev=a["policyRev"],
        backupReason=workspace(client)["account"][0]["suggestions"]["reply"]["reason"],
    )
    assert client.post("agent", json=dict(req, confirmBackup=False)).status_code == 409
    assert not calls
    assert client.post("agent", json=req).is_success
    assert calls == ["cloudModel2"]
    main = next(m for m in workspace(client)["model"] if m["id"] == "cloudModel")
    client.post("models/cloudModel", json=dict(main, limit=0)).raise_for_status()
    assert client.post("agent", json=req).status_code == 409
    req.update(
        primaryRev=2,
        backupReason=workspace(client)["account"][0]["suggestions"]["reply"]["reason"],
    )
    assert client.post("agent", json=req).is_success
    client.post(url, json={"rev": 1, "remove": True}).raise_for_status()
    a = workspace(client)["account"][0]
    assert not a["backups"] and not a["suggestions"]
    assert client.post("agent", json=req).status_code == 409
    assert calls == ["cloudModel2", "cloudModel2"]


def test_research_quarterly_recheck_and_revocation(client):
    from server.research import ZONE, datetime

    a = mailbox13()

    def add_project(title, body, month):
        mid = receive_notice(client, title, body, account="studio")
        with store.db(True) as c:
            msg = store.get(c, mid, "mail")
            return store.save(
                c,
                "mail",
                dict(
                    msg,
                    date=int(datetime(2025, month, 1, tzinfo=ZONE).timestamp() * 1000),
                ),
            )

    add_project("东区复盘", "订单额 40 万元（含税）", 1)
    add_project("西区复盘", "订单额 38 万元（不含税）", 4)
    q = {
        "account": "studio",
        "year": 2025,
        "projects": ["东区", "西区"],
        "metric": "订单额",
    }

    def preview(data):
        return client.post("research/preview", json=data).json()

    report = preview(q)
    assert [r["quarter"] for r in report["rows"]] == [2, 1]
    assert "不含税" in report["rows"][0]["metrics"][0]["quote"]
    review = dict(q, proof=report["proof"], note="口径不同")
    saved = client.post("research/save", json=review).json()
    assert not preview(saved)["stale"]
    add_project("东区更正", "订单额 41 万元", 2)
    assert client.post("research/save", json=saved).status_code == 409
    updated = preview(saved)
    assert updated["stale"] and len(updated["rows"]) == 3
    assert client.post("research/save", json=updated).status_code == 409
    client.post("research/save", json=dict(updated, reviewed=True)).raise_for_status()
    client.post(
        "accounts/studio/manage", json={"action": "disable", "rev": a["rev"]}
    ).raise_for_status()
    assert client.post("research/preview", json=saved).status_code == 403
    (entry,) = client.get("research").json()
    assert not entry["scope"] and "note" not in entry
    assert client.post("research/remove", json=entry).is_success


def test_document_queue_rechecks_source_and_skips_images(client, monkeypatch):
    from server import documents, library, resources
    from server.research import ZONE, datetime

    a = mailbox13()
    monkeypatch.setattr(resources, "usage", lambda: {"hour": 9, "cpu": 5, "memory": 5})
    m = EmailMessage()
    m["From"] = "research@example.org"
    m["Subject"] = "季度材料"
    m.set_content("随附")
    m.add_attachment(
        b"East target 25", maintype="text", subtype="plain", filename="first.txt"
    )
    m.add_attachment(
        b"West target 90", maintype="text", subtype="plain", filename="second.txt"
    )
    m.add_attachment(b"not text", maintype="image", subtype="png", filename="test.png")
    with store.db(True) as c:
        mid = mail.ingest(c, m.as_bytes(), "studio")
        refs = [
            {"mid": mid, "hash": f["hash"]} for f in store.get(c, mid, "mail")["files"]
        ]
    assert client.post("documents", json={"files": refs}).json() == {
        "added": 2,
        "skipped": 1,
    }
    store.init()
    assert client.post("documents", json={"files": refs}).json()["added"] == 0
    assert documents.step()
    q = {
        "account": "studio",
        "metric": "target",
        "projects": ["East"],
        "documents": True,
        "year": datetime.now(ZONE).year,
    }
    (row,) = client.post("research/preview", json=q).json()["rows"]
    assert row["metrics"][0]["hash"] == refs[0]["hash"]
    assert not client.post("research/preview", json=dict(q, documents=False)).json()[
        "rows"
    ]
    extract = library.extracted

    def revoked(raw, name):
        client.post(
            "accounts/studio/manage", json={"rev": a["rev"], "action": "disable"}
        ).raise_for_status()
        return extract(raw, name)

    monkeypatch.setattr(library, "extracted", revoked)
    assert documents.step() and not documents.step()
    with store.db() as c:
        assert [x[0] for x in c.execute("select hash from file_text")] == [
            refs[0]["hash"]
        ]
    assert not client.get("library", params={"q": "target"}).json()["items"]


def test_notice_latest_and_retracted(client):
    a = mailbox13()
    mid = receive_notice(client, "Review", "latest", account="studio")
    path = "notices/mail/" + mid
    first = client.get(path).json()
    client.put(
        "records/mail/" + mid, json=dict(first, box="archive")
    ).raise_for_status()
    current = client.get(path).json()
    assert current["box"] == "archive" and current["rev"] > first["rev"]
    client.put(
        "records/mail/" + mid, json=dict(current, box="trash")
    ).raise_for_status()
    assert client.get(path).status_code == 410
    client.post(
        "accounts/studio/manage", json={"action": "disable", "rev": a["rev"]}
    ).raise_for_status()
    assert client.get(path).status_code == 403
    assert client.get("notices/account/studio").status_code == 400


def test_rehearsal_preserves_live_and_checks_inventory(client):
    from server.backup import copy_db, drill, verify

    client.post("send-intents", json=draft(client)).raise_for_status()
    source = store.DATA
    snapshot = source / "snapshot"
    copy_db(source, snapshot)
    meta = verify(snapshot)
    assert meta["inventory"]["outstanding"] == 1
    assert drill(snapshot)["inventory"]["outstanding"] == 0
    assert (
        store.DATA == source and workspace(client)["deliveries"][0]["state"] == "hold"
    )
    meta["inventory"]["blobs"] += 1
    (snapshot / "manifest.json").write_text(json.dumps(meta))
    with pytest.raises(ValueError):
        drill(snapshot)
    assert store.DATA == source


def test_external_calendar_and_mail_share_occurrences(client):
    def payload(seq, detail):
        return (
            "BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:series@example.org\nORGANIZER:mailto:host@example.org\nSUMMARY:Design review\nSEQUENCE:"
            + str(seq)
            + "\n"
            + detail
            + "\nEND:VEVENT\nEND:VCALENDAR"
        ).encode()

    def request(raw, plan=None):
        opts = {"account": "local"}
        if plan:
            opts.update(
                proof=plan["proof"], confirmed=True, selected=plan["rows"][0]["id"]
            )
        return client.post(
            "calendars/" + ("apply" if plan else "preview"),
            params=opts,
            files={"file": ("test.ics", raw)},
        )

    initial = len(workspace(client)["event"])
    raw = payload(1, SERIES)
    plan = request(raw).json()
    assert (
        len(plan["rows"][0]["changes"]) == 3
        and len(workspace(client)["event"]) == initial
    )
    request(raw, plan).raise_for_status()
    assert request(raw, plan).status_code == 409
    rows = invite(client, SERIES)
    assert len(rows) == 3 and all(x["source"] and x["canReply"] for x in rows)
    assert request(raw).json()["rows"][0]["skip"]
    cancel = payload(
        2, "RECURRENCE-ID;TZID=America/New_York:20270314T090000\nSTATUS:CANCELLED"
    )
    view = request(cancel).json()
    assert len(view["rows"][0]["changes"]) == 1
    request(cancel, view).raise_for_status()
    assert len(invite(client, SERIES)) == 2
    assert not workspace(client)["deliveries"]


def test_web_push_opt_in_and_expiry(client, monkeypatch):
    from types import SimpleNamespace

    from server import webpush

    monkeypatch.setenv("NAS_TOKEN", "test-pairing-only")
    auth = {"Authorization": "Bearer test-pairing-only"}
    device = client.post("devices/pair", headers=auth, json={"name": "Test"}).json()
    headers = {"Authorization": "Bearer " + device["token"]}
    assert not client.get("web-push", headers=headers).json()["available"]
    monkeypatch.setenv("NAS_PUSH_CONTACT", "mailto:test@example.org")
    settings = client.get("web-push", headers=headers).json()
    calls = []

    def mock(url, **opts):
        calls.append(opts["content"])
        return SimpleNamespace(status_code=201 if len(calls) == 1 else 410)

    monkeypatch.setattr(webpush.httpx, "post", mock)
    req = {
        "enabled": True,
        "endpoint": "https://fcm.googleapis.com/fcm/send/fixture",
        "public": settings["public"],
    }
    client.post("web-push", json=req, headers=headers).raise_for_status()
    receive_notice(client, "Test", "content")
    webpush.tick()
    webpush.tick()
    assert calls == [b""]
    receive_notice(client, "More", "content")
    webpush.tick()
    assert not client.get("web-push", headers=headers).json()["active"]
    client.post("web-push", json=req, headers=headers).raise_for_status()
    client.delete("devices/" + device["id"], headers=auth).raise_for_status()
    receive_notice(client, "Do not push", "content")
    webpush.tick()
    assert calls == [b"", b""]


def test_caldav_review_push_pull_conflict(client, monkeypatch):
    from icalendar import Calendar

    from server import caldav

    monkeypatch.delenv("NAS_CALDAV_URL", raising=False)
    assert not client.get("caldav").json()["enabled"]
    monkeypatch.setenv("NAS_CALDAV_URL", "https://calendar.example/collection")
    state = {"raw": None, "etag": "", "writes": 0}

    def fake(cfg, method, path="", content=b"", headers=None):
        if method == "REPORT":
            data = "BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nSUMMARY:Imported\nUID:external-test\nDTSTART:20320201T070000Z\nDTEND:20320201T090000Z\nEND:VEVENT\nEND:VCALENDAR"
            return (
                f'<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response><propstat><prop><c:calendar-data>{data}</c:calendar-data></prop></propstat></response></multistatus>'.encode(),
                "",
            )
        assert path == "nasmail-caltest.ics"
        if method == "GET":
            return state["raw"], state["etag"]
        assert method == "PUT"
        if state["raw"]:
            assert headers["If-Match"] == state["etag"]
        else:
            assert headers["If-None-Match"] == "*"
        assert b"private" not in content and b"METHOD" not in content
        state.update(raw=content, etag='"new"', writes=state["writes"] + 1)
        return b"", ""

    monkeypatch.setattr(caldav, "request", fake)
    plan = client.post("caldav/scan", json={}).json()
    assert client.get("caldav").json()["info"]["pending"] == 1
    assert not any(e["title"] == "Imported" for e in workspace(client)["event"])
    client.post(
        "caldav/apply",
        json={
            "proof": plan["proof"],
            "selected": [plan["rows"][0]["id"]],
            "confirmed": True,
        },
    ).raise_for_status()
    assert client.post("caldav/scan", json={}).json()["rows"][0]["skip"]
    event = {
        "title": "Test",
        "start": 1958198400000,
        "end": 1958202000000,
        "details": "private",
        "place": "Hall",
    }
    client.put("records/event/caltest", json=event).raise_for_status()

    def sync(**kwargs):
        return client.post("caldav/share", json={"id": "caltest", "rev": 1, **kwargs})

    check = sync().json()
    assert not check["remote"] and not state["writes"]
    sync(confirmed=True, choice="local", proof=check["proof"]).raise_for_status()
    check = sync().json()
    state.update(etag='"edited"')
    assert sync(confirmed=True, choice="local", proof=check["proof"]).status_code == 409
    sync(
        confirmed=True, choice="local", proof=sync().json()["proof"]
    ).raise_for_status()
    edited = Calendar.from_ical(state["raw"])
    edited.walk("VEVENT")[0]["location"] = "Other location"
    state.update(raw=edited.to_ical(), etag='"changed"')
    sync(
        confirmed=True, choice="remote", proof=sync().json()["proof"]
    ).raise_for_status()
    assert (
        next(e for e in workspace(client)["event"] if e["id"] == "caltest")["place"]
        == "Other location"
    )
    assert state["writes"] == 2 and not workspace(client)["deliveries"]


def test_external_latest_version_wins_without_sequence(client):
    def event(title, stamp):
        return f"BEGIN:VEVENT\nSUMMARY:{title}\nUID:stable\nDTSTART:20320201T070000Z\nDTEND:20320201T090000Z\nLAST-MODIFIED:{stamp}\nEND:VEVENT\n"

    newest = event("Changed", "20320101T090000Z")
    oldest = event("Original", "20320101T070000Z")
    for parts in (newest + oldest, oldest + newest):
        raw = ("BEGIN:VCALENDAR\nVERSION:2.0\n" + parts + "END:VCALENDAR").encode()
        files = {"file": ("recent.ics", raw)}
        preview = client.post("calendars/preview?account=local", files=files).json()
        (row,) = preview["rows"]
        if parts.startswith(newest):
            assert row["changes"][0]["title"] == "Changed"
            client.post(
                "calendars/apply",
                params={
                    "account": "local",
                    "proof": preview["proof"],
                    "selected": row["id"],
                    "confirmed": True,
                },
                files=files,
            ).raise_for_status()
        else:
            assert row["skip"]


def test_desktop_offline_draft_replay_and_conflict(client):
    from desktop_store import Library

    mid = receive_notice(client, "Project Falcon", "terms for the tender")
    m = client.get("mail/" + mid).json()
    client.put(
        "records/mail/" + mid, json=dict(m, note="private comment")
    ).raise_for_status()
    snap = client.get("desktop/snapshot").json()
    path = store.DATA / "library.db"
    lib = Library(path)
    lib.unlock("mock-reader-pass")
    lib.accept(lib.profile, snap)
    assert lib.list("mail", "tender Falcon")[0]["id"] == mid
    assert "private comment" not in json.dumps(snap)
    draft = lib.stage(
        {
            "account": "local",
            "subject": "Project Falcon",
            "to": "client@example.org",
            "body": "independent draft",
        }
    )
    lib.lock()
    assert b"Project Falcon" not in path.read_bytes()
    with pytest.raises(ValueError):
        lib.unlock("bad-password")
    lib.unlock("mock-reader-pass")
    assert lib.list("draft")[0]["body"] == "independent draft"
    route = "desktop/drafts/" + draft["id"]
    saved = client.put(route, json=draft).json()
    assert saved["rev"] == 1 and client.put(route, json=draft).json() == saved
    lib.finish(draft, saved)
    second = lib.stage(dict(lib.list("draft")[0], body="edited offline"))
    client.put(
        "records/draft/" + saved["id"], json=dict(saved, body="other device")
    ).raise_for_status()
    assert client.put(route, json=second).status_code == 412
    lib.accept(lib.profile, client.get("desktop/snapshot").json())
    assert lib.list("draft")[0]["body"] == "edited offline"
    clone = lib.stage(second, True)
    assert client.put(route, json=dict(second, epoch="old")).status_code == 409
    client.put("desktop/drafts/" + clone["id"], json=clone).raise_for_status()
    assert not workspace(client)["deliveries"]
    assert {d["body"] for d in workspace(client)["draft"]} >= {
        "other device",
        "edited offline",
    }
    lib.revoke()
    lib.lock()
    lib.unlock("mock-reader-pass")
    assert lib.profile["revoked"] and not lib.list("mail")
    assert len(lib.pending) == 2


def test_reserved_delivery_prevents_nas_takeover(client, monkeypatch):
    a = mailbox13()
    with store.db(True) as c:
        a = store.save(c, "account", dict(a, smtpPort=465))
    draft_id = draft(client, "studio")
    monkeypatch.setenv("NAS_TOKEN", "test-only")
    device = client.post(
        "devices/pair",
        headers={"Authorization": "Bearer test-only"},
        json={"name": "Test phone"},
    ).json()
    auth = {"Authorization": "Bearer " + device["token"]}
    transfer = "direct/studio/transfer"
    owner = client.post(
        transfer, headers=auth, json={"take": True, "confirmed": True, "rev": a["rev"]}
    ).json()
    task = client.post("send-intents", headers=auth, json=draft_id).json()
    due()
    path = "direct/" + task["id"]
    claimed = client.post(path + "/claim", headers=auth, json={"reserve": True}).json()
    assert claimed["offlineUntil"] == claimed["claimedAt"] + 12 * 3600000
    assert client.post(path + "/claim", headers=auth).status_code == 409
    assert (
        client.post(
            transfer,
            headers=auth,
            json={"take": False, "confirmed": True, "rev": owner["rev"]},
        ).status_code
        == 409
    )
    monkeypatch.setattr(main, "now", lambda: claimed["offlineUntil"] - 1)
    assert (
        client.post(
            "send-intents/" + task["id"] + "/review", headers=auth, json={"sent": False}
        ).status_code
        == 409
    )
    assert client.post(
        path + "/receipt", headers=auth, json={"outcome": "failed"}
    ).is_success
    assert (
        client.post(
            path + "/receipt", headers=auth, json={"outcome": "accepted"}
        ).status_code
        == 409
    )
    assert not client.get("workspace", headers=auth).json()["draft"][0].get("locked")
    assert client.post(
        transfer,
        headers=auth,
        json={"take": False, "confirmed": True, "rev": owner["rev"]},
    ).is_success


def test_review_drafts_atomic_and_stale(client):
    w = workspace(client)
    a, b, *_ = w["mail"]

    def row(m):
        return {
            "source": m["id"],
            "rev": m["rev"],
            "to": m["address"],
            "body": "已收到，我会核对。",
        }

    data = {"cursor": w["cursor"], "items": [row(a), row(b)]}
    path = "drafts/replies"
    wrong = dict(row(b), to="someone@example.org")
    assert client.post(path, json=dict(data, items=[row(a), wrong])).status_code == 409
    assert not workspace(client)["draft"]
    assert client.post(path, json=data).is_success
    assert client.post(path, json=data).status_code == 409
    final = workspace(client)
    assert len(final["draft"]) == 2 and not final["deliveries"]
    assert {d["source"] for d in final["draft"]} == {a["id"], b["id"]}
    assert all(not m.get("done") for m in final["mail"])
    last = w["mail"][-1]
    incoming = EmailMessage()
    incoming["From"] = "update@example.org"
    incoming["Subject"] = "补充说明"
    incoming.set_content("以今天的新数据为准。")
    with store.db(True) as c:
        mail.ingest(c, incoming.as_bytes(), "local", parent=last["id"])
    assert client.post(path, json=dict(data, items=[row(last)])).status_code == 409
    assert len(workspace(client)["draft"]) == 2


def test_invitation_follow_only_after_local_acceptance(client):
    t = store.now() + 3 * 86400000
    event = client.put(
        "records/event/track",
        json={"title": "演示审稿", "start": t, "end": t + 3600000, "offset": 1},
    ).json()
    path = "events/track/organize"
    args = {
        "account": "local",
        "to": "proof@example.org",
        "method": "REQUEST",
        "rev": event["rev"],
        "follow": True,
    }
    preview = client.post(path, json=args).json()
    confirmed = dict(args, preview=preview, confirmed=True)
    intent = client.post(path, json=confirmed).json()
    assert client.post("send-intents/" + intent["id"] + "/cancel", json={}).is_success
    assert not any(t.get("eventId") == "track" for t in workspace(client)["task"])
    assert client.post(path, json=confirmed).is_success
    due()
    mail.deliver()
    tasks = [t for t in workspace(client)["task"] if t.get("eventId") == "track"]
    assert len(tasks) == 1
    assert (
        tasks[0]["lane"] == "waiting"
        and tasks[0]["tracking"][0]["address"] == "proof@example.org"
    )

    latest = next(e for e in workspace(client)["event"] if e["id"] == "track")
    cancel = dict(args, rev=latest["rev"], method="CANCEL", follow=False)
    preview = client.post(path, json=cancel).json()
    assert client.post(
        path, json=dict(cancel, preview=preview, confirmed=True)
    ).is_success
    due()
    mail.deliver()
    assert next(t for t in workspace(client)["task"] if t["id"] == tasks[0]["id"])[
        "done"
    ]


def test_office_structure_and_cached_values(client):
    def upload(name, parts):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            for path, text in parts.items():
                archive.writestr(path, text)
        msg = EmailMessage()
        msg["Subject"] = "带附件的来信"
        msg["From"] = "office@example.org"
        msg.set_content("请查看附件")
        msg.add_attachment(
            stream.getvalue(),
            maintype="application",
            subtype="octet-stream",
            filename=name,
        )
        with store.db(True) as c:
            mid = mail.ingest(c, msg.as_bytes(), "local")
            f = store.get(c, mid)["files"][0]
        ref = {"mid": mid, "hash": f["hash"]}
        result = client.post("library/text", json=ref).json()
        assert client.post("library/text", json=ref).json() == result
        return result

    x = upload(
        "报价.xlsx",
        {
            "xl/workbook.xml": '<workbook xmlns:r="urn:rid"><sheets><sheet name="春季核价" r:id="r1"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet3.xml"/></Relationships>',
            "xl/sharedStrings.xml": "<sst><si><t>印刷总额</t></si></sst>",
            "xl/worksheets/sheet3.xml": '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>8*2</f><v>16</v></c><c r="D1"><f>2+3</f></c></row></sheetData></worksheet>',
        },
    )
    assert x["sections"][0]["label"] == "春季核价"
    assert (
        "A1 印刷总额" in x["text"]
        and "C1 16（缓存值）" in x["text"]
        and "公式无缓存值" in x["text"]
    )
    assert (
        client.get("library?q=印刷总额").json()["items"][0]["file"]["name"]
        == "报价.xlsx"
    )
    slides = upload(
        "提案.pptx",
        {
            f"ppt/slides/slide{i}.xml": f"<slide><p><t>{i}</t></p></slide>"
            for i in [11, 2, 1]
        },
    )
    assert [s["text"] for s in slides["sections"]] == ["1", "2", "11"]
    doc = upload(
        "纪要.docx",
        {
            "word/document.xml": '<document><p><t>议题</t><br type="page"/><t>决定</t></p></document>'
        },
    )
    assert doc["pages"] == 2 and doc["sections"][1]["text"] == "决定"


def test_model_catalog_scope(client, monkeypatch):
    import httpx

    from server import models

    requests = []

    def mock_list(url, **kwargs):
        requests.append((url, kwargs["headers"]))
        return httpx.Response(
            200,
            request=httpx.Request("GET", url),
            json={"data": [{"id": "small"}, {"id": "large"}, {"id": "small"}]},
        )

    monkeypatch.setattr(models.httpx, "get", mock_list)
    monkeypatch.setattr(models, "probe", lambda *a: None)
    base = "https://models.example.org/v1"
    path = "models/cloudModel"
    saved = client.post(
        path,
        json={
            "url": base + "/chat/completions",
            "key": "demo",
            "model": "small",
            "limit": 40,
        },
    ).json()
    assert saved["url"] == base
    for url, expected in [
        (base, {"Authorization": "Bearer demo"}),
        ("https://other.example.org/v1", {}),
    ]:
        r = client.post(path + "/catalog", json={"url": url, "rev": saved["rev"]})
        assert r.json() == {"models": ["large", "small"]}
        assert requests[-1] == (url + "/models", expected)
    assert (
        client.post(
            path + "/catalog", json={"url": "http://cloud.example.org"}
        ).status_code
        == 400
    )
    assert (
        client.post(path + "/catalog", json={"url": base, "rev": 0}).status_code == 412
    )
    assert len(requests) == 2
    assert workspace(client)["model"][0]["rev"] == saved["rev"]


def test_custom_mail_transport(client, monkeypatch):
    import imaplib

    events = []

    class Channel:
        capabilities = ("ID",)

        def __init__(self, host, port, **kwargs):
            events.append(
                (
                    host,
                    port,
                    "tls"
                    if kwargs.get("context") or kwargs.get("ssl_context")
                    else "upgrade",
                )
            )

        def starttls(self, **kwargs):
            assert kwargs.get("ssl_context") or kwargs.get("context")
            events.append("encrypted")

        def login(self, name, value):
            assert name == "team" and value == "sample"
            events.append("login")

        def xatom(self, cmd, args):
            events.append(cmd)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

    monkeypatch.setattr(imaplib, "IMAP4", Channel)
    monkeypatch.setattr(imaplib, "IMAP4_SSL", Channel)
    monkeypatch.setattr(smtplib, "SMTP_SSL", Channel)
    monkeypatch.setattr(smtplib, "SMTP", Channel)
    monkeypatch.setattr(mail, "sync", lambda *args: None)
    cfg = {
        "address": "me@example.org",
        "username": "team",
        "password": "sample",
        "imap": "imap.example.org",
        "imapPort": 143,
        "imapSecurity": "starttls",
        "smtp": "smtp.example.org",
        "smtpPort": 2465,
        "smtpSecurity": "tls",
    }
    assert (
        client.post("accounts/test", json=dict(cfg, imapSecurity="plain")).status_code
        == 400
    )
    res = client.post("accounts", json=cfg)
    res.raise_for_status()
    assert "password" not in res.json() and res.json()["smtpSecurity"] == "tls"
    assert events == [
        ("imap.example.org", 143, "upgrade"),
        "encrypted",
        "login",
        ("smtp.example.org", 2465, "tls"),
        "login",
    ]
    events.clear()
    legacy = dict(cfg, imap="imap.163.com", imapPort=993, smtpPort=587)
    del legacy["imapSecurity"], legacy["smtpSecurity"]
    assert client.post("accounts/test", json=legacy).json() == {
        "imap": True,
        "smtp": True,
    }
    assert events == [
        ("imap.163.com", 993, "tls"),
        "login",
        "ID",
        ("smtp.example.org", 587, "upgrade"),
        "encrypted",
        "login",
    ]


def test_microsoft_find_and_cancel(client, monkeypatch):
    from types import SimpleNamespace

    from server import oauth

    app = "12345678-4321-1234-8765-123456789012"
    other = "12345678-4321-1234-8765-123456789013"
    path = "oauth/microsoft/discover"
    assert client.post(path, json={}).status_code == 403
    monkeypatch.setenv("MORR_PLATFORM", "windows")
    monkeypatch.setenv("MORR_SESSION", "test-client")
    client.headers["x-morr-app"] = "test-client"
    monkeypatch.setenv("MORR_MICROSOFT_CLIENT_ID", "not-configured")
    monkeypatch.setattr(oauth, "BUNDLED_MICROSOFT_ID", "")
    monkeypatch.setattr(oauth, "windows_cli", lambda: "example-cli")
    record = {
        "name": "Morr Mail",
        "id": app,
        "uris": [oauth.NATIVE_CALLBACK],
        "audience": "AzureADMultipleOrgs",
    }
    rows = [dict(record, uris=[]), dict(record, name="Another Client")]
    monkeypatch.setattr(
        oauth.subprocess,
        "run",
        lambda *a, **kw: SimpleNamespace(stdout=json.dumps(rows)),
    )
    assert client.post(path, json={"provider": "microsoft"}).status_code == 404
    rows.extend([record, dict(record, id=other)])
    assert client.post(path, json={"provider": "microsoft"}).status_code == 409
    rows.pop()
    assert client.post(path, json={"provider": "outlook"}).status_code == 404
    assert client.post(path, json={"provider": "microsoft"}).is_success
    monkeypatch.setenv("MORR_MICROSOFT_CLIENT_ID", other)
    assert oauth.config("microsoft")["client_id"] == app
    flow = client.post(
        "oauth/start", json={"address": "qa@example.org", "provider": "microsoft"}
    ).json()
    assert (
        client.post(
            "oauth/status", json=dict(flow, proof="bad", cancel=True)
        ).status_code
        == 410
    )
    assert client.post("oauth/status", json=dict(flow, cancel=True)).json() == {
        "cancelled": True
    }
    assert client.post("oauth/finish", json=flow).status_code == 410


def test_native_microsoft_auto_config(client, monkeypatch):
    from server import oauth

    default = "12345678-4321-1234-8765-123456789012"
    managed = "12345678-4321-1234-8765-123456789013"
    monkeypatch.setenv("MORR_PLATFORM", "android")
    monkeypatch.delenv("MORR_MICROSOFT_CLIENT_ID", raising=False)
    monkeypatch.setattr(oauth, "BUNDLED_MICROSOFT_ID", default)
    assert oauth.config("outlook")["client_id"] == default
    monkeypatch.setenv("MORR_MICROSOFT_CLIENT_ID", managed)
    assert oauth.config("microsoft")["client_id"] == managed
    assert all(x["ready"] and x["appSource"] == "device" for x in oauth.options())


def test_logout_preserves_history_and_invalidates_old_login(client, monkeypatch):
    from server import oauth

    a = mailbox13()
    monkeypatch.setenv("NAS_MICROSOFT_CLIENT_ID", "fixture")
    monkeypatch.setenv("NAS_MICROSOFT_CLIENT_SECRET", "fixture")
    flow = client.post(
        "oauth/start", json={"address": a["address"], "provider": "microsoft"}
    ).json()
    client.get(
        "http://testserver/oauth/callback",
        params={"state": flow["state"], "code": "fixture"},
    ).raise_for_status()
    path = "accounts/studio/logout"
    with store.db(True) as c:
        store.secret(c, "studio", "sample")
        store.secret(c, "local", "separate")
        mid = mail.ingest(c, b"Subject: history\r\n\r\nkept", "studio")
    initial = client.post(path, json={}).json()
    assert client.post("accounts/local/logout", json={}).status_code == 400
    d = draft(client, "studio")
    held = client.post("send-intents", json=d).json()
    assert client.post(path, json=dict(initial, confirm=True)).status_code == 409
    with store.db(True) as c:
        c.execute("update deliveries set state='unknown' where id=?", (held["id"],))
    blocked = client.post(path, json={}).json()
    assert blocked["blocked"] == 1
    assert client.post(path, json=dict(blocked, confirm=True)).status_code == 409
    with store.db(True) as c:
        c.execute("update deliveries set state='hold' where id=?", (held["id"],))
    plan = client.post(path, json={}).json()
    assert plan["holds"] == 1
    assert client.post(path, json=dict(plan, confirm=True)).json()["cancelled"] == 1
    with store.db() as c:
        account = store.get(c, "studio")
        assert account["signedOut"] and account["disabled"] and not account["canSend"]
        assert not store.secret(c, "studio") and store.secret(c, "local") == "separate"
        assert store.get(c, mid)["subject"] == "history"
        assert not store.get(c, d["id"])["locked"]
    assert client.post("oauth/finish", json=flow).status_code == 409
    with pytest.raises(main.HTTPException):
        oauth.credential(a)
    monkeypatch.setattr(mail, "probe", lambda *a: {"imap": True, "smtp": True})
    monkeypatch.setattr(mail, "sync", lambda *a: None)
    restored = client.post(
        "accounts", json=dict(a, imapPort=993, smtpPort=465, password="new")
    ).json()
    assert (
        restored["id"] == "studio" and not restored["signedOut"] and restored["canSend"]
    )


@pytest.mark.parametrize("platform", ["windows", "android"])
def test_account_download_cleanup(client, monkeypatch, platform):
    from server import folders

    mailbox13()
    path = "accounts/studio/downloads"
    assert client.post(path, json={}).status_code == 403
    monkeypatch.setenv("MORR_PLATFORM", platform)
    if platform == "windows":
        monkeypatch.setenv("MORR_SESSION", "sample-only")
        client.headers["x-morr-app"] = "sample-only"
    assert client.post("accounts/local/downloads", json={}).status_code == 400

    def raw(i):
        m = EmailMessage()
        m["From"] = "notice@example.org"
        m["Subject"] = "download" + str(i)
        m["Message-ID"] = f"<{i}@example.org>"
        m.set_content(f"body-{i}")
        m.add_attachment(
            b"shared",
            maintype="application",
            subtype="octet-stream",
            filename="shared.bin",
        )
        return m.as_bytes()

    with store.db(True) as c:
        other = mail.ingest(c, raw(18), "local")
        local = mail.ingest(c, raw(19), "studio", "sent")
        rows = []
        for i in range(1, 7):
            mid = mail.ingest(c, raw(i), "studio")
            c.execute(
                "insert into locations values('studio','INBOX','1',?,?)", (i, mid)
            )
            row = store.get(c, mid)
            rows.append(
                store.save(
                    c,
                    "mail",
                    dict(
                        row,
                        star=i == 2,
                        date=store.now() - (60 if i != 6 else 3) * 86400000,
                    ),
                )
            )
        c.execute("insert into folder_marks values('studio','INBOX','1',6)")
        store.save(c, "task", {"source": rows[2]["id"], "title": "keep task"})
        store.save(
            c,
            "draft",
            {"account": "studio", "source": rows[3]["id"], "body": "keep draft"},
        )
    data = workspace(client)
    req = {"days": 30, "keep": [rows[4]["id"]]}
    preview = client.post(path, json=req).json()
    assert preview["count"] == 1 and preview["protected"] == 4
    with store.db(True) as c:
        store.save(c, "mail", dict(rows[0], seen=True))
    assert (
        client.post(
            path, json=dict(req, confirm=True, version=preview["version"])
        ).status_code
        == 409
    )
    version = client.post(path, json=req).json()["version"]
    result = client.post(
        path,
        json=dict(req, confirm=True, version=version, cached=[r["id"] for r in rows]),
    ).json()
    assert result["discard"] == [rows[0]["id"]]
    assert client.get("search?q=download1&account=studio").json()[0]["id"] == local
    delta = client.get(
        "workspace", params={"epoch": data["epoch"], "since": data["checkpoint"]}
    ).json()
    assert not delta["delta"] and delta["total"] == data["total"] - 1
    with store.db() as c:
        assert not store.find(c, rows[0]["id"])
        assert all(store.find(c, r["id"]) for r in rows[1:])
        assert not c.execute(
            "select 1 from blobs where hash=?", (rows[0]["raw"],)
        ).fetchone()
        assert mail.read(c, store.get(c, other)["files"][0]["hash"]) == b"shared"
        assert not c.execute(
            "select 1 from words where id=?", (rows[0]["id"],)
        ).fetchone()
        a = store.get(c, "studio")

    class Inbox:
        def select(self, *args, **kwargs):
            return "OK", []

        def response(self, name):
            return "OK", [b"1"]

        def uid(self, op, key, *args):
            if op == "search":
                return "OK", [b"1 2 3 4 5 6 7"]
            return "OK", [(b"", raw(key))]

    stats = folders.pull(Inbox(), a, "INBOX", "inbox", mail.ingest)
    assert stats["fetched"] == 1 and stats["new"] == 1
    client.post(path, json={"restore": True}).raise_for_status()
    with store.db() as c:
        a = store.get(c, "studio")
    assert folders.pull(Inbox(), a, "INBOX", "inbox", mail.ingest)["fetched"] == 1
