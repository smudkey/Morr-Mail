"""Online backup and offline recovery to a fresh directory, never overwrite a live store."""

import argparse
import hashlib
import json
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from .store import DATA, VERSION


def inventory(c):
    return {
        "schema": c.execute("pragma user_version").fetchone()[0],
        "records": dict(
            c.execute(
                "select kind,count(*) from records where not deleted group by kind"
            )
        ),
        "blobs": c.execute("select count(*) from blobs").fetchone()[0],
        "outstanding": c.execute(
            "select count(*) from deliveries where state in ('hold','sending')"
        ).fetchone()[0],
    }


def verify(source):
    digest = checksum(source / "mail.db")
    if digest != (source / "sha256").read_text().strip():
        raise ValueError("校验不通过")
    with closing(
        sqlite3.connect(
            (source / "mail.db").resolve().as_uri() + "?mode=ro&immutable=1", uri=True
        )
    ) as db:
        if db.execute("pragma integrity_check").fetchone()[0] != "ok":
            raise ValueError("数据库完整性检查失败")
        actual = inventory(db)
    if actual["schema"] > 9:
        raise ValueError("备份版本比当前服务新")
    if (source / "manifest.json").is_file():
        meta = json.loads((source / "manifest.json").read_text("utf8"))
        if meta["inventory"] != actual or meta["sha256"] != digest:
            raise ValueError("备份清单与数据库不一致")
        return meta
    return {"version": "legacy", "inventory": actual, "sha256": digest}


def checksum(file):
    with open(file, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def copy_db(source, dest, restore=False):
    if not (source / "mail.db").is_file():
        raise ValueError("找不到源数据库")
    if restore:
        verify(source)
    dest.mkdir(parents=True, exist_ok=False)
    src = sqlite3.connect(
        (source / "mail.db").resolve().as_uri()
        + ("?mode=ro&immutable=1" if restore else "?mode=ro"),
        uri=True,
    )
    target = sqlite3.connect(dest / "mail.db")
    try:
        src.backup(target)
        if target.execute("pragma integrity_check").fetchone()[0] != "ok":
            raise ValueError("数据库完整性检查失败")
        stats = inventory(target)
        if restore:
            if target.execute(
                "select 1 from sqlite_master where type='table' and name='devices'"
            ).fetchone():
                target.execute("delete from devices")
                if target.execute(
                    "select 1 from sqlite_master where type='table' and name='web_push'"
                ).fetchone():
                    target.execute("delete from web_push")
                    target.execute("delete from vault where id like 'webpush:%'")
            if target.execute(
                "select 1 from sqlite_master where type='table' and name='sync_meta'"
            ).fetchone():
                target.execute("update sync_meta set epoch=lower(hex(randomblob(16)))")
            target.execute(
                "update deliveries set state='unknown',result='历史快照，请人工核对' where state in ('hold','sending')"
            )
            target.execute(
                "update records set doc=json_set(doc,'$.directOwner','', '$.routes',json('{}'),'$.backups',json('{}'),'$.allowText',json('false'),'$.policyRev',coalesce(json_extract(doc,'$.policyRev'),0)+1),rev=rev+1 where kind='account'"
            )
            target.commit()
    finally:
        src.close()
        target.close()
    if not restore:
        digest = checksum(dest / "mail.db")
        (dest / "sha256").write_text(digest)
        (dest / "manifest.json").write_text(
            json.dumps(
                {
                    "version": VERSION,
                    "created": datetime.now(UTC).isoformat(),
                    "sha256": digest,
                    "inventory": stats,
                },
                indent=2,
            ),
            encoding="utf8",
        )


def drill(source):
    # CLI only. No service threads, pairing, sync or delivery processes run in this rehearsal.
    from cryptography.fernet import Fernet

    from . import store

    with tempfile.TemporaryDirectory() as folder:
        dest = Path(folder) / "rehearsal"
        copy_db(source, dest, True)
        (dest / "device.key").write_bytes(Fernet.generate_key())
        original = store.DATA
        try:
            store.DATA = dest
            with store.db() as c:
                before = inventory(c)
            store.init()
            with store.db() as c:
                after = inventory(c)
                if (
                    c.execute("pragma integrity_check").fetchone()[0] != "ok"
                    or after["outstanding"]
                ):
                    raise ValueError("恢复后完整性或投递状态不符")
                if (
                    before["records"].get("mail") != after["records"].get("mail")
                    or after["blobs"] != before["blobs"]
                ):
                    raise ValueError("迁移前后邮件或文件数不一致")
                if c.execute("select 1 from devices limit 1").fetchone():
                    raise ValueError("旧设备未撤销")
            return {"ok": True, "version": VERSION, "inventory": after}
        finally:
            store.DATA = original


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["backup", "verify", "drill", "restore"])
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--dest", type=Path)
    opt = parser.parse_args()
    if opt.action in ("verify", "drill"):
        print(
            json.dumps(
                (verify if opt.action == "verify" else drill)(opt.snapshot),
                ensure_ascii=False,
            )
        )
    elif opt.action == "backup":
        copy_db(DATA, opt.snapshot)
    else:
        if not opt.dest:
            parser.error("恢复需 --dest 新目录")
        copy_db(opt.snapshot, opt.dest, True)
        shutil.copy2(DATA / "device.key", opt.dest / "device.key")
