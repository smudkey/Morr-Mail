"""An explicitly enabled Web Push wake-up carries no payload or mail identifiers."""

import base64
import json
import logging
import os
import re
import time
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from fastapi import APIRouter, Request

from .store import check, db, now, secret
from .threads import cursor

router = APIRouter()
logger = logging.getLogger(__name__)
SIGNER = "webpush-signing-v1"


def contact():
    value = os.getenv("NAS_PUSH_CONTACT", "")
    return value if re.fullmatch(r"mailto:[^@\s]+@[^@\s]+\.[^@\s]+", value) else ""


def base64url(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def signer(c):
    value = secret(c, SIGNER)
    if value:
        return serialization.load_pem_private_key(value.encode(), password=None)
    key = ec.generate_private_key(ec.SECP256R1())
    secret(
        c,
        SIGNER,
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode(),
    )
    return key


def validate(endpoint):
    check(isinstance(endpoint, str) and len(endpoint) <= 4096, "推送服务无效")
    u = urlsplit(endpoint)
    check(
        u.scheme == "https"
        and u.netloc
        in (
            "fcm.googleapis.com",
            "updates.push.services.mozilla.com",
            "web.push.apple.com",
        )
        and len(u.path) > 3
        and not u.fragment,
        "仅支持指定浏览器的 HTTPS 推送网关",
    )
    return "https://" + u.netloc


def authorization(key, origin, subject):
    def part(data):
        return base64url(json.dumps(data, separators=(",", ":")).encode())

    raw = (
        part({"alg": "ES256", "typ": "JWT"})
        + "."
        + part({"aud": origin, "exp": int(time.time()) + 3600, "sub": subject})
    )
    r, s = utils.decode_dss_signature(key.sign(raw.encode(), ec.ECDSA(hashes.SHA256())))
    token = raw + "." + base64url(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    return "vapid t=" + token + ", k=" + public(key)


def public(key):
    return base64url(
        key.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
        )
    )


def clear(c, device):
    c.execute("delete from web_push where device=?", (device,))
    c.execute("delete from vault where id=?", ("webpush:" + device,))


@router.get("/web-push")
def status(request: Request):
    device = getattr(request.state, "device", None)
    with db(True) as c:
        enabled = bool(contact() and device)
        row = c.execute(
            "select state,updated from web_push where device=?", (device,)
        ).fetchone()
        return {
            "available": enabled,
            "public": public(signer(c)) if enabled else "",
            "active": bool(row),
            "state": row[0] if row else "",
        }


@router.post("/web-push")
def subscribe(request: Request, d: dict):
    device = getattr(request.state, "device", None)
    check(device, "请先配对本机", 403)
    with db(True) as c:
        check(
            c.execute("select 1 from devices where id=?", (device,)).fetchone(),
            "配对失效",
            403,
        )
        if d.get("enabled") is False:
            clear(c, device)
            return {"ok": True}
        check(d.get("enabled") is True and contact(), "NAS 未启用推送", 409)
        validate(d.get("endpoint"))
        check(public(signer(c)) == d.get("public"), "推送设置已变化", 409)
        secret(c, "webpush:" + device, d["endpoint"])
        c.execute(
            "insert or replace into web_push values(?,?,?,?)",
            (device, cursor(c), "已订阅", now()),
        )
        return {"ok": True}


def tick():
    if not contact():
        return
    with db() as c:
        subscriptions = c.execute(
            "select device from web_push join devices on devices.id=web_push.device where seq<?",
            (cursor(c),),
        ).fetchall()
    for (device,) in subscriptions:
        with db(True) as c:
            row = c.execute(
                "select seq from web_push join devices on devices.id=web_push.device where device=?",
                (device,),
            ).fetchone()
            if not row:
                continue
            last = cursor(c)
            hit = c.execute(
                """select 1 from conversation t join records m on m.id=t.mid join records a on a.id=t.account
             where t.seq>? and t.seq<=? and not m.deleted and not a.deleted
             and not coalesce(json_extract(a.doc,'$.disabled'),0)
             and json_extract(m.doc,'$.box')='inbox' and json_extract(m.doc,'$.date')>?
             and not coalesce(json_extract(m.doc,'$.seen'),0) and not coalesce(json_extract(m.doc,'$.sample'),0)
             and coalesce(json_extract(m.doc,'$.priority'),0)>=0 limit 1""",
                (row[0], last, now() - 86400000),
            ).fetchone()
            c.execute("update web_push set seq=? where device=?", (last, device))
            if not hit:
                continue
            endpoint = secret(c, "webpush:" + device)
            headers = {
                "Authorization": authorization(
                    signer(c), validate(endpoint), contact()
                ),
                "TTL": "300",
                "Urgency": "low",
            }

        try:
            code = httpx.post(
                endpoint,
                headers=headers,
                content=b"",
                timeout=8,
                follow_redirects=False,
            ).status_code
        except httpx.HTTPError:
            code = 0
        with db(True) as c:
            if secret(c, "webpush:" + device) != endpoint:
                continue
            if code in (404, 410):
                clear(c, device)
            else:
                c.execute(
                    "update web_push set state=?,updated=? where device=?",
                    (
                        "网关已接收" if 200 <= code < 300 else "推送失败，请检查订阅",
                        now(),
                        device,
                    ),
                )


def monitor(stop):
    while not stop.wait(45):
        try:
            tick()
        except Exception as exc:  # noqa: BLE001 - keep the optional notification worker alive
            logger.warning("推送检查未完成：%s", type(exc).__name__)
