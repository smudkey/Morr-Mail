"""Build the portable Windows x64 client. Inputs are code and the standalone Web build only."""

import hashlib
import os
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "microsoft.web.webview2.1.0.2903.40.nupkg"
DIGEST = "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74"
WORK = ROOT / "build/windows"
TARGET = ROOT / "release/Morr Mail"
WEB = ROOT / "build/client"


def shell():
    WORK.mkdir(parents=True, exist_ok=True)
    TARGET.mkdir(parents=True, exist_ok=True)
    package = WORK / PACKAGE
    if not package.exists():
        urllib.request.urlretrieve(
            "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/"
            + PACKAGE,
            package,
        )
    if hashlib.sha256(package.read_bytes()).hexdigest() != DIGEST:
        raise ValueError("Check WebView2 package digest")
    references = []
    with zipfile.ZipFile(package) as z:
        for folder in ("Core", "WinForms"):
            name = f"Microsoft.Web.WebView2.{folder}.dll"
            (TARGET / name).write_bytes(z.read("lib/net462/" + name))
            references.append("/reference:" + str(TARGET / name))
        (TARGET / "WebView2Loader.dll").write_bytes(
            z.read("runtimes/win-x64/native/WebView2Loader.dll")
        )
        for name in ("LICENSE.txt", "NOTICE.txt"):
            (TARGET / ("WebView2-" + name)).write_bytes(z.read(name))
    icon = WORK / "MorrMail.ico"
    with Image.open(ROOT / "fnos/icon.png") as im:
        im.save(icon, sizes=[(x, x) for x in (16, 24, 32, 48, 64, 128, 256)])
    compiler = (
        Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    )
    subprocess.run(
        [
            compiler,
            "/nologo",
            "/utf8output",
            "/codepage:65001",
            "/optimize+",
            "/target:winexe",
            "/platform:x64",
            "/reference:System.Windows.Forms.dll",
            "/reference:System.Drawing.dll",
            *references,
            "/win32icon:" + str(icon),
            "/out:" + str(TARGET / "Morr Mail.exe"),
            ROOT / "windows/MorrMail.cs",
        ],
        check=True,
    )


def build():
    if "Morr Mail" not in (WEB / "index.html").read_text("utf8"):
        raise ValueError("Run npm run build:client first")
    shell()
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--onedir",
            "--console",
            "--noupx",
            "--log-level",
            "WARN",
            "--name",
            "MorrEngine",
            "--distpath",
            str(TARGET),
            "--workpath",
            str(WORK / "pyi"),
            "--specpath",
            str(WORK),
            "--paths",
            str(ROOT),
            "--add-data",
            str(WEB) + ";dist",
            "--collect-data",
            "tzdata",
            "--collect-all",
            "pypdfium2_raw",
            "--hidden-import",
            "uvicorn.logging",
            "--hidden-import",
            "uvicorn.protocols.http.h11_impl",
            "--hidden-import",
            "uvicorn.lifespan.on",
            "--hidden-import",
            "uvicorn.loops.asyncio",
            "--exclude-module",
            "pytest",
            "--exclude-module",
            "tkinter",
            "--exclude-module",
            "server.workday",
            str(ROOT / "windows/engine.py"),
        ],
        cwd=ROOT,
        check=True,
    )
    archive = ROOT / "release/Morr-Mail-Windows-x64.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        for file in TARGET.rglob("*"):
            if file.is_file():
                if file.suffix.lower() in {".db", ".key", ".env", ".apk"}:
                    raise ValueError("Unexpected local data")
                z.write(file, file.relative_to(TARGET.parent))
    print(archive)


if __name__ == "__main__":
    build()
