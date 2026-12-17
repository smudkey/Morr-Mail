import {product} from "./platform"
import { useEffect, useState } from "react";
import {
  CalendarClock,
  Plus,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  X,
} from "lucide-react";
import { useApp } from "./ui";
import { day, hm, shiftDay, active, fresh, hasAssistant, Item } from "./data";
import { bounds, scheduleGroups } from "./conflicts";
import { useCalendarCreate } from "./useCalendarCreate";
import { schedule } from "./CommandTime";

const hour = 3600000;
const minutes = (t: number) => {
  const a = new Date(t);
  return a.getHours() * 60 + a.getMinutes();
};
function columns(items: Item[]) {
  const ends: number[] = [];
  const rows = items.map((e) => {
    let index = ends.findIndex((end) => end <= e.start);
    if (index < 0) index = ends.length;
    ends[index] = e.end;
    return { e, index };
  });
  return rows.map((x) => ({ ...x, count: ends.length }));
}
export function WorkWeek({
  t,
  move,
  show,
}: {
  t: number;
  move: (x: number) => void;
  show: (v: string) => void;
}) {
  const { d, now, open, online, toast } = useApp();
  const assisted = hasAssistant(d, online);
  const quickCreate = useCalendarCreate();
  const monday = shiftDay(bounds(t).start, -((new Date(t).getDay() + 6) % 7));
  const days = Array.from({ length: 5 }, (_, i) => shiftDay(monday, i));
  const [side, toggle] = useState(false),
    [chosen, pick] = useState<number>(),
    [date, setDate] = useState(
      days.includes(bounds(t).start) ? bounds(t).start : days[0],
    ),
    [length, size] = useState(60),
    [name, title] = useState(""),
    [request, type] = useState("");
  const events = active(d);
  useEffect(() => {
    setDate(days.includes(bounds(t).start) ? bounds(t).start : days[0]);
    pick(undefined);
  }, [t]);
  const duration = length * 60000;
  const free = (s: number, span = duration) =>
    s >= date + 9 * hour &&
    s + span <= date + 18 * hour &&
    !events.some((e) => e.start < s + span && e.end > s);
  const options = Array.from(
    { length: 18 },
    (_, i) => date + 9 * hour + (i * hour) / 2,
  ).filter((s) => s > now && free(s));
  const candidate =
    chosen && free(chosen) && chosen > now
      ? fresh("event", {
          start: chosen,
          end: chosen + duration,
          title: name || "新日程",
          offset: 15,
          previewSlot: true,
        })
      : undefined;
  function choose(s: number) {
    if (s <= now) return toast("请选择未来的时段");
    if (!free(s)) return toast("时段已被占用或超出 09:00–18:00");
    pick(s);
  }
  function parse() {
    const suggestion = request.trim()
      ? (schedule(request, now) ?? schedule("安排" + request, now))
      : undefined;
    if (!suggestion || suggestion.kind !== "event" || !suggestion.start)
      return toast("请填写会议主题和时间，例如：明天下午三点开评审会");
    const a = bounds(suggestion.start).start;
    if (!days.includes(a)) return toast("请先切换到该日期所在的工作周");
    const span = suggestion.end - suggestion.start;
    if (
      !suggestion.end ||
      suggestion.start <= now ||
      span <= 0 ||
      minutes(suggestion.start) < 540 ||
      suggestion.end > a + 18 * hour
    )
      return toast("请选择工作日 09:00–18:00 内的未来时段");
    setDate(a);
    title(suggestion.title || "");
    size(span / 60000);
    if (
      events.some((e) => e.start < suggestion.end && e.end > suggestion.start)
    ) {
      pick(undefined);
      return toast("该时段有冲突，请选择其他空闲时段");
    }
    pick(suggestion.start);
  }
  const edit = () => {
    if (candidate) open("event", candidate);
  };
  const dt = new Date(t);
  return (
    <>
      <div className="row wrap wkHeader">
        <h2>
          {dt.getFullYear()} 年 {dt.getMonth() + 1} 月
        </h2>
        <button className="btn" onClick={() => move(now)}>
          今天
        </button>
        <button aria-label="上周" onClick={() => move(shiftDay(t, -7))}>
          <ChevronLeft />
        </button>
        <button aria-label="下周" onClick={() => move(shiftDay(t, 7))}>
          <ChevronRight />
        </button>
        <button className="btn end" onClick={() => open("event")}>
          <Plus />
          新建日程
        </button>
        <button
          className="wkToggle"
          aria-expanded={side}
          onClick={() => toggle(!side)}
        >
          <CalendarClock />
          {side ? "收起" : ""}
          {assisted ? "日程助手" : "选时"}
        </button>
      </div>
      <div className={"wkLayout" + (side ? " withSide" : "")}>
        <section className="workWeek">
          <div className="ticks">
            <small>本地</small>
            {Array.from({ length: 10 }, (_, i) => (
              <span key={i}>{String(i + 9).padStart(2, "0")}:00</span>
            ))}
          </div>
          {days.map((a, i) => {
            const start = a + 9 * hour,
              end = a + 18 * hour,
              position = (v: number) => (100 * (v - start)) / (9 * hour);
            const groups = scheduleGroups(events, start, end);
            const extra = events.filter(
              (e) =>
                e.start < shiftDay(a, 1) &&
                e.end > a &&
                (e.start < start || e.end > end),
            ).length;
            return (
              <div key={a} className={a === date ? "chosenDay" : ""}>
                <button
                  className={"wkDate" + (day(a) === day(now) ? " current" : "")}
                  onClick={() => {
                    setDate(a);
                    pick(undefined);
                  }}
                  onDoubleClick={() => {
                    move(a);
                    show("日");
                  }}
                >
                  周{"一二三四五"[i]}
                  <b>{new Date(a).getDate()}</b>
                  {extra > 0 && <small>另 {extra} 项</small>}
                </button>
                <div
                  className="wkDay"
                  title="双击空白时段新建日程"
                  {...quickCreate((cell, point) => {
                    if (
                      document.elementFromPoint(
                        point.clientX,
                        point.clientY,
                      ) !== cell
                    )
                      return;
                    const rect = cell.getBoundingClientRect();
                    const index = Math.min(
                      17,
                      Math.floor(
                        ((point.clientY - rect.top) / rect.height) * 18,
                      ),
                    );
                    const time = start + (index * hour) / 2;
                    const slots = candidate ? [...events, candidate] : events;
                    // Bound the selection by adjacent events, including partial half-hours.
                    const at =
                      start +
                      ((point.clientY - rect.top) / rect.height) *
                        (end - start);
                    let from = time,
                      until = end;
                    for (const e of slots) {
                      if (e.end <= at) from = Math.max(from, e.end);
                      else if (e.start >= at) until = Math.min(until, e.start);
                      else return;
                    }
                    return { start: from, end: Math.min(from + hour, until) };
                  })}
                >
                  {groups
                    .flatMap((g) => columns(g.items))
                    .map(({ e, index, count }) => (
                      <button
                        key={e.id}
                        title={hm(e.start) + "–" + hm(e.end) + " " + e.title}
                        className={"wkEvent c" + (i % 4)}
                        onClick={() => open("event", e)}
                        style={{
                          top: position(Math.max(start, e.start)) + "%",
                          height:
                            position(Math.min(end, e.end)) -
                            position(Math.max(start, e.start)) +
                            "%",
                          left: (100 * index) / count + "%",
                          width: 100 / count + "%",
                        }}
                      >
                        <b>{e.title}</b>
                        <small>
                          {hm(e.start)}–{hm(e.end)}
                        </small>
                      </button>
                    ))}
                  {candidate && date === a && (
                    <button
                      className="wkEvent wkPreview"
                      style={{
                        top: position(candidate.start) + "%",
                        height: (100 * duration) / (9 * hour) + "%",
                      }}
                      onClick={edit}
                    >
                      {candidate.title}
                      <small>
                        {hm(candidate.start)}–{hm(candidate.end)}
                      </small>
                    </button>
                  )}
                  {now >= start && now < end && (
                    <div
                      className="wkNow"
                      style={{ top: position(now) + "%" }}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </section>
        {side && (
          <section className="wkSide stack">
            <div className="row">
              {assisted ? <Sparkles /> : <CalendarClock />}
              <h3>{assisted ? product+" 助手" : "选择时段"}</h3>
              <button
                className="end"
                title="收起"
                onClick={() => toggle(false)}
              >
                <X />
              </button>
            </div>
            {assisted && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  parse();
                }}
              >
                <textarea
                  rows={2}
                  placeholder="明天下午三点开评审会"
                  value={request}
                  onChange={(e) => type(e.target.value)}
                />
                <button className="btn">解析会议安排</button>
              </form>
            )}
            <input
              aria-label="会议主题"
              placeholder="会议主题"
              value={name}
              onChange={(e) => title(e.target.value)}
            />
            <div className="row">
              <select
                aria-label="候选日期"
                value={date}
                onChange={(e) => {
                  setDate(+e.target.value);
                  pick(undefined);
                }}
              >
                {days.map((a, i) => (
                  <option key={a} value={a}>
                    周{"一二三四五"[i]} · {new Date(a).getDate()} 日
                  </option>
                ))}
              </select>
              <select
                aria-label="时长"
                value={length}
                onChange={(e) => {
                  size(+e.target.value);
                  pick(undefined);
                }}
              >
                {Array.from(new Set([30, 60, 90, 120, length])).map((m) => (
                  <option key={m} value={m}>
                    {m} 分钟
                  </option>
                ))}
              </select>
            </div>
            <p>
              {options.length
                ? "以下时段本地日历空闲"
                : "暂无合适时段，请换一天"}
            </p>
            <div className="wkOptions">
              {options.map((a) => (
                <button
                  key={a}
                  className={a === chosen ? "selected" : ""}
                  onClick={() => choose(a)}
                >
                  {hm(a)}–{hm(a + duration)}
                </button>
              ))}
            </div>
            {candidate && (
              <>
                <b>
                  候选 · {day(date)} {hm(candidate.start)}–{hm(candidate.end)}
                </b>
                <button className="primary" onClick={edit}>
                  核对并创建日程
                </button>
                <button onClick={() => pick(undefined)}>取消候选</button>
              </>
            )}
          </section>
        )}
      </div>
    </>
  );
}
