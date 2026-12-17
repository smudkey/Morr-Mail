"""Run with python -m tools.benchmark_mail. Only creates a disposable mailbox."""

import json
import os
import statistics
import tempfile
from pathlib import Path
from time import perf_counter


def measure(label, action, n=5):
    samples = []
    for _ in range(n):
        start = perf_counter()
        result = action()
        samples.append((perf_counter() - start) * 1000)
    print(f"{label}: {statistics.median(samples):.1f} ms (n={n})", flush=True)
    return result


def benchmark(folder, count):
    os.environ.update(
        NAS_DATA=folder,
        NAS_NO_WORKER="1",
        NAS_TOKEN="",
        NAS_SAMPLES="0",
        MORR_PLATFORM="",
    )
    from fastapi.testclient import TestClient

    from server import folders, mail, main, store

    assert store.DATA == Path(folder)
    with TestClient(main.app, base_url="http://testserver/api/v1/") as client:
        with store.db(True) as c:
            t = store.now() - 100000
            for i in range(count):
                mid = f"m{i:031d}"
                obj = {
                    "account": "local",
                    "date": t - 60000 * i,
                    "subject": f"进度周报 PRJ{i:07d}",
                    "body": "请查收本周进展，周五前反馈意见。" * 12,
                    "raw": f"{i:064x}",
                    "sender": "陈工",
                    "address": "chen@example.org",
                    "box": "archive" if i % 4 == 0 else "inbox",
                    "seen": i % 3 != 0,
                    "files": [],
                }
                c.execute(
                    "insert into records values(?,'mail',1,?,?,0)",
                    (mid, t - i, json.dumps(obj, ensure_ascii=False)),
                )
                store.index_mail(c, mid, obj)
                c.execute(
                    "insert into conversation(account,mid,group_id) values('local',?,?)",
                    (mid, mid),
                )
                c.execute("insert into review_keys values(?,'','')", (mid,))
        print(f"Preloaded {count} synthetic messages", flush=True)
        with store.db() as c:
            query = "select id from records {} where kind='mail' and not deleted order by json_extract(doc,'$.date') desc,id limit 500"
            previous = measure(
                "Previous window SQL",
                lambda: c.execute(query.format("indexed by by_kind")).fetchall(),
            )
            current = measure(
                "New window SQL",
                lambda: c.execute(query.format("indexed by by_received")).fetchall(),
            )
            assert previous == current

        def get(url):
            response = client.get(url)
            response.raise_for_status()
            return response.json()

        full = measure("Workspace API", lambda: get("workspace"))
        assert full["total"] == count and len(full["mail"]) == min(500, count)
        delta = measure(
            "Unchanged delta API",
            lambda: get(
                f"workspace?since={full['checkpoint']}&epoch={full['epoch']}&compact=true"
            ),
        )
        assert delta["delta"] and not delta["mail"]
        inbox = measure(
            "Inbox first 100 and count", lambda: get("search?box=inbox&page=true")
        )
        assert inbox["total"] == count - (count + 3) // 4
        hits = measure(
            "Exact project search", lambda: get("search?q=PRJ0000001&page=true")
        )
        assert hits["total"] == 1
        measure("Two-character search", lambda: get("search?q=周报&page=true"), 3)
        rows = [
            f"From: QA <qa@example.org>\r\nMessage-ID: <b{i}@example.org>\r\nSubject: Burst {i}\r\n\r\nTest content".encode()
            for i in range(200)
        ]

        class MockMailbox:
            def select(self, *args, **kw):
                return "OK", []

            def response(self, key):
                return key, [b"1"]

            def uid(self, op, key, *args):
                if op == "search":
                    return "OK", [
                        b" ".join(str(i).encode() for i in range(1, len(rows) + 1))
                    ]
                return "OK", [(b"", rows[int(key) - 1])]

        with store.db(True) as c:
            c.execute("insert into folder_marks values('local','INBOX','1',0)")
            account = store.get(c, "local")

        def burst():
            return [
                folders.pull(MockMailbox(), account, "INBOX", "inbox", mail.ingest)
                for _ in range(5)
            ]

        stats = measure(
            "200 IMAP messages, 5 batches, one commit per message (mock server)",
            burst,
            1,
        )
        assert [x["fetched"] for x in stats] == [40] * 5 and stats[-1]["remaining"] == 0
        with store.db(True) as c:
            measure(
                "200 duplicate ingests",
                lambda: [mail.ingest(c, raw, "local") for raw in rows],
                1,
            )
        assert get("workspace")["total"] == count + 200


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--count", type=int, default=50000)
    with tempfile.TemporaryDirectory(prefix="mail-benchmark-") as directory:
        benchmark(directory, parser.parse_args().count)
