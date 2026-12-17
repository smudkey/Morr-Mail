"""Mailbox OAuth: only the client that started PKCE may complete the login."""

import base64
import hashlib
import json
import os
import re
import secrets
import subprocess
import threading
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException
from fastapi.responses import PlainTextResponse

from .store import check, db, find, get, items, now, save, secret

# Optional, public native-client registration for distributor builds. Never a secret.
BUNDLED_MICROSOFT_ID = ""
NATIVE_CALLBACK = "http://localhost:18787/oauth/callback"
APP_ID = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")

router = APIRouter()
redirect = APIRouter()
providers = {
    "google": (
        "https://accounts.google.com/o/oauth2/v2/auth",
        "https://oauth2.googleapis.com/token",
        "https://mail.google.com/",
        "imap.gmail.com",
        "smtp.gmail.com",
    ),
    "microsoft": (
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        "offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
        "outlook.office365.com",
        "smtp.office365.com",
    ),
}
providers["outlook"] = (
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    providers["microsoft"][2],
    "outlook.office365.com",
    "smtp-mail.outlook.com",
)
flows = {}
lock = threading.Lock()
refresh_lock = threading.Lock()


def standalone():
    return os.getenv("MORR_PLATFORM") in ("windows", "android")


def native_microsoft(c):
    settings = find(c, "morrMicrosoft", "meta") or {}
    for value, source in (
        (settings.get("clientId", ""), "saved"),
        (os.getenv("MORR_MICROSOFT_CLIENT_ID", "").strip(), "device"),
        (BUNDLED_MICROSOFT_ID, "bundled"),
    ):
        if APP_ID.fullmatch(value):
            return value, source
    return "", ""


@router.put("/oauth/microsoft/app")
def microsoft_app(body: dict):
    check(standalone(), "请在服务器上配置 Microsoft 应用", 403)
    client_id = str(body.get("clientId", "")).strip()
    check(
        APP_ID.fullmatch(client_id),
        "请输入 Microsoft 应用程序 ID",
    )
    with db(True) as c:
        check(
            not any(
                a.get("oauth") in ("microsoft", "outlook") and not a.get("disabled")
                for a in items(c, "account")
            ),
            "请先停用使用旧应用的 Microsoft 邮箱",
            409,
        )
        prev = find(c, "morrMicrosoft", "meta") or {}
        save(c, "meta", dict(prev, id="morrMicrosoft", clientId=client_id))
    return {"ok": True}


def windows_cli():
    if os.getenv("MORR_PLATFORM") == "windows":
        for key in ("ProgramFiles(x86)", "ProgramFiles"):
            root = os.getenv(key)
            if root:
                cli = Path(root) / "Microsoft SDKs/Azure/CLI2/wbin/az.cmd"
                if cli.is_file():
                    return cli


