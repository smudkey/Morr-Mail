"""Lightweight Windows companion to an already-running local NAS Mail."""

import json
import queue
import threading
import tkinter as tk
import urllib.error
import urllib.request
import webbrowser
from datetime import datetime
from pathlib import Path

URL = "http://127.0.0.1:8787/"
INK = "#182959"
BG = "#f1f5ff"


def fetch():
    with urllib.request.urlopen(URL + "api/v1/glance", timeout=4) as response:
        return json.load(response)


def format_time(ts, pattern="%H:%M"):
    return datetime.fromtimestamp(ts / 1000).strftime(pattern)


CACHE = Path(__file__).resolve().parent / "data" / "desktop-glance.json"


def store_counts(snapshot, path=CACHE):
    fields = {k: int(snapshot[k]) for k in ("asof", "unread", "tasks", "drafts")}
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(fields), "utf8")
    temporary.replace(path)


def offline_counts(path=CACHE):
    try:
        data = json.loads(path.read_text("utf8"))
        return {
            **{k: int(data[k]) for k in ("asof", "unread", "tasks", "drafts")},
            "events": [],
            "offline": True,
        }
    except (OSError, ValueError, TypeError, KeyError, OverflowError):
        return None


class Glance:
    def __init__(self, window):
        self.root = window
        window.title("NAS Mail · 桌面速览")
        window.geometry("396x484")
        window.minsize(360, 440)
        window.configure(bg=BG)
        window.option_add("*Font", "{Microsoft YaHei UI} 10")
        self.hidden = tk.BooleanVar(value=True)
        self.persist = tk.BooleanVar(value=CACHE.exists())
        self.top = tk.BooleanVar()
        self.snapshot = None
        self.responses = queue.Queue()
        self.waiting = False
        self.timer = None
        top = tk.Frame(window, bg=BG)
        top.pack(fill="x", padx=18, pady=(15, 5))
        tk.Label(
            top, text="NAS Mail", bg=BG, fg=INK, font=("Segoe UI", 17, "bold")
        ).pack(side="left")
        tk.Checkbutton(
            top,
            text="置顶",
            variable=self.top,
            bg=BG,
            command=lambda: window.attributes("-topmost", self.top.get()),
        ).pack(side="right")
        tk.Checkbutton(
            top, text="隐藏标题", variable=self.hidden, bg=BG, command=self.render
        ).pack(side="right")
        tk.Checkbutton(
            window,
            text="仅保留离线计数和同步时间",
            variable=self.persist,
            bg=BG,
            command=self.remember,
        ).pack(anchor="w", padx=16)
        self.status = tk.Label(window, text="正在连接本机服务…", bg=BG, fg="#385690")
        self.status.pack(anchor="w", padx=18)
        self.content = tk.Frame(window, bg=BG)
        self.content.pack(fill="both", expand=True, padx=18, pady=8)
        footer = tk.Frame(window, bg=BG)
        footer.pack(fill="x", padx=18, pady=14)
        self.button(footer, "打开邮箱", lambda: webbrowser.open(URL)).pack(
            side="left", expand=True, fill="x", padx=(0, 8)
        )
        self.reader = None
        self.button(footer, "离线阅读器", self.open_reader).pack(
            side="left", padx=(0, 8)
        )
        self.button(footer, "刷新", self.refresh).pack(side="right")
        window.protocol("WM_DELETE_WINDOW", self.close)
        self.refresh()

    def close(self):
        if self.reader and self.reader.window.winfo_exists():
            self.reader.close()
            if self.reader.window.winfo_exists():
                return
        self.root.destroy()

    def open_reader(self):
        from desktop_reader import Reader

        if self.reader and self.reader.window.winfo_exists():
            self.reader.window.lift()
            return
        self.reader = Reader(self.root)

    def button(self, frame, text, command):
        return tk.Button(
            frame,
            text=text,
            command=command,
            bg="white",
            fg=INK,
            activebackground="#e2ecff",
            borderwidth=0,
            padx=12,
            pady=8,
            anchor="w",
            cursor="hand2",
        )

    def remember(self):
        try:
            if not self.persist.get():
                CACHE.unlink(missing_ok=True)
            elif self.snapshot and not self.snapshot.get("offline"):
                store_counts(self.snapshot)
        except OSError:
            self.status.configure(text="无法更新桌面离线计数")

    def render(self):
        for widget in self.content.winfo_children():
            widget.destroy()
        if not self.snapshot:
            return
        counts = tk.Frame(self.content, bg=BG)
        counts.pack(fill="x", pady=6)
        for key, label, route in [
            ("unread", "未读", "mail"),
            ("tasks", "待办", "tasks"),
            ("drafts", "草稿", "drafts"),
        ]:
            self.button(
                counts,
                f"{label}  {self.snapshot[key]}",
                lambda r=route: webbrowser.open(URL + "#" + r),
            ).pack(side="left", expand=True, fill="x", padx=2)
        if self.snapshot.get("offline"):
            tk.Label(
                self.content, text="当前离线，重连后再核对日程。", fg=INK, bg=BG
            ).pack(pady=16)
            return
        tk.Label(self.content, text="接下来的日程", fg=INK, bg=BG).pack(
            anchor="w", pady=8
        )
        if not self.snapshot["events"]:
            tk.Label(self.content, text="暂无日程", bg=BG, fg=INK).pack()
        for row in self.snapshot["events"]:
            when = format_time(
                row["start"], "%m-%d 全天" if row["allDay"] else "%m-%d %H:%M"
            )
            title = "会议" if self.hidden.get() else " ".join(row["title"].split())[:17]
            self.button(
                self.content,
                when + "    " + title,
                lambda key=row["id"]: webbrowser.open(URL + "#event=" + key),
            ).pack(fill="x", pady=3)

    def request(self):
        try:
            self.responses.put((fetch(), ""))
        except urllib.error.HTTPError:
            self.responses.put((None, "服务要求授权，请使用网页"))
        except (OSError, ValueError):
            self.responses.put((None, "未连接，请先运行 start.cmd"))

    def refresh(self):
        if self.waiting:
            return
        if self.timer:
            self.root.after_cancel(self.timer)
        self.waiting = True
        threading.Thread(target=self.request, daemon=True).start()
        self.poll()

    def poll(self):
        try:
            self.snapshot, message = self.responses.get_nowait()
        except queue.Empty:
            self.root.after(100, self.poll)
            return
        self.waiting = False
        if message and "授权" in message:
            self.persist.set(False)
        elif not self.snapshot and self.persist.get():
            self.snapshot = offline_counts()
            if self.snapshot:
                message = "离线 · 计数更新于 " + format_time(
                    self.snapshot["asof"], "%m-%d %H:%M"
                )
        self.status.configure(
            text=message
            or "更新于 "
            + format_time(self.snapshot["asof"], "%H:%M:%S")
            + "   ·   每分钟同步"
        )
        self.remember()
        self.render()
        self.timer = self.root.after(60000, self.refresh)


if __name__ == "__main__":
    root = tk.Tk()
    app = Glance(root)
    root.mainloop()
