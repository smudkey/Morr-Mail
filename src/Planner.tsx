import { useCalendarCreate } from "./useCalendarCreate";
import { useState, useRef } from "react";
import { Clock3, Flag, Plus } from "lucide-react";
import { hm, Item, fresh, shiftDay, active } from "./data";
import { bounds, rangeLabel, duration } from "./conflicts";
import { useApp } from "./ui";

export const eventTypes: Record<string, string> = {
  meeting: "会议",
  appointment: "预约",
  travel: "行程",
};
export function label(e: Item) {
  return e.kind === "task" ? "截止" : eventTypes[e.eventType] || "日程";
}
export const at = (e: Item) => (e.kind === "task" ? e.due : e.start);
export function entries(events: Item[], tasks: Item[], date: number, days = 1) {
  const from = bounds(date).start,
    to = shiftDay(from, days);
  return [
    ...events.filter((e) => e.start < to && e.end > from),
    ...tasks.filter((t) => !t.done && t.due >= from && t.due < to),
  ].sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
}

export function Deadline() {
  const { d, now, open } = useApp();
  const today = bounds(now);
  const tasks = d.task
    .filter((t) => !t.done && t.due > 0 && t.due < today.end)
    .sort((a, b) => a.due - b.due);
  const next = tasks.find((t) => t.due >= now) || tasks[0];
  if (!next) return null;
  const late = tasks.filter((t) => t.due < now).length;
  return (
    <div className="dueBar">
      <button onClick={() => open("task", next)}>
        <Flag />
        <b>{next.due < now ? "已逾期" : hm(next.due) + " 截止"}</b>
        <span>{next.title}</span>
      </button>
      <button className="end" onClick={() => open("notifications")}>
        {late ? late + " 项逾期" : tasks.length + " 项待办"} ›
      </button>
    </div>
  );
}

export function NowLine() {
  const { now } = useApp();
  return (
    <div className="nowLine">
      <b>{hm(now)}</b>现在
    </div>
  );
}

const step = 1800000;
export function TimePicker({ date }: { date: number }) {
  const { d, now, open } = useApp();
  const quickCreate = useCalendarCreate();
  const [full, expand] = useState(false);
  const { start, end } = bounds(date);
  const clock = (hour: number) => new Date(start).setHours(hour, 0, 0, 0);
  const left = full ? start : clock(8),
    right = full ? end : clock(20);
  const blocks = Array.from(
    { length: Math.round((right - left) / step) },
    (_, i) => left + i * step,
  );
  const [range, select] = useState<number[]>([]);
  const anchor = useRef<number | null>(null);
  const [selectEnd, toggle] = useState(false);
  const events = active(d).filter((e) => e.start < right && e.end > left);
  const first = Math.min(...range),
    last = Math.max(...range) + step;
  const hit = (t: number, u: number) =>
    events.filter((e) => e.start < u && e.end > t);
  const busy = range.length ? hit(first, last) : [];
  function point(x: number, y: number) {
    const tile = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-slot]");
    return tile ? Number(tile.dataset.slot) : null;
  }
  function begin(t: number) {
    anchor.current = selectEnd && range.length ? range[0] : t;
    select([anchor.current, t]);
    toggle(false);
  }
  return (
    <details className="kit slotPicker">
      <summary>
        <Clock3 /> 选时段新建日程
      </summary>
      <div className="row wrap">
        <small>双击空闲格新建日程，或拖选多个半小时格。灰色已占用。</small>
        <button
          className="blue end"
          onClick={() => {
            expand(!full);
            select([]);
            toggle(false);
          }}
        >
          {full ? "只看 08–20 时" : "显示全天"}
        </button>
      </div>
      <div
        className="slotGrid"
        {...quickCreate((_, pos) => {
          const start = point(pos.clientX, pos.clientY);
          if (start === null || hit(start, start + step).length) return;
          return { start, end: start + step };
        })}
        onPointerMove={(e) => {
          if (
            anchor.current === null ||
            !e.currentTarget.hasPointerCapture(e.pointerId)
          )
            return;
          const t = point(e.clientX, e.clientY);
          if (t !== null) select([anchor.current, t]);
        }}
        onPointerUp={() => {
          anchor.current = null;
        }}
        onPointerCancel={() => {
          anchor.current = null;
          select([]);
        }}
      >
        {blocks.map((t) => {
          const occupied = hit(t, t + step),
            chosen = t >= first && t < last;
          return (
            <button
              key={t}
              data-slot={t}
              aria-pressed={chosen}
              title={occupied.map((e) => e.title).join("、") || "空闲"}
              className={
                (occupied.length ? "occupied " : "") +
                (now >= t && now < t + step ? "slotNow" : "")
              }
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                e.currentTarget.parentElement!.setPointerCapture(e.pointerId);
                begin(t);
              }}
              onClick={(e) => {
                if (e.detail === 0) {
                  begin(t);
                  anchor.current = null;
                }
              }}
            >
              {hm(t)}
            </button>
          );
        })}
      </div>
      {!!range.length && (
        <div className="row wrap selection">
          <div>
            <b>
              {rangeLabel(first, last)} · {duration(last - first)}
            </b>
            <small className={busy.length ? "warn" : ""}>
              {busy.length
                ? "重叠：" + busy.map((e) => e.title).join("、")
                : "当前时段空闲"}
            </small>
          </div>
          <button className="blue" onClick={() => toggle(!selectEnd)}>
            {selectEnd ? "请点最后一格" : "选结束格"}
          </button>
          <button
            className="primary end"
            onClick={() =>
              open(
                "event",
                fresh("event", { start: first, end: last, offset: 15 }),
              )
            }
          >
            <Plus />
            新建
          </button>
        </div>
      )}
    </details>
  );
}
