"""Private child of the Windows WebView host. Exits when its parent closes stdin."""

import logging
import os
import socket
import sys
import threading
from pathlib import Path

import certifi
import uvicorn


def run():
    if not os.getenv("MORR_SESSION"):
        raise SystemExit("Open Morr Mail.exe")
    home = Path(os.environ["LOCALAPPDATA"]) / "Morr Mail"
    os.environ.update(
        NAS_DATA=str(home / "Mailbox"),
        MORR_PLATFORM="windows",
        NAS_PUBLIC_URL="http://localhost:18787",
        NAS_TOKEN="",
        NAS_SAMPLES="0",
        NAS_NO_WORKER="",
        NAS_CALDAV_URL="",
        NAS_DEMO_SESSION="",
        NAS_PUSH_CONTACT="",
        SSL_CERT_FILE=certifi.where(),
    )
    from server.main import app

    logging.basicConfig(level=logging.WARNING)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 18787))
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                access_log=False,
                proxy_headers=False,
                log_level="warning",
                loop="asyncio",
                http="h11",
                ws="none",
                timeout_graceful_shutdown=6,
            )
        )

        def monitor():
            sys.stdin.readline()
            server.should_exit = True

        threading.Thread(target=monitor, daemon=True).start()
        print("BOUND", flush=True)
        server.run(sockets=[sock])


if __name__ == "__main__":
    run()
