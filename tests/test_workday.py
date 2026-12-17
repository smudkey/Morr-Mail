"""Exercise ordinary mailbox logic with linked messages and a real iCalendar update."""

from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from server import main, store, workday


@pytest.fixture
def studio(monkeypatch, request):
    tmp=TemporaryDirectory()
    request.addfinalizer(tmp.cleanup)
    monkeypatch.setattr(store, "DATA", Path(tmp.name))
    monkeypatch.setenv("NAS_NO_WORKER", "1")
    monkeypatch.delenv("NAS_TOKEN", raising=False)
    store.init()
    with store.db(True) as c:
        workday.populate(c, datetime.now(workday.ZONE))
    with TestClient(main.app, base_url="http://testserver/api/v1/") as client:
        yield client


def test_workday_replies_and_reschedule(studio):
    def read():
        return studio.get("workspace").json()

    w = read()
    assert [a["id"] for a in w["account"]] == ["local"]
    with pytest.raises(HTTPException), store.db(True) as c:
        workday.populate(c, datetime.now(workday.ZONE))
    proof = next(t for t in w["task"] if t["lane"] == "partial")
    assert sum(bool(p["replies"]) for p in proof["tracking"]) == 1
    reply = workday.advance(0)
    with pytest.raises(HTTPException) as stale:
        workday.advance(0)
    assert stale.value.status_code == 409
    updated = read()
    assert updated["total"] == w["total"] + 1
    task = next(t for t in updated["task"] if t["id"] == proof["id"])
    assert (
        task["lane"] == "review" and task["reply"] == reply["id"] and not task["done"]
    )
    assert all(p["replies"] for p in task["tracking"])
    original = next(e for e in w["event"] if e.get("calUid"))
    workday.advance(1)
    events = read()["event"]
    assert len(events) == len(w["event"])
    moved = next(e for e in events if e["id"] == original["id"])
    assert moved["previousStart"] == original["start"]
    assert original["start"] - moved["start"] == 15 * 60000
    assert moved["place"] == "B 座 502"
    assert any(
        e["id"] != moved["id"]
        and e["start"] < moved["start"]
        and e["end"] - moved["start"] == 15 * 60000
        for e in events
    )
    bill = workday.advance(2)
    assert any(
        t.get("reply") == bill["id"] and t["lane"] == "review" for t in read()["task"]
    )
    latest = workday.advance(3)
    result = studio.get("search", params={"q": "春季刊报价_v3.csv"}).json()
    assert [m["id"] for m in result] == [latest["id"]]
    file = result[0]["files"][0]
    prior = studio.post(
        "library/versions", json={"mid": latest["id"], "hash": file["hash"]}
    ).json()["items"]
    assert {row["file"]["name"] for row in prior} == {
        "春季刊报价_v1.csv",
        "春季刊报价_v2.csv",
    }
    assert len(studio.get("mail/" + latest["id"] + "/thread").json()["items"]) == 4
    assert len(studio.get("search?cursor=60").json()) > 0
