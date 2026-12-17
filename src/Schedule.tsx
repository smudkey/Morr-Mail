import { Item, stamp } from "./data";
import { useApp } from "./ui";

const local = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const common = [
  "UTC",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Singapore",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Australia/Sydney",
];
const zones = [
  ...new Set([
    local,
    ...common,
    ...(Intl.supportedValuesOf?.("timeZone") || []),
  ]),
];
function wall(ms: number, z: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: z,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ms);
  const s = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return s.year + "-" + s.month + "-" + s.day + "T" + s.hour + ":" + s.minute;
}
function instants(s: string, z: string) {
  const utc = Date.parse(s + "Z");
  if (!Number.isFinite(utc)) return [];
  // Probe offsets on either side, retaining only exact wall-clock round trips.
  const found = new Set<number>();
  for (const h of [-36, 0, 36]) {
    const probe = utc + h * 3600000;
    const candidate = utc - (Date.parse(wall(probe, z) + "Z") - probe);
    if (wall(candidate, z) === s) found.add(candidate);
  }
  return [...found].sort((a, b) => a - b);
}
function when(ms: number, z: string) {
  return (
    wall(ms, z).replace("T", " ") +
    " " +
    z +
    " · UTC " +
    new Date(ms).toISOString().slice(0, 16).replace("T", " ")
  );
}
function zone(m: Item) {
  try {
    if (m.scheduleZone) {
      wall(0, m.scheduleZone);
      return m.scheduleZone;
    }
  } catch {}
  return local;
}
export function scheduleLabel(m: Item) {
  if (!m.schedule) return "";
  const z = zone(m);
  return (
    when(m.schedule, z) +
    (z !== local ? " · 本机 " + stamp(m.schedule).replace("T", " ") : "")
  );
}
export function unresolved(m: Item) {
  if (!m.scheduleWall) return false;
  return (
    !m.schedule ||
    m.scheduleZone !== zone(m) ||
    wall(m.schedule, zone(m)) !== m.scheduleWall
  );
}
function suggestion(now: number, z: string) {
  const ymd = wall(now, z).slice(0, 10);
  for (let i = 0; i < 8; i++) {
    const day = new Date(Date.parse(ymd + "T00:00Z") + i * 86400000);
    if ([0, 6].includes(day.getUTCDay())) continue;
    for (const time of ["09:00", "14:00"]) {
      const s = day.toISOString().slice(0, 10) + "T" + time;
      if (instants(s, z)[0] > now + 5 * 60000) return s;
    }
  }
  return "";
}
export function Schedule({
  m,
  change,
}: {
  m: Item;
  change: (patch: object) => void;
}) {
  const { now } = useApp();
  const z = zone(m);
  const s = m.scheduleWall || (m.schedule ? wall(m.schedule, z) : "");
  const possible = s ? instants(s, z) : [];
  const next = suggestion(now, z);
  function choose(s: string, z: string) {
    const valid = s ? instants(s, z) : [];
    change({
      scheduleZone: z,
      scheduleWall: s,
      schedule: valid.length === 1 ? valid[0] : 0,
    });
  }
  return (
    <div className="stack schedulePicker">
      <label>
        收件人时区
        <select value={z} onChange={(e) => choose(s, e.target.value)}>
          {[...new Set([z, ...zones])].map((x) => (
            <option key={x} value={x}>
              {x}
              {x === local ? "（本机）" : ""}
            </option>
          ))}
        </select>
      </label>
      <small>
        按所选地区的当地时间预约。切换时区保留输入的钟点，重新计算发送时间。
      </small>
      <label>
        定时发送 · {z}
        <input
          aria-label="定时发送"
          type="datetime-local"
          value={s}
          onChange={(e) => choose(e.target.value, z)}
        />
      </label>
      {next && (
        <button className="blue" onClick={() => choose(next, z)}>
          建议工作时段 · {next.replace("T", " ")}
        </button>
      )}
      {s && !possible.length && (
        <div role="alert" className="notice">
          当地没有这个时间，请避开夏令时跳时。
        </div>
      )}
      {possible.length > 1 && (
        <div className="notice stack">
          当地时间重复，请选择具体时刻
          {possible.map((t) => (
            <label key={t} className="row">
              <input
                type="radio"
                name="repeatHour"
                checked={m.schedule === t}
                onChange={() => change({ schedule: t })}
              />
              {when(t, z)}
            </label>
          ))}
        </div>
      )}
      {s && (
        <button className="btn" onClick={() => choose("", z)}>
          改为立即发送
        </button>
      )}
    </div>
  );
}
