import {
  active,
  day,
  displayRange,
  fresh,
  Item,
  shiftDay,
  stamp,
} from "./data";
import { overlaps, rangeLabel, duration as durationLabel } from "./conflicts";
import { useApp } from "./ui";

export function appointment(m: Item) {
  const s = (m.subject + "\n" + m.body.slice(0, 8000)).split(
    /\n(?:>|-- |On .* wrote:)/,
  )[0];
  const date = s.match(
    /(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})日?|今天|明天|后天/,
  );
  const time = s.match(
    /(上午|下午|晚上|中午)?\s*(\d{1,2})(?:[:：](\d{2})|[点时](半)?)(?:\s*(?:到|至|[-~—])\s*(\d{1,2})(?:[:：](\d{2})|[点时](半)?))?/,
  );
  const place =
    s
      .match(/(?:地点|地址|会场|Location)\s*[:：]\s*([^\r\n，。]{1,140})/i)?.[1]
      ?.trim() || "";
  const url =
    s.match(
      /(?:入会|会议|Meeting|Join|视频|链接)[^\n]{0,20}?(https:\/\/[^\s<>，。；）)]+)/i,
    )?.[1] || "";
  const source = new Date(m.date);
  let start = 0,
    end = 0;
  if (date && time) {
    const base = date[2]
      ? new Date(+(date[1] || source.getFullYear()), +date[2] - 1, +date[3])
      : new Date(shiftDay(+source, ["今天", "明天", "后天"].indexOf(date[0])));
    const hour = (n: number) =>
      n < 12 && ["下午", "晚上", "中午"].includes(time[1]) ? n + 12 : n;
    const h = hour(+time[2]),
      mm = +(time[3] || (time[4] ? 30 : 0));
    if (
      (!date[2] ||
        (base.getMonth() + 1 === +date[2] && base.getDate() === +date[3])) &&
      h < 24 &&
      mm < 60
    ) {
      start = base.setHours(h, mm, 0, 0);
      if (time[5]) {
        const last = hour(+time[5]),
          mins = +(time[6] || (time[7] ? 30 : 0));
        if (last < 24 && mins < 60) end = base.setHours(last, mins, 0, 0);
      }
    }
  }
  return fresh("event", {
    source: m.id,
    eventType: "appointment",
    title: m.subject,
    place,
    url,
    start,
    end: end > start ? end : 0,
    offset: 15,
    details: "联系人：" + (m.address || m.sender),
    evidence:
      [date?.[0], time?.[0]].filter(Boolean).join(" ") || "未找到明确时间",
  });
}
export function Slots({
  event: e,
  choose,
}: {
  event: Item;
  choose?: (x: Item) => void;
}) {
  const { d, now, open } = useApp();
  if (
    !e.start ||
    e.end <= e.start ||
    !e.end ||
    e.cancelled ||
    e.attendance === "DECLINED"
  )
    return null;
  const duration = e.end - e.start;
  const events = active(d).filter((x) => x.id !== e.id);
  const overlap = (t: number) =>
    events.filter((x) => x.start < t + duration && x.end > t);
  const conflicts = events.filter((x) => overlaps(x, e));
  const candidates: Item[] = [];
  const first = Math.max(now, e.start);
  if (duration <= 9 * 3600000)
    for (let i = 0; i < 14 && candidates.length < 3; i++) {
      const dt = new Date(shiftDay(first, i));
      if ([0, 6].includes(dt.getDay())) continue;
      const last = dt.setHours(18, 0, 0, 0);
      for (
        let t = dt.setHours(9, 0, 0, 0);
        t + duration <= last;
        t += 1800000
      ) {
        if (t >= first && t >= e.end && !overlap(t).length) {
          candidates.push({ ...e, start: t, end: t + duration });
          break;
        }
      }
    }
  function propose(slot: Item) {
    const account = d.account.find((x) => x.id === e.account);
    const source = d.mail.find((x) => x.id === e.source);
    open(
      "compose",
      fresh("draft", {
        account: e.account,
        to: e.organizer,
        subject: "改期建议：" + e.title,
        body:
          "您好，\n\n关于「" +
          e.title +
          "」，请问能否将 " +
          stamp(e.start).replace("T", " ") +
          " 的会议调整至 " +
          day(slot.start).slice(0, 4) +
          " 年 " +
          displayRange(slot) +
          "（" +
          Intl.DateTimeFormat().resolvedOptions().timeZone +
          "）？如不方便，也请告知其他可选时间。\n\n谢谢！",
        signature: account?.signature || "",
        files: [],
        source: e.source,
        sourceRev: source?.rev,
        contextCursor: d.cursor,
      }),
    );
  }
  return (
    <>
      {conflicts.length > 0 && (
        <div className="clashGroup">
          <b>与 {conflicts.length} 场日程时间重叠</b>
          {conflicts.map((x) => {
            const start = Math.max(x.start, e.start),
              end = Math.min(x.end, e.end);
            return (
              <div key={x.id} className="clashPair">
                <b>{x.title}</b>
                <small>
                  {rangeLabel(start, end, true)} · 重叠{" "}
                  {durationLabel(end - start)}
                </small>
              </div>
            );
          })}
        </div>
      )}
      {!e.allDay && (choose || e.canReply) && (
        <details className="kit">
          <summary>{choose ? "查看其他空闲时段" : "建议改期"}</summary>
          <small>
            按本机日历和时区，查找未来两周工作日 09:00–18:00 的空档。
            {!choose && "仅起草协商邮件，收到新邀请后再更新日历。"}
          </small>
          {candidates.map((x) => (
            <div className="line wrap" key={x.start}>
              {displayRange(x)}
              <button
                className="blue end"
                onClick={() => (choose ? choose(x) : propose(x))}
              >
                {choose ? "采用" : "起草改期邮件"}
              </button>
            </div>
          ))}
          {!candidates.length && <p>未找到合适的工作时段</p>}
        </details>
      )}
    </>
  );
}
