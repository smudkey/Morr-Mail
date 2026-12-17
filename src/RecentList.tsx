import { useState } from "react";
import { api, fmt, Item, prefix, fresh } from "./data";
import { visits, historyWrite, Visit } from "./recent";
import { useApp } from "./ui";

export function RecentList({ account }: { account: string }) {
  const { d, run, open, toast } = useApp();
  const [tab, pick] = useState("阅读"),
    [, refresh] = useState(0);
  const records = visits(d.epoch);
  const scoped = records.filter((x) => !account || x.account === account);
  const cutoff = (id: string) => prefix + "historyCut:" + d.epoch + ":" + id;
  const sent = d.mail.filter(
    (x) =>
      x.box === "sent" &&
      (!account || x.account === account) &&
      x.date > Number(localStorage.getItem(cutoff(x.account)) || 0),
  );
  const contacts = new Map<string, Visit>();
  for (const x of scoped)
    if (x.address && !contacts.has(x.address)) contacts.set(x.address, x);
  const list: Visit[] =
    tab === "寄出"
      ? sent.map((m) => ({
          type: "寄出",
          id: m.id,
          account: m.account,
          subject: m.subject,
          sender: m.to,
          date: m.date,
          at: m.date,
        }))
      : tab === "联系人"
        ? [...contacts.values()]
        : scoped.filter((x) => x.type === tab);
  function clear() {
    if (
      !confirm(
        "清除" +
          (account ? "所选邮箱" : "全部邮箱") +
          "的本机最近使用记录及阅读页码？保留原件、草稿、收藏和已存筛选。",
      )
    )
      return;
    const targets = account ? [account] : d.account.map((a) => a.id);
    historyWrite(
      d.epoch,
      records.filter((x) => !targets.includes(x.account)),
    );
    for (const id of targets)
      localStorage.setItem(cutoff(id), String(Date.now()));
    for (const item of scoped)
      localStorage.removeItem(prefix + "position:" + item.id);
    refresh((x) => x + 1);
    toast("已清除本机记录");
  }
  return (
    <div className="stack recentList">
      <div className="tabs wrap">
        {["阅读", "预览", "下载", "寄出", "联系人", "关闭标签"].map((k) => (
          <button
            key={k}
            className={k === tab ? "on" : ""}
            onClick={() => pick(k)}
          >
            {k}
          </button>
        ))}
      </div>
      <div className="deskHits">
        {list.length ? (
          list.slice(0, 30).map((x, i) => (
            <button
              key={i}
              className="line wrap"
              onClick={() =>
                run(async () => {
                  if (tab === "联系人") {
                    open(
                      "compose",
                      fresh("draft", {
                        account: x.account,
                        to: x.address,
                        body: "",
                        subject: "",
                        files: [],
                        signature:
                          d.account.find((a) => a.id === x.account)
                            ?.signature || "",
                      }),
                    );
                    return;
                  }
                  if (x.file) {
                    open("attachment", { ...x, kind: "attachment", rev: 0 });
                    return;
                  }
                  const m =
                    d.mail.find((y) => y.id === x.id) ||
                    (await api("/mail/" + x.id));
                  open(x.type === "关闭标签" ? "desk" : "read", m);
                })
              }
            >
              <span className="entry">
                <b>
                  {tab === "联系人"
                    ? x.address
                    : x.file?.name || x.subject || "无主题"}
                </b>
                <small>
                  {fmt(x.at)} · {x.file ? x.subject : x.sender}
                  {x.page !== undefined &&
                  x.file?.name.toLowerCase().endsWith(".pdf")
                    ? " · 第 " + (x.page + 1) + " 页"
                    : ""}
                </small>
              </span>
            </button>
          ))
        ) : (
          <small>暂无记录</small>
        )}
      </div>
      <div className="row wrap">
        <small>
          {tab === "寄出"
            ? "已载入的已发送邮件"
            : tab === "联系人"
              ? "从本机阅读记录提取，点击起草邮件"
              : "仅此设备"}{" "}
          · 最近 30 条
        </small>
        <button className="blue end" onClick={clear}>
          清除最近记录
        </button>
      </div>
    </div>
  );
}
