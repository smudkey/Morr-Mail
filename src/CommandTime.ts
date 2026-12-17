import { day, shiftDay, fresh, Item } from "./data";

const numeral = String.raw`(?:\d{1,3}|[零一二三四五六七八九十两]{1,3})`;
const clock = new RegExp(
  "(凌晨|早上|上午|中午|下午|晚上)?\\s*(" +
    numeral +
    ")(?:[:：](\\d{1,2})|[点时](半|一刻|三刻|" +
    numeral +
    "分?)?)",
);
function number(s: string): number {
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  if (s.includes("十")) {
    const [a, b] = s.split("十");
    return (a ? number(a) : 1) * 10 + number(b);
  }
  return Number(
    [...s]
      .map((x) => "零一二三四五六七八九".indexOf(x === "两" ? "二" : x))
      .join(""),
  );
}

function at(date: number, m: RegExpMatchArray, period = "") {
  const part = m[1] || period;
  let h = number(m[2]);
  const minute = m[3] || m[4] || "";
  const min =
    minute === "半"
      ? 30
      : minute === "一刻"
        ? 15
        : minute === "三刻"
          ? 45
          : number(minute.replace("分", ""));
  if (h > 23 || min > 59 || h < 0 || min < 0) return 0;
  if (/下午|晚上/.test(part) && h < 12) h += 12;
  if (part === "中午" && h < 6) h += 12;
  if (part === "凌晨" && h === 12) h = 0;
  const t = new Date(date);
  t.setHours(h, min, 0, 0);
  return t.getHours() === h ? +t : 0;
}

export function schedule(text: string, now: number): Item | undefined {
  const reminder = /提醒我|跟进|待办|提醒一下|^提醒/.test(text);
  if (!reminder && !/安排|新建会议|^日程|^预约|排个会|添加日程/.test(text))
    return;
  if (
    /^(?:找|查|搜|不要|取消|别|禁止)/.test(text) ||
    /^(?:项目|会议)安排$/.test(text)
  )
    return;
  let title = text;
  const explicit = text.match(
    /(?<![\d:：])(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?![\d:：])[日号]?/,
  );
  const weekday = text.match(
    /(下下周|下周|本周|这周|周|星期)([一二三四五六日天])/,
  );
  const relative = text.match(/大后天|后天|今天|明天|明早|明晚|今晚|今早/);
  const later = text.match(
    new RegExp("(" + numeral + "|半)(?:个)?(分钟|小时|天)后"),
  );
  const today = +new Date(day(now) + "T00:00");
  let date = today;
  if (explicit) {
    const year = Number(explicit[1] || new Date(now).getFullYear()),
      month = +explicit[2],
      d = +explicit[3];
    const chosen = new Date(year, month - 1, d);
    date =
      chosen.getMonth() === month - 1 && chosen.getDate() === d && year >= 1970
        ? +chosen
        : 0;
    title = title.replace(explicit[0], "");
  } else if (weekday) {
    const delta =
      Math.min(6, "一二三四五六日天".indexOf(weekday[2])) -
      ((new Date(now).getDay() + 6) % 7);
    date = shiftDay(
      today,
      delta +
        (weekday[1] === "下周"
          ? 7
          : weekday[1] === "下下周"
            ? 14
            : delta < 0 && ["周", "星期"].includes(weekday[1])
              ? 7
              : 0),
    );
    title = title.replace(weekday[0], "");
  } else if (relative) {
    date = shiftDay(
      today,
      relative[0] === "大后天"
        ? 3
        : relative[0] === "后天"
          ? 2
          : relative[0].startsWith("明")
            ? 1
            : 0,
    );
    title = title.replace(relative[0], "");
  } else if (later) {
    date =
      later[2] === "天"
        ? shiftDay(today, number(later[1]))
        : now +
          (later[1] === "半" ? 0.5 : number(later[1])) *
            (later[2] === "小时" ? 3600000 : 60000);
    title = title.replace(later[0], "");
  }
  const duration = title.match(
    new RegExp(
      "(?:持续|时长|用时)?(" + numeral + "|半)(?:个)?(小时|分钟)(?!后)",
    ),
  );
  const length = duration
    ? duration[1] === "半"
      ? 30
      : number(duration[1]) * (duration[2] === "小时" ? 60 : 1)
    : 60;
  if (duration) title = title.replace(duration[0], "");
  const startMatch = title.match(clock);
  const phase =
    relative?.[0].endsWith("晚") || text.includes("晚上")
      ? "晚上"
      : relative?.[0].endsWith("早")
        ? "早上"
        : "";
  let start = startMatch
    ? at(date, startMatch, phase)
    : later && later[2] !== "天"
      ? date
      : !weekday && !relative && !later && !explicit
        ? reminder
          ? 0
          : now + 3600000
        : new Date(date).setHours(
            phase === "晚上"
              ? 19
              : text.includes("下午")
                ? 14
                : text.includes("中午")
                  ? 12
                  : 9,
            0,
            0,
            0,
          );
  if (!date) start = 0;
  if (!startMatch && start)
    title = title.replace(/早上|上午|中午|下午|晚上/, "");
  let end = start ? start + length * 60000 : 0;
  if (startMatch) {
    const rest = title.slice(startMatch.index! + startMatch[0].length);
    const to = rest.match(/^\s*(?:到|至|[-~～—])\s*/);
    title = title.replace(startMatch[0], "");
    if (to) {
      const last = rest.slice(to[0].length).match(clock);
      if (last && last.index === 0) {
        end = start ? at(date, last, startMatch[1] || phase) : 0;
        if (end <= start) end = 0;
        title = title.replace(to[0] + last[0], "");
      }
    }
  }
  const place = title.match(/(?:地点[是：:]?|在)([^，,。\s]+)(?=[，,。\s]|$)/);
  if (place && !reminder && /会议室|大厅|楼|中心|室|厅|园区/.test(place[1]))
    title = title.replace(place[0], "");
  else if (place) place[1] = "";
  title = title
    .replace(
      /(?:安排|新建会议|添加日程|^日程|提醒一下|提醒我|提醒|跟进|待办|排个会)(?:一个|一场|个)?/,
      "",
    )
    .replace(/^[，,：:\s]+|[，,：:\s]+$/g, "")
    .trim();
  const note =
    !date || (startMatch && !start) || (!reminder && !end)
      ? "日期或时间无效，请补齐后再保存。"
      : start && start < now
        ? "时间已过，请核对日期和时刻。"
        : !startMatch && (!later || later[2] === "天")
          ? "未指定时刻，请核对建议时间。"
          : "请核对后保存。";
  const suggestion = { title, command: text, commandHint: note };
  if (reminder)
    return fresh("task", { ...suggestion, due: start, done: false });
  return fresh("event", {
    ...suggestion,
    eventType: /出差|行程|航班|高铁/.test(text)
      ? "travel"
      : /预约|就诊/.test(text)
        ? "appointment"
        : "meeting",
    start,
    end,
    place: place?.[1] || "",
    offset: 15,
    suggested: true,
  });
}
