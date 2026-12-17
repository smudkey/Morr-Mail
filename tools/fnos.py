"""Generate and inspect a signed fnOS distribution from a Web production build."""

import argparse
import base64
import hashlib
import json
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "fnos"


def stage(folder):
    app = folder / "app"
    docker = app / "docker"
    for src in TEMPLATE.rglob("*"):
        if src.is_symlink() or src.name.lower().endswith(
            (".key", ".pem", ".crt", ".cer", ".csr", ".p12", ".pfx", ".env", ".dpapi")
        ):
            raise ValueError("飞牛模板中不得包含链接、签名材料或本地配置")
        if src.is_file() and src.name != "icon.png":
            dest = folder / src.relative_to(TEMPLATE)
            dest.parent.mkdir(parents=True, exist_ok=True)
            data = src.read_text("utf8")
            if src.parent.name in ("config", "wizard") or src.name == "config":
                json.loads(data)
            dest.write_text(data, encoding="utf8", newline="\n")
            if src.parent.name == "cmd":
                dest.chmod(0o755)
    # fnOS requires even the lifecycle hooks that delegate entirely to Compose.
    for hook in (
        "install_callback",
        "upgrade_callback",
        "uninstall_init",
        "uninstall_callback",
        "config_init",
        "config_callback",
    ):
        script = folder / "cmd" / hook
        if not script.exists():
            script.write_bytes(b"#!/bin/bash\nexit 0\n")
            script.chmod(0o755)
    with Image.open(TEMPLATE / "icon.png") as icon:
        for size in (64, 256):
            output = folder / ("ICON.PNG" if size == 64 else "ICON_256.PNG")
            icon.resize((size, size), Image.Resampling.LANCZOS).save(output)
            images = app / "ui/images"
            images.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(output, images / f"icon_{size}.png")
    if not (ROOT / "dist/index.html").is_file():
        raise ValueError("请先执行 npm run build")
    shutil.copytree(ROOT / "dist", docker / "dist")
    (docker / "server").mkdir()
    for module in (ROOT / "server").glob("*.py"):
        shutil.copyfile(module, docker / "server" / module.name)
    shutil.copyfile(ROOT / "requirements.txt", docker / "requirements.txt")
    base = (ROOT / "Dockerfile").read_text("utf8")
    runtime = (
        base[base.index("FROM python:") :]
        .replace("COPY --from=web /app/dist dist", "COPY dist dist")
        .replace("COPY public public", "COPY dist/*.jpg public/")
    )
    (docker / "Dockerfile").write_text(runtime, encoding="utf8", newline="\n")


SIGNATURE_FILES = {
    "META-INF/signature.json",
    "META-INF/checksums.json",
    "META-INF/developer.crt",
}


