"""Private Android bridge. ASGI requests stay inside the app process."""

import asyncio
import base64
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

_lock = threading.Lock()
_loop = None
_client = None
_callback = None
_backend = None
_usage = (time.monotonic(), time.process_time())


def usage_android():
    global _usage
    wall, cpu = _usage
    _usage = (time.monotonic(), time.process_time())
    used = 100 * (_usage[1] - cpu) / max(0.001, _usage[0] - wall)
    return {
        "cpu": min(100, round(used, 1)),
        "memory": _backend.memory() if _backend else 0,
    }


def pdf_android(raw, page, split):
    import io

    from pypdf import PdfReader

    if page is not None:
        return bytes(_backend.render(raw, page))
    doc = PdfReader(io.BytesIO(raw))
    result = [(p.extract_text() or "")[:12000] for p in doc.pages[:60]]
    return (result if split else "\n".join(result)[:150000]), len(doc.pages)


def listen_for_auth():
    """Only serve Microsoft's loopback redirect; never expose mailbox APIs."""
    global _callback
    from . import oauth

    class Redirect(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            path = urlsplit(self.path)
            if path.path != "/oauth/callback":
                self.send_error(404)
                return
            values = parse_qs(path.query)
            try:
                reply = oauth.callback(
                    **{k: values.get(k, [""])[0] for k in ("state", "code", "error")}
                )
            except oauth.HTTPException:
                self.send_error(410)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(reply.body)

    with _lock:
        if _callback is None:
            try:
                server = ThreadingHTTPServer(("127.0.0.1", 18787), Redirect)
            except OSError as exc:
                raise oauth.HTTPException(
                    409, "本机授权回调端口被占用，请稍后重试"
                ) from exc
            _callback = server
            threading.Thread(target=server.serve_forever, daemon=True).start()


async def _start():
    global _client, _lifespan
    import httpx

    from .main import app

    _lifespan = app.router.lifespan_context(app)
    await _lifespan.__aenter__()
    _client = httpx.AsyncClient(
        base_url="http://127.0.0.1",
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
    )


def boot(directory, backend=None, microsoft_id=""):
    global _loop, _backend
    with _lock:
        if _client is not None:
            return
        os.environ.update(
            MORR_PLATFORM="android",
            MORR_MICROSOFT_CLIENT_ID=microsoft_id or "",
            NAS_DATA=directory,
            NAS_TOKEN="",
            NAS_SAMPLES="0",
        )
        import certifi

        os.environ["SSL_CERT_FILE"] = certifi.where()
        _backend = backend
        if _loop is None:
            _loop = asyncio.new_event_loop()
            threading.Thread(target=_loop.run_forever, daemon=True).start()
        asyncio.run_coroutine_threadsafe(_start(), _loop).result(45)


async def _dispatch(method, path, content_type, payload):
    route = urlsplit(path)
    if (
        route.netloc
        or route.scheme
        or not route.path.startswith("/")
        or method not in ("GET", "POST", "PUT", "DELETE", "PATCH")
    ):
        raise ValueError("Invalid local request")
    response = await _client.request(
        method,
        "/api/v1" + path,
        content=base64.b64decode(payload),
        headers={"Content-Type": content_type},
    )
    return json.dumps(
        {
            "status": response.status_code,
            "type": response.headers.get("content-type", ""),
            "body": base64.b64encode(response.content).decode(),
        }
    )


def request(method, path, mime, payload):
    return asyncio.run_coroutine_threadsafe(
        _dispatch(method, path, mime, payload), _loop
    ).result(65)
