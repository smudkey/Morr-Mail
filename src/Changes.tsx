import { useState } from "react";
import { Data, Item, prefix, fresh, displayRange, fmt, pending } from "./data";
import { useApp } from "./ui";

export function updatedNotices(d: Data) {
  const tracked = new Map(
    (d.tracker || []).filter((t) => t.state !== "closed").map((t) => [t.id, t]),
  );
  const rows: Item[] = [];
  if (!tracked.size) return rows;
  for (const m of d.mail
    .filter((m) => ["inbox", "archive"].includes(m.box))
    .sort((a, b) => b.date - a.date || b.arrival - a.arrival)) {
    for (const fact of m.life || []) {
      const t = tracked.get(fact.key);
      if (!t) continue;
      tracked.delete(fact.key);
      if (
        t.source !== m.id &&
        (m.date > t.sourceDate ||
          (m.date === t.sourceDate && m.arrival > t.sourceArrival) ||
          !t.sourceDate)
      )
        rows.push(fact);
    }
  }
  return rows;
}
export function ReviewNotices() {
  const { d, open } = useApp();
  const updates = updatedNotices(d);
  return updates.length ? (
    <details className="kit" open>
      <summary>追踪有新通知 · {updates.length}</summary>
      {updates.map((x) => (
        <button
          key={x.key}
          className="line wrap"
          onClick={() =>
            open(
              "info",
              fresh("info", { tab: x.tab, account: x.account, focus: x.key }),
            )
          }
        >
          <span className="entry">
            <b>
              {x.tab} · {x.subject}
            </b>
            <small>
              {fmt(x.date)} · {x.status} ·{" "}
              {d.account.find((a) => a.id === x.account)?.address}
            </small>
          </span>
          <span className="blue">核对</span>
        </button>
      ))}
    </details>
  ) : null;
}

type Mark = { asof: number; cursor: number };
function previous(key: string): Mark | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (Number.isSafeInteger(saved?.asof) && Number.isSafeInteger(saved.cursor))
      return saved;
  } catch {}
  return null;
}
export function DailyChanges() {
  const { d, now, online, open, toast } = useApp();
  const key = prefix + "briefRead:" + d.epoch;
  const [last, mark] = useState(() => previous(key));
  const [limit, more] = useState(8);
  const since = last?.asof ?? new Date(d.asof).setHours(0, 0, 0, 0);
  const gaps = d.account.filter(
    (a) =>
      a.id !== "local" &&
      !a.disabled &&
      (a.paused ||
        a.reauth ||
        a.receiveError ||
        !a.lastSuccess ||
        a.status !== "已同步" ||
        now - a.lastSuccess > 3600000),
  );
  const events = d.event.filter((e) => e.updated > since);
  const tasks = d.task.filter((t) => t.updated > since);
  const messages = pending(d, now).filter((m) =>
    last ? m.arrival > last.cursor : m.date >= since,
  );
  const changes = [
    ...events.map((e) => ({
      row: e,
      what: e.cancelled
        ? "日程取消"
        : e.previousStart && e.previousStart !== e.start
          ? "日程改期"
          : e.rev === 1
            ? "新增日程"
            : "日程更新",
      detail: displayRange(e) + (e.place ? " · " + e.place : ""),
      type: e.cancelled && !e.calUid ? "brief" : "event",
    })),
    ...tasks.map((t) => ({
      row: t,
      what: t.done ? "完成跟进" : t.rev === 1 ? "新增跟进" : "跟进更新",
      detail: t.due ? fmt(t.due) : "无截止时间",
      type: "task",
    })),
    ...messages.map((m) => ({
      row: m,
      what: "待处理来信",
      detail: m.sender + " · " + fmt(m.date),
      type: "read",
    })),
  ].sort((a, b) => b.row.updated - a.row.updated);
  function acknowledge() {
    const next = { asof: d.asof, cursor: d.cursor };
    try {
      localStorage.setItem(key, JSON.stringify(next));
      mark(next);
      more(8);
    } catch {
      toast("本机未能保存查看时间");
    }
  }
  return (
    <>
      {(!online || gaps.length > 0) && (
        <button className="notice stack" onClick={() => open("sync")}>
          <b>
            {online ? "以下邮箱可能缺少新信" : "离线 · 仅显示上次同步的内容"}
          </b>
          {gaps.map((a) => (
            <small key={a.id}>
              {a.address} · {a.status || "未同步"} ·{" "}
              {a.lastSuccess
                ? "上次成功 " + fmt(a.lastSuccess)
                : "尚未成功收信"}
            </small>
          ))}
          <span className="blue">查看同步状态</span>
        </button>
      )}
      <ReviewNotices />
      <details className="kit" open={changes.length > 0}>
        <summary>
          {last ? "上次查看后" : "今日"}变化 · {changes.length}
        </summary>
        <small>
          自 {fmt(since)} 起，统计已载入的日程、跟进和新增待处理来信。
        </small>
        {changes.slice(0, limit).map(({ row, what, detail, type }) => (
          <button
            className="line wrap"
            key={row.id}
            onClick={() => open(type, row)}
          >
            <span className="entry">
              <b>
                {what} · {row.title || row.subject}
              </b>
              <small>{detail}</small>
            </span>
          </button>
        ))}
        {changes.length > limit ? (
          <button className="blue" onClick={() => more(limit + 12)}>
            查看更多变化
          </button>
        ) : (
          <button className="blue" onClick={acknowledge}>
            记录本次查看时间
          </button>
        )}
      </details>
    </>
  );
}
