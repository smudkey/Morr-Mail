"""Run a new, loopback-only demo. Never reuse NAS_DATA or a normal mailbox."""

import argparse
import os
from datetime import datetime
from tempfile import TemporaryDirectory

import uvicorn


def run():
    parser = argparse.ArgumentParser(description="NAS Mail 本地工作日演示")
    parser.add_argument("--port", type=int, default=8790)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="nas-mail-workday-") as directory:
        os.environ.update(
            NAS_DATA=directory,
            NAS_TOKEN="",
            NAS_CALDAV_URL="",
            NAS_PUSH_CONTACT="",
            NAS_NO_WORKER="",
            NAS_DEMO_SESSION="1",
        )
        from . import store, workday

        if str(store.DATA) != directory:
            raise RuntimeError("Run as a separate process: python -m server.demo")
        store.init()
        with store.db(True) as c:
            workday.populate(c, datetime.now(workday.ZONE))
        from .main import app

        uvicorn.run(
            app, host="127.0.0.1", port=args.port, proxy_headers=False, access_log=False
        )


if __name__ == "__main__":
    run()
