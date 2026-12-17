import { Join, hasLink } from "./Meeting";
import { useState } from "react";
import { ChevronRight, Clock3, Star, TriangleAlert } from "lucide-react";
import {
  active,
  day,
  displayRange,
  fmt,
  dateLabel,
  Item,
  fresh,
  prefix,
} from "./data";
import {
  bounds,
  clashes,
  scheduleGroups,
  description,
  Group,
  rangeLabel,
  duration,
} from "./conflicts";
import { useApp, Empty } from "./ui";

const key = (epoch?: string) => prefix + "preferred:" + epoch;
function saved(epoch?: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(key(epoch)) || "[]");
  } catch {
    return [];
  }
}
function version(e: Item) {
  return [e.id, e.start, e.end].join(":");
}
function priority(g: Group, epoch?: string) {
  const picks = saved(epoch);
  return g.items.find((x) => picks.includes(version(x)));
}
export function eventTime(e: Item, t: number) {
  if (e.allDay)
    return e.startDay === day(t) && day(e.end - 1) === day(t)
      ? "全天"
      : displayRange(e);
  return rangeLabel(e.start, e.end, day(e.start) !== day(t));
}
function when(e: Item, now: number) {
  const min = Math.ceil((e.start - now) / 60000);
  if (e.end <= now) return "已结束";
  if (min <= 0) return "进行中";
  if (min < 60) return min + " 分钟后";
  return day(e.start) === day(now) ? "今天" : dateLabel(e.start);
}
function context(e: Item) {
  return fresh("clashes", { id: e.id, focus: e.id });
}
export function ClashLink({
  list,
  t,
  until,
  full = false,
}: {
  list: Item[];
  t?: number;
  until?: number;
  full?: boolean;
}) {
  const { open } = useApp();
  const groups =
    t === undefined
      ? clashes(list)
      : clashes(list, bounds(t).start, until ?? bounds(t).end);
  if (!groups.length) return null;
  const first = groups[0];
  return (
    <button
      className="clashLink"
      onClick={() =>
        open(
          "clashes",
          fresh("clashes", {
            day: t,
            until,
            focus: full ? undefined : first.items[0].id,
            all: full,
          }),
        )
      }
    >
      <TriangleAlert /> {groups.length} 组时间冲突
      {groups.length === 1 && (
        <span>
          {first.spans.length === 1
            ? rangeLabel(
                first.spans[0].start,
                first.spans[0].end,
                t === undefined || !!until,
              )
            : first.spans.length + " 个重叠时段"}
        </span>
      )}
      <ChevronRight />
    </button>
  );
}
export function MeetingBanner({
  events,
  single,
}: {
  events: Item[];
  single: (e?: Item) => React.ReactNode;
}) {
  const { now, open, d } = useApp();
  const upcoming = events.filter((e) => e.end > now);
  const groups = scheduleGroups(upcoming);
  const g = groups[0];
  const today = bounds(now);
  const later = groups
    .slice(1)
    .some((x) => x.spans.some((span) => span.start < today.end));
  const more = later && (
    <div className="laterClash">
      <ClashLink list={upcoming} t={now} full />
    </div>
  );
  if (!g || g.items.length === 1)
    return (
      <>
        {single(g?.items[0])}
        {more}
      </>
    );
  const selected = priority(g, d.epoch);
  const ordered = g.items
    .slice()
    .sort(
      (a, b) =>
        Number(b === selected) - Number(a === selected) ||
        Number(!!a.allDay) - Number(!!b.allDay) ||
        a.start - b.start,
    );
  const visible = g.spans.filter((x) => x.end > now);
  const first = visible[0];
  const current = ordered.filter((x) => x.start <= now);
  const summary = current.length
    ? current.length + " 场进行中"
    : (day(g.start) === day(now) ? "今天" : dateLabel(g.start)) +
      " · " +
      fmt(g.start).slice(-5) +
      " 起";
  return (
    <>
      <section className="overlapBanner" aria-label="冲突会议">
        <div className="clashHead row wrap">
          <strong>
            <TriangleAlert />
            {description(g)}
          </strong>
          <span>{summary}</span>
          <button
            className="end"
            onClick={() => open("clashes", context(g.items[0]))}
          >
            查看冲突
            <ChevronRight />
          </button>
        </div>
        <div className="overlapRows">
          {ordered.slice(0, 3).map((e) => (
            <div className="overlapRow" key={e.id}>
              <button className="meetingLine" onClick={() => open("event", e)}>
                <span className="timing">
                  {eventTime(e, now)}
                  <small>{when(e, now)}</small>
                </span>
                <span className="eventName">
                  <b>
                    {e === selected && <Star fill="currentColor" />}
                    {e.title}
                  </b>
                  <small>{e.place || e.organizer || "未填写地点"}</small>
                </span>
              </button>
              {hasLink(e) ? (
                <Join event={e} short />
              ) : (
                <button
                  className="btn"
                  onClick={() => open("event", e)}
                  aria-label={"详情 " + e.title}
                >
                  详情
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          className="clashFoot"
          onClick={() => open("clashes", context(g.items[0]))}
        >
          <Clock3 />
          重叠时段{" "}
          {visible
            .slice(0, 2)
            .map((s) => rangeLabel(s.start, s.end, day(s.start) !== day(now)))
            .join("、")}
          {visible.length > 2
            ? " 等 " + visible.length + " 段"
            : visible.length === 1
              ? " · " + duration(first.end - first.start)
              : ""}
          {ordered.length > 3 && (
            <b className="end">另有 {ordered.length - 3} 场</b>
          )}
        </button>
      </section>
      {more}
    </>
  );
}

export function ClashPanel({ obj }: { obj: Item }) {
  const { d, open, now, toast } = useApp();
  const [, rerender] = useState(0);
  const source = active(d);
  const scope = obj.day !== undefined ? bounds(obj.day) : undefined;
  const groups = clashes(
    obj.all || obj.day !== undefined
      ? source
      : source.filter((x) => x.end > now),
    scope?.start,
    obj.until ?? scope?.end,
  ).filter((g) => !obj.focus || g.items.some((e) => e.id === obj.focus));
  function pick(e: Item) {
    const prior = new Set(saved(d.epoch));
    const remove = prior.has(version(e));
    const group = groups.find((g) => g.items.some((x) => x.id === e.id))!;
    const list = source
      .filter(
        (x) =>
          x.end > now &&
          x.id !== e.id &&
          !group.items.some((m) => m.id === x.id) &&
          prior.has(version(x)),
      )
      .map(version);
    if (!remove) list.push(version(e));
    localStorage.setItem(key(d.epoch), JSON.stringify(list));
    rerender((x) => x + 1);
    toast(remove ? "已取消本机优先" : "已在本机优先显示，不改变出席答复");
  }
  if (!groups.length) return <Empty>当前时段已无冲突</Empty>;
  return (
    <div className="stack">
      <small>按本机时区显示。优先标记只调整本机显示，改期后请重新选择。</small>
      {groups.map((g) => {
        const selected = priority(g, d.epoch);
        return (
          <section className="clashGroup stack" key={g.items[0].id}>
            <div className="row wrap">
              <b>
                {dateLabel(g.start)} · {description(g)}
              </b>
            </div>
            <div className="spanList">
              {g.spans.map((s) => (
                <div key={s.start}>
                  <Clock3 />
                  {rangeLabel(
                    s.start,
                    s.end,
                    day(g.start) !== day(s.start),
                  )} · {s.count} 场重叠 · {duration(s.end - s.start)}
                </div>
              ))}
            </div>
            {g.items.map((e, i) => {
              const start = Math.max(e.start, g.start),
                end = Math.min(e.end, g.end);
              const account = d.account.find(
                (x) => x.id === (e.account || e.hostAccount),
              );
              return (
                <article className="compareEvent" key={e.id}>
                  <div className="row">
                    <b>{e.title}</b>
                    <button
                      className={"end " + (e === selected ? "preferred" : "")}
                      disabled={e.end <= now}
                      aria-pressed={e === selected}
                      onClick={() => pick(e)}
                    >
                      <Star fill={e === selected ? "currentColor" : "none"} />
                      {e === selected ? "已优先" : "优先参加"}
                    </button>
                  </div>
                  <div className="eventTrack" aria-hidden="true">
                    <div
                      style={{
                        left:
                          ((start - g.start) * 100) / (g.end - g.start) + "%",
                        width: ((end - start) * 100) / (g.end - g.start) + "%",
                        background: i % 2 ? "#7a5bc9" : "#3267df",
                      }}
                    />
                  </div>
                  <small>
                    {displayRange(e)} · {e.place || "未填写地点"}
                    {account ? " · " + account.address : ""}
                  </small>
                  <div className="row wrap">
                    <button className="btn" onClick={() => open("event", e)}>
                      {e.calUid ? "出席与改期" : "调整时间"}
                    </button>
                    <button className="blue" onClick={() => open("brief", e)}>
                      会议资料
                    </button>
                    <Join event={e} className="blue end" />
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