def verify_signature(archive, entries, cert=None):
    """Check fnpack v1 package integrity; platform trust and revocation are checked by fnOS."""
    from datetime import UTC, datetime

    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding

    if not SIGNATURE_FILES.issubset(entries):
        raise ValueError("安装包缺少开发者签名、校验清单或证书")

    def read(name):
        return archive.extractfile(entries[name]).read()

    included = public_certificate(read("META-INF/developer.crt"))
    if (
        not included.not_valid_before_utc
        <= datetime.now(UTC)
        <= included.not_valid_after_utc
    ):
        raise ValueError("开发者证书不在有效期内")
    if included.subject == included.issuer:
        raise ValueError("正式版需要飞牛平台签发的开发者证书")
    if cert and included != public_certificate(cert.read_bytes()):
        raise ValueError("包内签名证书不匹配")
    signature = json.loads(read("META-INF/signature.json"))
    raw = read("META-INF/checksums.json")
    fingerprint = included.fingerprint(hashes.SHA256()).hex()
    if (
        signature["version"] != 1
        or signature["algorithm"] != "RSA-SHA256"
        or signature["certificate_sha256"] != fingerprint
    ):
        raise ValueError("签名格式或证书指纹无效")
    payload = b"FNPACK-SIGNATURE-V1\n" + fingerprint.encode("ascii") + b"\n" + raw
    included.public_key().verify(
        base64.b64decode(signature["signature"], validate=True),
        payload,
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
    checks = json.loads(raw)
    if checks["version"] != 1 or checks["hash"] != "sha256":
        raise ValueError("校验清单格式无效")
    remaining = {n for n, m in entries.items() if m.isfile()} - SIGNATURE_FILES
    for item in checks["files"]:
        name = item["path"]
        if (
            name not in remaining
            or hashlib.sha256(read(name)).hexdigest() != item["sha256"]
        ):
            raise ValueError("安装包文件校验失败: " + name)
        remaining.remove(name)
    if remaining:
        raise ValueError("存在未签名文件")
    print("Verified fnpack RSA-SHA256 signature and", len(checks["files"]), "checksums")


def inspect(path, *, unsigned=False, cert=None):
    with tarfile.open(path) as archive:
        entries = {m.name.removeprefix("./"): m for m in archive}
        if len(entries) != len(archive.getmembers()) or any(
            not (m.isfile() or m.isdir()) for m in entries.values()
        ):
            raise ValueError("安装包包含重复条目或非常规文件")
        if not unsigned:
            verify_signature(archive, entries, cert)
        if not entries["cmd/main"].mode & 0o111:
            raise ValueError("生命周期脚本没有执行权限，请使用 Linux fnpack 或 --wsl")
        for name in (
            "manifest",
            "config/privilege",
            "config/resource",
            "cmd/main",
            "cmd/upgrade_init",
            "wizard/install",
            "app.tgz",
        ):
            if name not in entries:
                raise ValueError("缺少 " + name)
        with tarfile.open(
            fileobj=archive.extractfile(entries["app.tgz"]), mode="r:*"
        ) as app:
            members = app.getmembers()
            if any(not (m.isfile() or m.isdir()) for m in members):
                raise ValueError("应用内容不能包含链接")
            names = [m.name.removeprefix("./") for m in members if m.isfile()]
            if len(names) != len(set(names)):
                raise ValueError("应用内容包含重复文件")
            for name in (
                "docker/server/main.py",
                "docker/dist/index.html",
                "docker/Dockerfile",
                "ui/config",
            ):
                if name not in names:
                    raise ValueError("缺少 " + name)
            for name in [*names, *entries]:
                if (
                    name.lower().endswith(
                        (
                            ".key",
                            ".db",
                            ".env",
                            ".apk",
                            ".pyc",
                            ".p12",
                            ".pfx",
                            ".jks",
                            ".pem",
                            ".keystore",
                            ".csr",
                            ".eml",
                            ".pst",
                            ".dpapi",
                            ".log",
                            ".sqlite",
                            ".sqlite3",
                            ".db-wal",
                            ".db-shm",
                            ".kdbx",
                        )
                    )
                    or (
                        name.lower().endswith((".crt", ".cer"))
                        and (name in names or name != "META-INF/developer.crt")
                    )
                    or name.startswith("/")
                    or ".." in Path(name).parts
                    or "backups/" in name
                ):
                    raise ValueError("包含不应分发的文件")
            print("Verified", len(names), "application files")


def public_certificate(raw):
    from cryptography import x509

    return (
        x509.load_pem_x509_certificate(raw)
        if raw.startswith(b"-----BEGIN")
        else x509.load_der_x509_certificate(raw)
    )


def signing_args(key, cert, unsigned, wsl):
    if unsigned:
        if key or cert:
            raise ValueError("调试模式不能同时指定签名材料")
        return ["--nosign"]
    if not key and not cert:
        return []  # Use fnpack's locally imported developer identity.
    if not key or not cert:
        raise ValueError("请同时指定 --key 与 --cert，或用 fnpack cert import 预先导入")
    # fnpack validates the signing pair. Never copy a key out of its native environment.
    native_key = wsl and key.as_posix().startswith("/") and not key.drive
    for p in [cert] if native_key else [key, cert]:
        if not p.is_file() or p.resolve().is_relative_to(ROOT):
            raise ValueError("请将签名文件保存在项目外的独立目录")
    return [
        "--key",
        key.as_posix() if native_key else str(key.resolve()),
        "--cert",
        str(cert.resolve()),
    ]


def linux_pack(source, tool, args, distro=None):
    wsl = ["wsl.exe"]
    if distro:
        wsl.extend(["--distribution", distro])
    wsl.append("--exec")

    def wslpath(path):
        return subprocess.check_output(
            [*wsl, "wslpath", "-u", str(path.resolve())], text=True
        ).strip()

    script = """
import sys,subprocess,tempfile,shutil
from pathlib import Path
src,tool=map(Path,sys.argv[1:3])
with tempfile.TemporaryDirectory() as work:
    package=Path(work)/'nas-mail'
    cli=Path(work)/'fnpack'
    shutil.copyfile(tool,cli)
    cli.chmod(0o700)
    shutil.copytree(src,package)
    for f in (package/'cmd').iterdir():
        f.chmod(0o755)
        subprocess.run(["bash","-n",str(f)],check=True)
    subprocess.run([cli,"build",*sys.argv[3:]],cwd=package,check=True)
    shutil.copyfile(package/'nas-mail.fpk',src/'nas-mail.fpk')
"""
    subprocess.run(
        [
            *wsl,
            "python3",
            "-c",
            script,
            wslpath(source),
            wslpath(Path(tool)),
            *(
                part if part.startswith(("--", "/")) else wslpath(Path(part))
                for part in args
            ),
        ],
        check=True,
    )


def build(tool, output, wsl=False, *, key=None, cert=None, unsigned=False, distro=None):
    if distro and not wsl:
        raise ValueError("指定 WSL 发行版时请使用 --wsl")
    args = signing_args(key, cert, unsigned, wsl)
    if unsigned and not output.name.endswith("-unsigned.fpk"):
        raise ValueError("调试包名必须以 -unsigned.fpk 结尾")
    if not unsigned and output.name.endswith("-unsigned.fpk"):
        raise ValueError("正式包请使用独立文件名")
    output = output.resolve()
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "nas-mail"
        stage(source)
        if wsl:
            linux_pack(source, tool, args, distro)
        else:
            subprocess.run([tool, "build", *args], cwd=source, check=True)
        package = source / "nas-mail.fpk"
        inspect(package, unsigned=unsigned, cert=cert)
        output.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(package, output)
        print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tool", default="fnpack")
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--verify", type=Path, help="Verify an existing signed FPK without rebuilding"
    )
    parser.add_argument(
        "--wsl-distro", help="WSL distribution that holds the fnpack signing identity"
    )
    parser.add_argument(
        "--key", type=Path, help="Developer key outside the source tree"
    )
    parser.add_argument("--cert", type=Path, help="fnOS-issued developer certificate")
    parser.add_argument(
        "--unsigned", action="store_true", help="Local debug only; never publish"
    )
    parser.add_argument(
        "--wsl",
        action="store_true",
        help="Run the Linux fnpack on WSL with executable script permissions",
    )
    args = parser.parse_args()
    if args.verify:
        if args.key or args.unsigned or args.output:
            parser.error("--verify only accepts an optional --cert")
        inspect(args.verify, cert=args.cert)
        raise SystemExit(0)
    manifest = dict(
        line.split("=", 1)
        for line in (TEMPLATE / "manifest").read_text("utf8").splitlines()
        if "=" in line
    )
    suffix = "-unsigned" if args.unsigned else ""
    output = (
        args.output
        or ROOT / "release" / f"NAS-Mail-fnOS-{manifest['version']}{suffix}.fpk"
    )
    build(
        args.tool,
        output,
        args.wsl,
        key=args.key,
        cert=args.cert,
        unsigned=args.unsigned,
        distro=args.wsl_distro,
    )
