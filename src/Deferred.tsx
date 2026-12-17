import { useState } from "react";
import { useApp } from "./ui";
import { Item, fmt, stamp, shiftDay, api, taskMailIds } from "./data";
export function accepts(m: Item, mode: string) {
  return mode === "未读"
    ? !m.seen
    : mode === "重要"
      ? m.star || m.priority > 0 || m.urgency
      : mode === "需回复"
        ? m.requiresReply
        : true;
}
export function SnoozeOptions({
  change,
}: {
  change: (patch: Partial<Item>) => void;
}) {
  const { now, toast } = useApp();
  const [value, set] = useState("");
  const tomorrow = new Date(shiftDay(now, 1)).setHours(9, 0, 0, 0);
  return (
    <details className="kit">
      <summary>选择稍后时间</summary>
      <div className="row wrap">
        <button
          className="btn"
          onClick={() => change({ snooze: now + 4 * 3600000 })}
        >
          4 小时后
        </button>
        <button className="btn" onClick={() => change({ snooze: tomorrow })}>
          明天 09:00
        </button>
        <label>
          自定义时间
          <input
            type="datetime-local"
            value={value}
            min={stamp(now)}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <button
          className="blue"
          onClick={() =>
            +new Date(value) > Date.now()
              ? change({ snooze: +new Date(value) })
              : toast("请选择未来的时间")
          }
        >
          确认稍后
        </button>
      </div>
    </details>
  );
}
export function Deferred({ resume }: { resume: (m: Item) => void }) {
  const { d, now, save, open, run } = useApp();
  const [limit, more] = useState(6);
  const handled = taskMailIds(d.task);
  const list = d.mail
    .filter(
      (m) =>
        !d.account.some((a) => a.disabled && a.id === m.account) &&
        !handled.has(m.id) &&
        m.box === "inbox" &&
        !m.done &&
        (m.snooze > 0 ||
          (m.wokenBy && m.snoozeView && m.snoozeView !== "active")),
    )
    .sort((a, b) => (a.snooze || a.wokenAt) - (b.snooze || b.wokenAt));
  if (!list.length) return null;
  const ready = list.filter((x) => !x.snooze || x.snooze <= now).length;
  return (
    <details className="kit deferred" open={ready > 0}>
      <summary>
        稍后处理 · {ready} 封已唤醒 / 共 {list.length} 封
      </summary>
      {list.slice(0, limit).map((m) => (
        <div key={m.id} className="line wrap">
          <span className="entry">
            <b>{m.subject}</b>
            <small>
              {m.snooze
                ? (m.snooze > now ? "稍后至 " : "已到时间 · ") + fmt(m.snooze)
                : "新回复提前唤醒 · 原定 " + fmt(m.wokenFrom)}
            </small>
          </span>
          <div className="row wrap">
            <button className="blue" onClick={() => resume(m)}>
              回到原卡片
            </button>
            {!m.snooze && m.wokenBy && (
              <button
                onClick={() =>
                  run(async () =>
                    open(
                      "read",
                      d.mail.find((x) => x.id === m.wokenBy) ||
                        (await api("/mail/" + m.wokenBy)),
                    ),
                  )
                }
              >
                查看新回复
              </button>
            )}
            <button onClick={() => save({ ...m, snooze: now + 3600000 })}>
              再等 1 小时
            </button>
            <button
              onClick={() =>
                save({ ...m, done: true, snooze: 0, snoozeView: "" })
              }
            >
              完成
            </button>
          </div>
        </div>
      ))}
      {limit < list.length && (
        <button className="blue" onClick={() => more(limit + 10)}>
          查看更多
        </button>
      )}
    </details>
  );
}
