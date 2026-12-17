import { useState, useEffect } from "react";
import { useApp } from "./ui";
import { Item, api, fmt } from "./data";
import { cachedThread } from "./Conversation";
import { compareFacts } from "./Review";

export type ContextRows = {
  items: Item[];
  related?: Item[];
  version: string;
  limited?: boolean;
  account: string;
  rev: number;
};

export function changesSince(
  context: Pick<ContextRows, "items" | "related"> | null,
  draft: Item,
) {
  if (!context) return [];
  const source = context.items.find((x) => x.id === draft.source);
  const cutoff = Math.min(draft.contextCursor ?? 0, source?.seq ?? Infinity);
  return [...context.items, ...(context.related || [])]
    .filter((x) => x.id !== draft.source && x.seq > cutoff)
    .sort((a, b) => b.seq - a.seq);
}
export function NewEvidence({ row: x, source }: { row: Item; source?: Item }) {
  const { run, online } = useApp();
  const [full, show] = useState<string>();
  return (
    <section className="proofChange">
      <b>
        {x.sent ? "已发出 · 请核对是否已回复" : x.sender} · {fmt(x.date)}
      </b>
      <div>{x.subject}</div>
      {x.reason && (
        <small>可能相关 · 同一往来地址，{x.reason}，无直接引用</small>
      )}
      {compareFacts(x, source, "新信").map((s) => (
        <div key={s}>
          <mark>{s}</mark>
        </div>
      ))}
      <div className="body">
        {(full ?? x.body)
          .split(/(￥?\d+(?:[.,:/-]\d+)*\s*(?:元|日|号|%|美元)?)/g)
          .map((part: string, i: number) =>
            i % 2 ? <mark key={i}>{part}</mark> : part,
          )}
      </div>
      {x.body.length >= 1600 && (
        <button
          className="blue"
          disabled={!online}
          onClick={() =>
            full
              ? show(undefined)
              : run(async () => show((await api("/mail/" + x.id)).body))
          }
        >
          {full ? "收起全文" : "查看完整正文"}
        </button>
      )}
    </section>
  );
}

export function CaseLinks({ mail, drafts }: { mail: Item; drafts: Item[] }) {
  const { d, online, run, open } = useApp();
  const [context, load] = useState<ContextRows>();
  useEffect(() => {
    if (!online) return;
    let alive = true;
    api("/mail/" + mail.id + "/thread")
      .then((r) => {
        if (alive) load(r);
      })
      .catch(() => {
        if (alive) load(undefined);
      });
    return () => {
      alive = false;
    };
  }, [mail.id, d.cursor, online, d.epoch]);
  // Only actual thread members belong on a decision card. Keep independent
  // subject/reference hints for the pre-send review, not for linking tasks.
  const thread =
    online &&
    context &&
    context.account === mail.account &&
    context.items.some((x) => x.id === mail.id)
      ? context.items
      : undefined;
  const rows =
    thread ??
    cachedThread(mail, d.mail).map((m) => ({ ...m, seq: m.arrival }) as Item);
  const ids = new Set(rows.map((x) => x.id));
  const others = rows
    .filter((x) => x.id !== mail.id)
    .sort((a, b) => b.seq - a.seq);
  const saved = [
    ...drafts,
    ...d.draft.filter((t) => !drafts.some((x) => x.id === t.id)),
  ].filter((t) => ids.has(t.source) && !t.locked && !t.rsvp);
  const tasks = d.task.filter((t) => ids.has(t.source) && !t.done);
  const events = d.event.filter((e) => ids.has(e.source) && !e.cancelled);
  const summary = [
    others.length && others.length + " 封往来",
    tasks.length && tasks.length + " 项跟进",
    events.length && events.length + " 项日程",
  ]
    .filter(Boolean)
    .join(" · ");
  if (!summary && !saved.length) return null;
  return (
    <div className="caseLinks">
      {saved.map((t) => (
        <button
          key={t.id}
          className="line wrap"
          onClick={() => open("compose", t)}
        >
          <span className="entry">
            <b>继续草稿 · {t.subject}</b>
            <small>
              {drafts.includes(t) ? "本机" : "NAS"} ·{" "}
              {changesSince({ items: rows }, t).length > 0
                ? "有新往来，发送前需核对"
                : "打开编辑"}
            </small>
          </span>
        </button>
      ))}
      {summary && (
        <details className="kit">
          <summary>相关资料 · {summary}</summary>
          {!thread && <small>仅显示本机已载入的引用关系</small>}
          {tasks.map((t) => (
            <button
              className="line wrap"
              key={t.id}
              onClick={() => open("task", t)}
            >
              跟进 · {t.title} · {t.due ? fmt(t.due) : "无截止时间"}
            </button>
          ))}
          {events.map((e) => (
            <button
              className="line wrap"
              key={e.id}
              onClick={() => open("event", e)}
            >
              日程 · {e.title} · {fmt(e.start)}
            </button>
          ))}
          {others.map((x) => (
            <button
              className="line wrap"
              key={x.id}
              onClick={() =>
                run(async () =>
                  open(
                    "read",
                    d.mail.find((m) => m.id === x.id) ||
                      (await api("/mail/" + x.id)),
                  ),
                )
              }
            >
              <span className="entry">
                <b>{x.subject}</b>
                <small>
                  同一会话 · {x.sent || x.box === "sent" ? "已发送" : x.sender}{" "}
                  · {fmt(x.date)}
                </small>
                <small>{x.body.slice(0, 100)}</small>
              </span>
            </button>
          ))}
        </details>
      )}
    </div>
  );
}
