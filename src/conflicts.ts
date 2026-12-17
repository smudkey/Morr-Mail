import { day, fmt, hm, shiftDay, type Item } from "./data";

export type Span = { start: number; end: number; count: number };
export type Group = {
  items: Item[];
  start: number;
  end: number;
  peak: number;
  spans: Span[];
};
export const available = (e: Item) =>
  !e.cancelled && e.attendance !== "DECLINED" && e.start < e.end;
export const overlaps = (a: Item, b: Item) =>
  a.id !== b.id &&
  available(a) &&
  available(b) &&
  a.start < b.end &&
  a.end > b.start;
export function bounds(t: number) {
  const start = +new Date(day(t) + "T00:00");
  return { start, end: shiftDay(start, 1) };
}
export function rangeLabel(start: number, end: number, date = false) {
  return (
    (date ? fmt(start) : hm(start)) +
    "–" +
    (day(start) === day(end) ? hm(end) : fmt(end))
  );
}
export function scheduleGroups(
  list: Item[],
  from = -Infinity,
  until = Infinity,
) {
  // Half-open intervals: consecutive appointments share no busy time.
  const sorted = list
    .filter((e) => available(e) && e.start < until && e.end > from)
    .sort(
      (a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id),
    );
  const groups: Group[] = [];
  for (const e of sorted) {
    const last = groups.at(-1),
      start = Math.max(from, e.start),
      end = Math.min(until, e.end);
    if (!last || start >= last.end)
      groups.push({ start, end, items: [e], peak: 1, spans: [] });
    else {
      last.items.push(e);
      last.end = Math.max(last.end, end);
    }
  }
  for (const g of groups) {
    if (g.items.length === 1) continue;
    const edges = new Map<number, number>();
    for (const e of g.items) {
      const start = Math.max(from, e.start),
        end = Math.min(until, e.end);
      edges.set(start, (edges.get(start) || 0) + 1);
      edges.set(end, (edges.get(end) || 0) - 1);
    }
    let count = 0,
      last = g.start;
    for (const [t, change] of [...edges].sort(([a], [b]) => a - b)) {
      if (count > 1) g.spans.push({ start: last, end: t, count });
      count += change;
      g.peak = Math.max(g.peak, count);
      last = t;
    }
  }
  return groups;
}
export function clashes(list: Item[], from = -Infinity, until = Infinity) {
  return scheduleGroups(list, from, until).filter((g) => g.peak > 1);
}
export function dayConflicts(list: Item[], t: number) {
  const { start, end } = bounds(t);
  return clashes(list, start, end);
}
export const sameStart = (g: Group) =>
  g.items.every((e) => e.start === g.items[0].start);
export function description(g: Group) {
  return sameStart(g)
    ? g.items.length + " 场同时开始"
    : g.items.length === 2
      ? "两场时间冲突"
      : g.items.length + " 场时间冲突 · 最多 " + g.peak + " 场同时进行";
}
export function duration(ms: number) {
  const min = Math.ceil(ms / 60000);
  if (min < 60) return min + " 分钟";
  return (
    Math.floor(min / 60) +
    " 小时" +
    (min % 60 ? " " + (min % 60) + " 分钟" : "")
  );
}
