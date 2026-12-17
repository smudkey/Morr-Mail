"""Generate and inspect an unsigned fnOS distribution from a Web production build."""

import argparse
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


def inspect(path):
    with tarfile.open(path) as archive:
        entries = {m.name.removeprefix("./"): m for m in archive}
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
            names = {m.name.removeprefix("./") for m in app if m.isfile()}
            for name in (
                "docker/server/main.py",
                "docker/dist/index.html",
                "docker/Dockerfile",
                "ui/config",
            ):
                if name not in names:
                    raise ValueError("缺少 " + name)
            for name in names | entries.keys():
                if (
                    name.endswith((".key", ".db", ".env", ".apk", ".pyc"))
                    or "backups/" in name
                ):
                    raise ValueError("包含不应分发的文件")
            print("Verified", len(names), "application files")


def linux_pack(source, tool):
    def wslpath(path):
        return subprocess.check_output(
            ["wsl.exe", "--exec", "wslpath", "-u", str(path.resolve())], text=True
        ).strip()

    script = """
import sys,subprocess,tempfile,shutil
from pathlib import Path
src,tool=map(Path,sys.argv[1:])
with tempfile.TemporaryDirectory() as work:
    package=Path(work)/'nas-mail'
    cli=Path(work)/'fnpack'
    shutil.copyfile(tool,cli)
    cli.chmod(0o700)
    shutil.copytree(src,package)
    for f in (package/'cmd').iterdir():
        f.chmod(0o755)
        subprocess.run(["bash","-n",str(f)],check=True)
    subprocess.run([cli,"build","--nosign"],cwd=package,check=True)
    shutil.copyfile(package/'nas-mail.fpk',src/'nas-mail.fpk')
"""
    subprocess.run(
        [
            "wsl.exe",
            "--exec",
            "python3",
            "-c",
            script,
            wslpath(source),
            wslpath(Path(tool)),
        ],
        check=True,
    )


def build(tool, output, wsl=False):
    output = output.resolve()
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "nas-mail"
        stage(source)
        if wsl:
            linux_pack(source, tool)
        else:
            subprocess.run([tool, "build", "--nosign"], cwd=source, check=True)
        package = source / "nas-mail.fpk"
        inspect(package)
        output.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(package, output)
        print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tool", default="fnpack")
    parser.add_argument("--output", type=Path, default=ROOT / "release/nas-mail.fpk")
    parser.add_argument(
        "--wsl",
        action="store_true",
        help="Run the Linux fnpack on WSL with executable script permissions",
    )
    args = parser.parse_args()
    build(args.tool, args.output, args.wsl)
