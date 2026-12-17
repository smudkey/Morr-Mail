"""Two-pane desktop inbox, agenda and offline draft editor."""

import queue
import sqlite3
import threading
import tkinter as tk
from datetime import datetime
from tkinter import messagebox, simpledialog, ttk

from desktop_store import DEFAULT, Library, pull, upload

NAV = {"mail": "收件与归档", "draft": "草稿", "event": "日程", "task": "跟进"}
INK = "#182959"
BG = "#f1f5ff"


def stamp(ts):
    return (
        datetime.fromtimestamp(ts / 1000).strftime("%Y-%m-%d %H:%M")
        if ts
        else "未设时间"
    )


class Reader:
    def __init__(self, root, library=None):
        self.window = tk.Toplevel(root)
        self.window.geometry("960x680")
        self.window.minsize(760, 520)
        self.window.title("NAS Mail · 离线阅读器")
        self.window.configure(bg=BG)
        self.window.protocol("WM_DELETE_WINDOW", self.close)
        self.library = library or Library()
        self.status = tk.StringVar(master=self.window)
        self.busy = False
        self.serial = 0
        self.editing = False
        self.kind = "mail"
        self.login()

    def reset(self):
        for child in self.window.winfo_children():
            child.destroy()
        self.editing = False
        self.current = None
        self.rows = []
        self.accounts = {}
        self.serial += 1

    def button(self, parent, text, action, primary=False):
        return tk.Button(
            parent,
            text=text,
            command=action,
            bg="#335fdf" if primary else "white",
            fg="white" if primary else INK,
            borderwidth=0,
            padx=12,
            pady=8,
            cursor="hand2",
        )

    def login(self):
        self.reset()
        self.library.lock()
        self.busy = False
        fresh = not self.library.exists()
        self.status.set(
            "首次使用请设置独立口令，忘记后无法恢复本机草稿。"
            if fresh
            else "登录本机离线库，断网可用。"
        )
        form = tk.Frame(self.window, bg=BG)
        form.pack(expand=True)
        tk.Label(
            form,
            text="NAS Mail  /  离线阅读器",
            bg=BG,
            fg=INK,
            font=("Microsoft YaHei UI", 18, "bold"),
        ).pack(anchor="w", pady=14)

        def field(label, initial="", mask=False):
            tk.Label(form, text=label, bg=BG, fg=INK).pack(anchor="w")
            e = ttk.Entry(form, width=48, show="•" if mask else "")
            e.insert(0, initial)
            e.pack(fill="x", ipady=6, pady=(4, 12))
            return e

        url = field("NAS 地址 · 远程连接请使用 HTTPS", DEFAULT) if fresh else None
        password = field("桌面口令 · 至少 8 位", mask=True)
        confirm = field("确认桌面口令", mask=True) if fresh else None
        password.focus_set()
        tk.Label(
            form, textvariable=self.status, bg=BG, fg="#385690", wraplength=430
        ).pack(anchor="w", pady=8)

        def enter(event=None):
            if confirm and password.get() != confirm.get():
                self.status.set("两次输入不一致")
                return
            try:
                self.library.unlock(password.get(), url.get() if url else DEFAULT)
                password.delete(0, "end")
                if confirm:
                    confirm.delete(0, "end")
                self.workspace()
            except (OSError, ValueError, sqlite3.Error) as e:
                self.status.set(str(e))

        self.button(form, "创建离线库" if fresh else "解锁", enter, True).pack(fill="x")
        (confirm or password).bind("<Return>", enter)

    def workspace(self):
        self.reset()
        self.kind = "mail"
        self.query = tk.StringVar(master=self.window)
        header = tk.Frame(self.window, bg=BG)
        header.pack(fill="x", padx=14, pady=12)
        for k, title in NAV.items():
            self.button(header, title, lambda k=k: self.switch(k)).pack(
                side="left", padx=3
            )
        for title, fn in [
            ("锁定", self.lock),
            ("配对", self.pair),
            ("同步", self.refresh),
            ("新草稿", self.new),
        ]:
            self.button(header, title, fn, title == "新草稿").pack(side="right", padx=3)
        self.note = tk.Label(
            self.window, textvariable=self.status, bg=BG, fg="#385690", anchor="w"
        )
        self.note.pack(fill="x", padx=17, pady=(0, 12))
        split = tk.PanedWindow(
            self.window, orient="horizontal", sashwidth=8, bg=BG, borderwidth=0
        )
        split.pack(fill="both", expand=True, padx=16, pady=(0, 16))
        left = tk.Frame(split, bg="white", padx=10, pady=10)
        right = tk.Frame(split, bg="white", padx=16, pady=12)
        split.add(left, minsize=225, width=300)
        split.add(right, minsize=380)
        tk.Label(left, text="搜索本机资料", fg=INK, bg="white").pack(anchor="w")
        self.search = ttk.Entry(left, textvariable=self.query)
        self.search.pack(fill="x", pady=6, ipady=4)
        self.search.bind("<Return>", lambda e: self.switch(self.kind, True))
        self.search.bind(
            "<KeyRelease>", lambda e: self.filter() if not self.editing else None
        )
        self.title = tk.Label(left, fg="#385690", bg="white")
        self.title.pack(anchor="w", pady=8)
        scroll = ttk.Scrollbar(left)
        scroll.pack(side="right", fill="y")
        self.listbox = tk.Listbox(
            left,
            exportselection=False,
            borderwidth=0,
            highlightthickness=0,
            fg=INK,
            selectbackground="#dce7ff",
            selectforeground=INK,
            yscrollcommand=scroll.set,
            activestyle="none",
            font=("Microsoft YaHei UI", 11),
        )
        scroll.config(command=self.listbox.yview)
        self.listbox.pack(expand=True, fill="both")
        self.listbox.bind("<<ListboxSelect>>", self.select)
        self.detail = right
        self.window.bind(
            "<Control-s>", lambda e: self.store() if self.editing else None
        )
        self.window.bind(
            "<Control-f>",
            lambda e: self.search.focus_set() if self.library.key else None,
        )
        self.window.bind("<Control-l>", lambda e: self.lock())
        self.filter()
        self.refresh()

    def message(self, msg):
        cache = self.library.cache
        last = " · 快照 " + stamp(cache["asof"]) if cache else ""
        self.status.set(msg + last + " · 待同步草稿 " + str(len(self.library.pending)))

    def network(self, work, done):
        if self.busy:
            return
        self.busy = True
        seq = self.serial
        response = queue.Queue()

        def background():
            try:
                response.put(work())
            except (OSError, ValueError, TypeError, KeyError) as e:
                response.put(e)

        def poll():
            if seq != self.serial:
                return
            if response.empty():
                self.window.after(80, poll)
                return
            self.busy = False
            result = response.get_nowait()
            if isinstance(result, PermissionError):
                self.library.revoke()
                self.message("设备未授权，请重新配对")
                self.filter()
            elif isinstance(result, Exception):
                self.message(str(result))
            else:
                try:
                    done(result)
                except (ValueError, OSError, sqlite3.Error) as exc:
                    self.message(str(exc))

        threading.Thread(target=background, daemon=True).start()
        poll()

    def refresh(self, code=""):
        if self.busy or not self.leave():
            return
        self.message("正在核对最新快照…")
        profile = dict(self.library.profile)

        def done(result):
            self.library.accept(*result)
            self.message("已连接 · " + profile["url"])
            self.filter()

        self.network(lambda: pull(profile, code), done)

    def pair(self):
        if self.busy:
            return
        code = simpledialog.askstring(
            "配对设备",
            "输入 " + self.library.profile["url"] + " 的 NAS 配对码",
            show="•",
            parent=self.window,
        )
        if code:
            self.refresh(code.strip())

    def switch(self, kind, keep=False):
        if not self.leave():
            return
        self.kind = kind
        if not keep:
            self.query.set("")
        self.filter()

    def filter(self):
        self.listbox.configure(state="normal")
        self.rows = self.library.list(self.kind, self.query.get())
        self.title.configure(text=f"{NAV[self.kind]} · {len(self.rows)}")
        self.listbox.delete(0, "end")
        for r in self.rows:
            title = r.get("subject") or r.get("title") or "无主题"
            flag = "● " if self.kind == "mail" and not r.get("seen") else ""
            if self.kind == "draft" and r["id"] in self.library.pending:
                flag = "待同步 · "
            if self.kind == "event":
                flag = stamp(r["start"])[5:] + "  "
            self.listbox.insert("end", flag + " ".join(title.split()))
        if self.rows:
            self.listbox.selection_set(0)
        self.render(self.rows[0] if self.rows else None)

    def select(self, event=None):
        selection = self.listbox.curselection()
        rows = self.rows
        if selection and self.leave() and self.rows is rows:
            self.render(rows[selection[0]])

    def label(self, text, size=10, bold=False):
        label = tk.Label(
            self.detail,
            text=text,
            bg="white",
            fg=INK,
            anchor="w",
            justify="left",
            font=("Microsoft YaHei UI", size, "bold" if bold else "normal"),
        )
        label.pack(fill="x", pady=4)
        label.bind(
            "<Configure>", lambda e: label.configure(wraplength=max(200, e.width - 12))
        )

    def area(self, text, edit=False):
        frame = tk.Frame(self.detail, bg="white")
        frame.pack(fill="both", expand=True, pady=8)
        bar = ttk.Scrollbar(frame)
        box = tk.Text(
            frame,
            wrap="char",
            fg=INK,
            borderwidth=0,
            padx=6,
            pady=6,
            height=6,
            width=30,
            spacing2=5,
            yscrollcommand=bar.set,
            undo=edit,
        )
        bar.config(command=box.yview)
        bar.pack(side="right", fill="y")
        box.pack(expand=True, fill="both")
        box.insert("1.0", text)
        if not edit:
            box.configure(state="disabled")
        return box

    def render(self, row):
        for child in self.detail.winfo_children():
            child.destroy()
        self.current = row
        self.editing = False
        if not row:
            self.label(
                "没有匹配的本机资料" if self.library.cache else "等待首次同步", 13, True
            )
            return
        self.label(row.get("subject") or row.get("title") or "无主题", 14, True)
        address = next(
            (
                x["address"]
                for x in self.library.cache.get("accounts", [])
                if x["id"] == row.get("account")
            ),
            "",
        )
        if self.kind == "event":
            when = (
                row["startDay"] + " · 全天"
                if row.get("allDay")
                else stamp(row["start"]) + " — " + stamp(row["end"])
            )
            self.label(when)
            self.label(row.get("place") or "地点未定")
            self.label("离线时以快照为准，参会前请同步。")
            return
        if self.kind == "task":
            self.label("截止 · " + stamp(row.get("due")))
            self.label(row.get("person", ""))
            return
        footer = tk.Frame(self.detail, bg="white")
        footer.pack(side="bottom", fill="x", pady=4)

        def button(title, fn, primary=False):
            self.button(footer, title, fn, primary).pack(side="left", padx=3)

        if self.kind == "mail":
            self.label(
                (row.get("sender") or row.get("address") or "")
                + "  ·  "
                + stamp(row["date"])
            )
            self.label(address)
            button("起草回信", lambda: self.reply(row), True)
        else:
            self.label(address + "  →  " + (row.get("to") or "未填写收件人"))
            if row.get("editable"):
                button("编辑", lambda: self.editor(row))
            button("另存为文本副本", lambda: self.editor(row, True))
            if row["id"] in self.library.pending:
                button("同步草稿", lambda: self.publish(row), True)
                button("移除本机稿", lambda: self.discard(row))
        if row.get("attachments"):
            self.label("仅列附件名 · " + "、".join(row["attachments"])[:250])
        self.area(
            row.get("body", "")
            + ("\n\n[仅缓存前 30000 字]" if row.get("partial") else "")
        )

    def new(self):
        if self.leave():
            self.editor({}, True)

    def reply(self, row):
        self.editor(
            {
                "account": row["account"],
                "subject": "回复：" + row["subject"],
                "to": row.get("address", ""),
            },
            True,
        )

    def editor(self, row, copy=False):
        if self.busy:
            return self.message("正在同步，请稍候")
        accounts = {
            a["address"]: a["id"]
            for a in self.library.cache.get("accounts", [])
            if a.get("canSend")
        }
        if not accounts:
            self.message("请先连接可用邮箱")
            return
        if not copy and row["account"] not in accounts.values():
            self.message("原邮箱已停用，请另存副本")
            return
        for child in self.detail.winfo_children():
            child.destroy()
        self.current = row
        self.editing = True
        self.listbox.configure(state="disabled")
        self.copy = copy
        self.accounts = accounts
        self.label("编辑文本草稿", 14, True)
        self.label("仅保存在本机。同步后请到邮箱核对收件人和发送。")
        self.sender = ttk.Combobox(
            self.detail, values=list(accounts), state="readonly" if copy else "disabled"
        )
        self.sender.set(
            next(
                (a for a in accounts if accounts[a] == row.get("account")),
                next(iter(accounts)),
            )
        )
        self.sender.pack(fill="x", pady=6)
        self.fields = {}
        for k, title in (("to", "收件人"), ("subject", "主题")):
            self.label(title)
            control = ttk.Entry(self.detail)
            control.pack(fill="x", ipady=4)
            control.insert(0, row.get(k, ""))
            self.fields[k] = control
        footer = tk.Frame(self.detail, bg="white")
        footer.pack(side="bottom", fill="x")
        self.button(footer, "保存到本机", self.store, True).pack(side="left")
        if not copy:
            self.button(footer, "另存副本", lambda: self.store(True)).pack(side="left")
        self.button(footer, "取消", self.filter).pack(side="right")
        self.body = self.area(row.get("body", ""), True)
        self.body.focus_set()

    def store(self, copy=False):
        try:
            row = dict(
                self.current,
                account=self.accounts[self.sender.get()],
                body=self.body.get("1.0", "end-1c"),
                **{k: e.get() for k, e in self.fields.items()},
            )
            if not (row["body"].strip() or row["subject"].strip() or row["to"].strip()):
                raise ValueError("请输入草稿内容")
            self.library.stage(row, self.copy or copy)
            self.editing = False
            self.message("已加密保存到本机")
            self.switch("draft")
            return True
        except (ValueError, OSError, sqlite3.Error) as exc:
            self.message(str(exc))
            return False

    def publish(self, row):
        if self.busy or not messagebox.askyesno(
            "同步草稿",
            "上传纯文本草稿供其他设备继续编辑？不会发送邮件。",
            parent=self.window,
        ):
            return
        profile = dict(self.library.profile)
        self.message("正在同步草稿…")

        def done(saved):
            self.library.finish(row, saved)
            self.message("已同步，未发送")
            self.filter()

        self.network(lambda: upload(profile, row), done)

    def discard(self, row):
        if self.busy or not messagebox.askyesno(
            "移除本机稿", "移除本机修改？已同步的 NAS 草稿保留。", parent=self.window
        ):
            return
        self.library.finish(row)
        self.message("已移除本机稿")
        self.filter()

    def leave(self):
        if not self.editing:
            return True
        answer = messagebox.askyesnocancel(
            "离开编辑", "保存本机草稿后离开？选择“否”将放弃编辑。", parent=self.window
        )
        if answer is None:
            return False
        if answer:
            return self.store()
        self.editing = False
        return True

    def lock(self):
        if self.library.key and self.leave():
            self.login()

    def close(self):
        if not self.leave():
            return
        self.library.lock()
        self.serial += 1
        self.window.destroy()