@router.post("/oauth/microsoft/discover")
def discover_microsoft(body: dict):
    check(
        os.getenv("MORR_PLATFORM") == "windows",
        "仅 Windows 支持从 Azure CLI 查找应用",
        403,
    )
    cli = windows_cli()
    check(cli, "未找到 Azure CLI。请使用组织提供的 Morr Mail 应用 ID。", 409)
    check(not public_config()[0]["client_id"], "本机已配置 Microsoft 应用", 409)
    try:
        # Fixed, read-only query. No mailbox input is passed to the CLI.
        listing = subprocess.run(
            [
                str(cli),
                "ad",
                "app",
                "list",
                "--show-mine",
                "--display-name",
                "Morr Mail",
                "--query",
                "[].{name:displayName,id:appId,uris:publicClient.redirectUris,audience:signInAudience}",
                "--output",
                "json",
                "--only-show-errors",
            ],
            capture_output=True,
            stdin=subprocess.DEVNULL,
            timeout=25,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        rows = json.loads(listing.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise HTTPException(
            502,
            "无法查询应用注册。请先在 Azure CLI 登录正确的组织账户，或请 IT 提供 Morr Mail 应用 ID。",
        ) from None
    audiences = {
        "AzureADandPersonalMicrosoftAccount",
        "PersonalMicrosoftAccount"
        if body.get("provider") == "outlook"
        else "AzureADMultipleOrgs",
    }
    matches = {
        row["id"]
        for row in rows
        if isinstance(row, dict)
        and row.get("name") == "Morr Mail"
        and isinstance(row.get("id"), str)
        and APP_ID.fullmatch(row["id"])
        and row.get("audience") in audiences
        and NATIVE_CALLBACK in (row.get("uris") or [])
    }
    check(
        matches,
        "未找到名为 Morr Mail 且账户类型、回调地址匹配的自有注册，请向 IT 索取应用 ID。",
        404,
    )
    check(len(matches) == 1, "找到多个匹配的注册，请向 IT 确认后手动填写。", 409)
    return microsoft_app({"clientId": matches.pop()})


def public_config():
    with db() as c:
        client_id, source = native_microsoft(c)
    return {
        "client_id": client_id,
        "redirect_uri": NATIVE_CALLBACK,
    }, source


def config(name):
    check(isinstance(name, str) and name in providers, "不支持的服务商")
    if standalone() and name in ("microsoft", "outlook"):
        return public_config()[0]
    prefix = "NAS_" + ("MICROSOFT" if name == "outlook" else name.upper())
    base = os.getenv("NAS_PUBLIC_URL", "http://127.0.0.1:8787").rstrip("/")
    try:
        parts = urlsplit(base)
        check(
            parts.port != 0 and not any(ch.isspace() for ch in base),
            "请配置 NAS_PUBLIC_URL",
        )
    except ValueError:
        raise HTTPException(400, "请配置 NAS_PUBLIC_URL") from None
    check(
        parts.hostname
        and (
            parts.scheme == "https"
            or (parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1"))
        )
        and not (
            parts.query
            or parts.fragment
            or parts.username
            or parts.password
            or parts.path
        ),
        "请配置 NAS_PUBLIC_URL",
    )
    return {
        "client_id": os.getenv(prefix + "_CLIENT_ID", ""),
        "client_secret": os.getenv(prefix + "_CLIENT_SECRET", ""),
        "redirect_uri": base + "/oauth/callback",
    }


@router.get("/oauth")
def options():
    result = []
    for name in providers:
        if standalone() and name == "google":
            continue
        try:
            cfg, source = public_config() if standalone() else (config(name), "")
            result.append(
                {
                    "id": name,
                    "ready": bool(
                        cfg["client_id"]
                        and ("client_secret" not in cfg or cfg["client_secret"])
                    ),
                    "appSource": source,
                    "canDiscover": bool(standalone() and not source and windows_cli()),
                    "desktopApp": "client_secret" not in cfg,
                    "callback": cfg["redirect_uri"],
                }
            )
        except HTTPException as e:
            result.append({"id": name, "ready": False, "error": e.detail})
    return result


def login_epoch(address):
    with db() as c:
        return next(
            (
                a.get("loginEpoch")
                for a in items(c, "account")
                if a["address"].lower() == address.lower()
            ),
            None,
        )


@router.post("/oauth/start")
def start(d: dict):
    from .mail import addresses

    name = d.get("provider")
    cfg = config(name)
    check(
        cfg["client_id"] and ("client_secret" not in cfg or cfg["client_secret"]),
        "请先配置服务商应用",
    )
    if os.getenv("MORR_PLATFORM") == "android":
        from .mobile import listen_for_auth

        listen_for_auth()
    check(isinstance(d.get("address"), str), "请填写一个邮箱地址")
    address = d["address"].strip().lower()
    check(len(addresses(address)) == 1, "请填写一个邮箱地址")
    epoch = login_epoch(address)
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    proof = secrets.token_urlsafe(32)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("=")
    )
    params = {
        "client_id": cfg["client_id"],
        "redirect_uri": cfg["redirect_uri"],
        "response_type": "code",
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "login_hint": address,
        "scope": providers[name][2],
    }
    if name == "google":
        params["prompt"] = "consent"
        params["access_type"] = "offline"
    with lock:
        for k in list(flows):
            if flows[k]["expires"] <= now():
                del flows[k]
        check(len(flows) < 50, "进行中的授权过多，请稍后重试")
        flows[state] = {
            "provider": name,
            "loginEpoch": epoch,
            "address": address,
            "verifier": verifier,
            "proof": proof,
            "expires": now() + 600000,
            "client_id": cfg["client_id"],
        }
    return {
        "url": providers[name][0] + "?" + urlencode(params),
        "state": state,
        "proof": proof,
    }


@redirect.get("/oauth/callback")
def callback(state: str = "", code: str = "", error: str = ""):
    with lock:
        flow = flows.get(state)
        check(
            flow and flow["expires"] > now() and "code" not in flow,
            "本次授权已失效，请重新开始",
            410,
        )
        flow["code"] = code if code and not error else ""
    product = "Morr Mail" if standalone() else "NAS Mail"
    return PlainTextResponse(
        f"已收到授权，请返回 {product}。应用将自动验证邮箱连接。"
        if code and not error
        else f"授权未完成，请返回 {product} 重试。",
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )


class Revoked(Exception):
    pass


def exchange(name, params):
    fields = config(name)
    if params["grant_type"] == "refresh_token":
        fields.pop("redirect_uri")
    try:
        r = httpx.post(
            providers[name][1], data={**fields, **params}, timeout=12, trust_env=False
        )
        data = r.json()
        if data.get("error") == "invalid_grant":
            raise Revoked()
        check(
            r.is_success and data.get("access_token"),
            "服务商未批准，请核对应用设置及权限",
            502,
        )
        return {
            "access": data["access_token"],
            "refresh": data.get("refresh_token") or params.get("refresh_token"),
            "expires": now() + int(data.get("expires_in", 3600)) * 1000,
        }
    except (httpx.HTTPError, ValueError, TypeError, AttributeError):
        raise HTTPException(502, "无法完成授权，请检查网络及服务商状态") from None


def pending_flow(d):
    flow = flows.get(str(d.get("state")))
    check(
        flow
        and flow["expires"] > now()
        and secrets.compare_digest(
            flow["proof"].encode(), str(d.get("proof", "")).encode()
        ),
        "授权已过期，请重新开始",
        410,
    )
    return flow


@router.post("/oauth/status")
def login_status(d: dict):
    with lock:
        flow = pending_flow(d)
        if d.get("cancel") is True:
            del flows[d["state"]]
            return {"cancelled": True}
        return {"ready": "code" in flow}


@router.post("/oauth/finish")
def finish(d: dict, bg: BackgroundTasks):
    from . import mail

    with lock:
        flow = pending_flow(d)
        check("code" in flow, "请先在服务商页面完成授权", 409)
        del flows[d["state"]]
    check(flow["code"], "本次授权已取消")
    name = flow["provider"]
    check(
        login_epoch(flow["address"]) == flow["loginEpoch"],
        "邮箱已退出，请重新登录",
        409,
    )
    check(
        config(name)["client_id"] == flow["client_id"],
        "应用配置已更新，请重新授权",
        409,
    )
    try:
        granted = exchange(
            name,
            {
                "grant_type": "authorization_code",
                "code": flow["code"],
                "code_verifier": flow["verifier"],
            },
        )
    except Revoked:
        raise HTTPException(400, "授权无效，请重试") from None
    check(granted["refresh"], "缺少离线授权，请重新授权")
    account = {
        "address": flow["address"],
        "oauth": name,
        "imap": providers[name][3],
        "imapPort": 993,
        "imapSecurity": "tls",
        "smtpSecurity": "starttls",
        "username": "",
        "smtp": providers[name][4],
        "smtpPort": 587,
    }
    caps = mail.probe(account, granted["access"])
    check(caps["imap"], "无法读取此邮箱，请核对登录账号和 IMAP 权限")
    with db(True) as c:
        old = next(
            (
                x
                for x in items(c, "account")
                if x["address"].lower() == account["address"]
            ),
            {},
        )
        check(
            flow["loginEpoch"] == old.get("loginEpoch"), "邮箱已退出，请重新登录", 409
        )
        check(old.get("id") != "local", "保留的本地地址")
        check(not old.get("directOwner"), "请先交还设备直连权")
        from . import folders
        from .store import uid

        if standalone() and name in ("microsoft", "outlook"):
            client_id, source = native_microsoft(c)
            check(client_id == flow["client_id"], "应用配置已更新，请重新授权", 409)
            if source != "saved":
                # Keep the registration used by this grant across app upgrades.
                prev = find(c, "morrMicrosoft", "meta") or {}
                save(c, "meta", dict(prev, id="morrMicrosoft", clientId=client_id))
        folders.reset_connection(c, old, account)
        old["pushEpoch"] = uid()
        mapping = old.get("mapping")
        obj = save(
            c,
            "account",
            dict(
                old,
                **account,
                paused=False,
                disabled=False,
                signedOut=False,
                reauth=False,
                canSend=caps["smtp"],
                smtpChecked=now(),
                smtpStatus="验证通过" if caps["smtp"] else "发件验证未通过",
                receiveError="",
                status="授权成功，准备同步",
                mapping=mapping or {"inbox": "INBOX"},
            ),
        )
        secret(c, obj["id"], json.dumps(granted))
    bg.add_task(mail.sync, obj["id"])
    return obj


def credential(a):
    with refresh_lock:
        with db() as c:
            current = get(c, a["id"], "account")
            check(
                not current.get("disabled")
                and not current.get("reauth")
                and all(
                    current.get(k) == a.get(k)
                    for k in (
                        "oauth",
                        "address",
                        "imap",
                        "smtp",
                        "imapPort",
                        "smtpPort",
                        "imapSecurity",
                        "smtpSecurity",
                        "username",
                        "loginEpoch",
                    )
                ),
                "账号已变更，请重新连接",
                409,
            )
            raw = secret(c, a["id"])
        name = a.get("oauth")
        if not name:
            return raw
        check(
            name in providers
            and a["imap"] == providers[name][3]
            and a["smtp"] == providers[name][4],
            "服务商配置不匹配",
        )
        token = json.loads(raw)
        if token["expires"] > now() + 90000:
            return token["access"]
        try:
            token = exchange(
                name, {"grant_type": "refresh_token", "refresh_token": token["refresh"]}
            )
        except Revoked:
            with db(True) as c:
                if raw == secret(c, a["id"]):
                    record = get(c, a["id"], "account")
                    save(
                        c,
                        "account",
                        dict(
                            record,
                            paused=True,
                            reauth=True,
                            canSend=False,
                            status="授权已失效，请重新授权",
                        ),
                    )
                    c.execute("delete from vault where id=?", (a["id"],))
            raise HTTPException(409, "邮箱授权已失效") from None
        with db(True) as c:
            check(raw == secret(c, a["id"]), "账号已重新配置，停止本次操作", 409)
            secret(c, a["id"], json.dumps(token))
        return token["access"]
