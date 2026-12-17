import { useMemo, useState } from "react";
import { visits } from "./recent";
import { Data, Item, day, shiftDay, prefix, fmt } from "./data";
import { useApp } from "./ui";

function rank(d: Data, now: number) {
  const until = shiftDay(now, 14);
  const views = new Map<string, number>();
  for (const x of visits(d.epoch))
    if (x.at >= shiftDay(now, -30))
      views.set(x.id, (views.get(x.id) || 0) + (x.count || 1));
  const result: { id: string; title: string; why: string; weight: number }[] =
    [];
  const seen = new Set<string>();
  const from = +new Date(day(now) + "T00:00");
  for (const m of d.mail
    .filter((m) => ["inbox", "archive"].includes(m.box))
    .sort((a, b) => b.date - a.date || b.arrival - a.arrival)) {
    const trip = m.life?.find((x: Item) => x.tab === "行程");
    if (trip) {
      if (seen.has(trip.key)) continue;
      seen.add(trip.key);
      if (
        trip.status === "已取消" ||
        d.tracker?.some((t) => t.id === trip.key && t.state === "closed")
      )
        continue;
    }
    const manual = d.event.find(
      (e) =>
        e.source === m.id &&
        !e.cancelled &&
        ["travel", "appointment"].includes(e.eventType) &&
        e.end >= now &&
        e.start < until,
    );
    const task = d.task.find(
      (t) => t.source === m.id && !t.done && t.due >= from && t.due < until,
    );
    const at = trip?.time || manual?.start;
    const count = views.get(m.id) || 0;
    const upcoming = !!manual || (at >= from && at < until);
    if (!upcoming && !task && !(count >= 2 && (trip || m.files.length)))
      continue;
    const reasons = [
      upcoming
        ? (trip?.status === "有变更" ? "行程变更" : "近期出行") +
          " · " +
          fmt(at)
        : "",
      task ? "跟进到期 · " + fmt(task.due) : "",
      count >= 2 ? "常看资料 · " + count + " 次" : "",
    ].filter(Boolean);
    result.push({
      id: m.id,
      title: m.subject,
      why: reasons.join("，"),
      weight:
        (upcoming ? (trip?.status === "有变更" ? 100 : 65) : 0) +
        (task ? 25 : 0) +
        Math.min(count, 12),
    });
  }
  return result.sort((a, b) => b.weight - a.weight).slice(0, 30);
}
export function TravelPrep({
  preview,
  disabled,
}: {
  preview: (ids: string[], limit: number) => void;
  disabled: boolean;
}) {
  const { d, now, online } = useApp();
  const list = useMemo(() => rank(d, now), [d, day(now)]);
  const key = prefix + "tripIgnore:" + d.epoch;
  const [ignored, hide] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "[]");
    } catch {
      return [];
    }
  });
  const [off, skip] = useState<string[]>([]);
  const network = (navigator as any).connection;
  const wifi =
    network && !network.saveData && ["wifi", "ethernet"].includes(network.type);
  const [files, include] = useState<boolean>(!!wifi);
  const rows = list.filter((x) => !ignored.includes(x.id));
  const selected = rows.filter((x) => !off.includes(x.id)).map((x) => x.id);
  function change(values: string[]) {
    hide(values);
    localStorage.setItem(key, JSON.stringify(values.slice(0, 100)));
  }
  if (!list.length) return null;
  return (
    <details className="kit travelPrep">
      <summary>出行准备建议 · {rows.length} 封</summary>
      <small>
        按未来 14
        天行程、跟进和本机近期访问排序。优先最新改签通知，先核对再下载。
      </small>
      {rows.map((x) => (
        <div key={x.id} className="line">
          <label className="row entry">
            <input
              type="checkbox"
              checked={!off.includes(x.id)}
              onChange={(e) =>
                skip(
                  e.target.checked
                    ? off.filter((id) => id !== x.id)
                    : [...off, x.id],
                )
              }
            />
            <span>
              {x.title}
              <small>{x.why}</small>
            </span>
          </label>
          <button
            className="blue end"
            onClick={() => change([x.id, ...ignored])}
          >
            忽略
          </button>
        </div>
      ))}
      {!!ignored.length && (
        <button className="blue" onClick={() => change([])}>
          恢复已忽略建议
        </button>
      )}
      <small>
        {wifi
          ? "已识别 Wi-Fi 或有线网络"
          : "可能使用计量网络，默认仅准备正文。"}
      </small>
      <label className="row">
        <input
          type="checkbox"
          checked={files}
          onChange={(e) => include(e.target.checked)}
        />
        包含不超过 5 MB 的附件
      </label>
      <button
        className="btn"
        disabled={!selected.length || disabled || !online}
        onClick={() => preview(selected, files ? 5 : 0)}
      >
        预览出行包 · {selected.length} 封
      </button>
    </details>
  );
}
