import json
import threading
import time
import urllib.request
import webbrowser
import uvicorn

URL = "http://127.0.0.1:8787"


def running():
    try:
        with urllib.request.urlopen(URL + "/health/live", timeout=1) as r:
            return json.load(r).get("ok") is True
    except OSError:
        return False


def show():
    for _ in range(50):
        if running():
            webbrowser.open(URL)
            return
        time.sleep(0.2)


if __name__ == "__main__":
    if running():
        show()
    else:
        threading.Thread(target=show, daemon=True).start()
        uvicorn.run("server.main:app", host="127.0.0.1", port=8787, proxy_headers=False, access_log=False)
