import { useMemo, useState } from "react";
import { FileText, Download, Sparkles } from "lucide-react";
import {
  Item,
  FileRef,
  api,
  displayRange,
  download,
  fmt,
  modelConsent,
  routeFor,
} from "./data";
import { useApp } from "./ui";

function related(event: Item, mail: Item) {
  if (event.source === mail.id) return true;
  const title = event.title as string;
  const subject = mail.subject as string;
  for (let i = 0; i < title.length - 2; i++) {
    const term = title.slice(i, i + 3);
    if (/^[\p{L}\p{N}]{3}$/u.test(term) && subject.includes(term)) return true;
  }
  return false;
}
function fen(s: string) {
  const raw = s.replaceAll(",", "").trim();
  if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
function yuan(n: number) {
  return (
    (n / 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " 元"
  );
}
export function Outline({ event: e, mail }: { event: Item; mail?: Item }) {
  const { d, online, run } = useApp();
  const [search, query] = useState(""),
    [memo, write] = useState(""),
    [limit, budget] = useState(""),
    [price, cost] = useState("");
  const [notes, select] = useState<Record<string, string>>({});
  const [busy, lock] = useState(false);
  const candidates = useMemo(() => {
    const all = d.mail.filter(
      (x) => x.box !== "trash" && (!mail || mail.account === x.account),
    );
    if (mail && !all.some((x) => x.id === mail.id)) all.unshift(mail);
    const term = search.trim().toLowerCase();
    return all
      .filter((m) =>
        term
          ? [m.subject, m.sender, ...m.files.map((f: FileRef) => f.name)]
              .join(" ")
              .toLowerCase()
              .includes(term)
          : related(e, m),
      )
      .sort(
        (a, b) =>
          Number(b.id === mail?.id) - Number(a.id === mail?.id) ||
          b.date - a.date,
      )
      .slice(0, 12);
  }, [search, d.mail, mail, e.id, e.rev]);
  const account = d.account.find((x) => x.id === mail?.account);
  const route = online && account && routeFor(d, account.id, "brief");
  const ceiling = fen(limit),
    offer = fen(price);
  const trial =
    ceiling !== null && offer !== null
      ? "预算 " +
        yuan(ceiling) +
        "，报价 " +
        yuan(offer) +
        "，" +
        (offer > ceiling
          ? "超出 " + yuan(offer - ceiling)
          : "结余 " + yuan(ceiling - offer))
      : "";
  const pending = d.task.filter(
    (t) =>
      !t.done && (t.eventId === e.id || (e.source && t.source === e.source)),
  );
  function exportText() {
    const text = [
      e.title,
      displayRange(e),
      e.place,
      e.details,
      memo,
      trial && "预算试算（假设）：" + trial,
      ...pending.map((t) => "待确认：" + t.title),
      ...Object.values(notes),
    ]
      .filter(Boolean)
      .join("\n\n");
    return run(() =>
      download(
        new Blob([text], { type: "text/plain;charset=utf-8" }),
        e.title + "-会前提纲.txt",
      ),
    );
  }
  async function generate() {
    if (!mail || !route || !account) return;
    const consent = modelConsent(d, account, "brief", route);
    if (
      !confirm(
        "将会议原信的主题与正文发送至 " +
          consent.destination +
          " 生成提纲？不含附件、其他材料或预算试算。",
      )
    )
      return;
    lock(true);
    try {
      await run(async () => {
        const result = await api("/agent", {
          action: "brief",
          id: mail.id,
          rev: mail.rev,
          policyRev: account.policyRev || 0,
          attachments: [],
          structured: true,
          ...consent.fields,
        });
        write((s) => [s, result.text].filter(Boolean).join("\n\n"));
      });
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit outline">
      <summary>会前提纲 · 资料核对与预算试算</summary>
      <div className="stack">
        <input
          type="search"
          value={search}
          onChange={(ev) => query(ev.target.value)}
          placeholder="按主题、联系人、附件查找会前材料"
        />
        <small>
          从已载入邮件中查找，勾选加入提纲 · 已选 {Object.keys(notes).length} 项
        </small>
        <div className="outlineSources">
          {candidates.map((m) => {
            const label = fmt(m.date) + "　" + m.sender + " · " + m.subject;
            const excerpt = label + "\n" + m.body.slice(0, 1600);
            return (
              <section key={m.id}>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={!!notes[m.id]}
                    onChange={(ev) => {
                      const copy = { ...notes };
                      if (ev.target.checked) copy[m.id] = excerpt;
                      else delete copy[m.id];
                      select(copy);
                    }}
                  />
                  {label}
                </label>
                <details>
                  <summary>核对内容 · {m.files.length} 个附件</summary>
                  <p className="body">{m.body}</p>
                  {m.files.map((file: FileRef, i: number) => {
                    const key = m.id + "/" + file.hash;
                    return /\.(txt|csv|docx|xlsx|pptx|pdf|md)$/i.test(
                      file.name,
                    ) ? (
                      <div key={i}>
                        <button
                          disabled={!online && !notes[key]}
                          className="blue"
                          onClick={() => {
                            if (notes[key])
                              select((old) =>
                                Object.fromEntries(
                                  Object.entries(old).filter(
                                    ([k]) => k !== key,
                                  ),
                                ),
                              );
                            else
                              run(async () => {
                                const result = await api("/library/text", {
                                  mid: m.id,
                                  hash: file.hash,
                                });
                                if (!result.text?.trim())
                                  throw Error("附件没有可提取的文字");
                                select((old) => ({
                                  ...old,
                                  [key]:
                                    label +
                                    " · " +
                                    file.name +
                                    "\n" +
                                    result.text.slice(0, 1600),
                                }));
                              });
                          }}
                        >
                          <FileText />
                          {notes[key] ? "移除" : "摘入"} {file.name}
                        </button>
                      </div>
                    ) : (
                      <small key={i}>{file.name}</small>
                    );
                  })}
                </details>
              </section>
            );
          })}
          {!candidates.length && (
            <small>暂无匹配邮件，可输入关键词重新查找。</small>
          )}
        </div>
        {Object.keys(notes).length > 0 && (
          <details>
            <summary>已选摘录 · 每项最多 1,600 字</summary>
            {Object.entries(notes).map(([k, v]) => (
              <div key={k}>
                <p className="body">{v}</p>
                <button
                  className="blue"
                  onClick={() =>
                    select((old) =>
                      Object.fromEntries(
                        Object.entries(old).filter(([x]) => x !== k),
                      ),
                    )
                  }
                >
                  移除
                </button>
              </div>
            ))}
          </details>
        )}
        <div className="row wrap">
          <label>
            预算上限（元）
            <input
              inputMode="decimal"
              value={limit}
              onChange={(ev) => budget(ev.target.value)}
            />
          </label>
          <label>
            假设报价（元）
            <input
              inputMode="decimal"
              value={price}
              onChange={(ev) => cost(ev.target.value)}
            />
          </label>
        </div>
        {(limit || price) && (
          <p role="status">{trial || "请填写两个非负金额，最多两位小数。"}</p>
        )}
        {route && (
          <button className="btn" disabled={busy} onClick={generate}>
            <Sparkles />
            {busy ? "生成中…" : "从会议原信补充提纲"}
          </button>
        )}
        <textarea
          placeholder="需要讨论的问题、决策与后续分工"
          value={memo}
          onChange={(ev) => write(ev.target.value)}
        />
        <small>试算不改原件。关闭后不保留本次编辑，请先导出。</small>
        <button className="primary" onClick={exportText}>
          <Download />
          导出会前提纲
        </button>
      </div>
    </details>
  );
}
