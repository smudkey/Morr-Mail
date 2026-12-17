import { useEffect, useState } from "react";
import {
  Bell,
  Video,
  MoreHorizontal,
  Sparkles,
  FileText,
  CalendarDays,
} from "lucide-react";
import { active, Item, hasAssistant, day, dateLabel, fresh } from "./data";
import { MeetingBanner, eventTime } from "./Clashes";
import { hasLink, Join } from "./Meeting";
import { useApp } from "./ui";
import { overlaps } from "./conflicts";

export const isMeeting = (e: Item) =>
  !e.allDay && (!e.eventType || e.eventType === "meeting");
function useMeetings() {
  const { d, now } = useApp();
  return active(d).filter((e) => e.end > now && isMeeting(e));
}
function remaining(e: Item, now: number) {
  const t = Math.max(0, Math.ceil((e.start - now) / 1000));
  const pad = (v: number) => String(v).padStart(2, "0");
  return t >= 86400
    ? dateLabel(e.start)
    : (t >= 3600 ? pad(Math.floor(t / 3600)) + ":" : "") +
        pad(Math.floor(t / 60) % 60) +
        ":" +
        pad(t % 60);
}
function Controls({ e, mini = false }: { e: Item; mini?: boolean }) {
  const { d, online, open, now } = useApp();
  const ai = hasAssistant(d, online);
  return (
    <>
      <button className="summarize" onClick={() => open("brief", e)}>
        {ai ? <Sparkles /> : <FileText />}
        {ai ? "会前简报" : "会议资料"}
      </button>
      {hasLink(e) ? (
        <Join event={e} className="joinNow" />
      ) : (
        <button className="joinNow" onClick={() => open("event", e)}>
          <CalendarDays />
          会议详情
        </button>
      )}
      {mini && (
        <button
          title="更多会议操作"
          onClick={() => open(now < e.start ? "alerts" : "event", e)}
        >
          <MoreHorizontal />
        </button>
      )}
    </>
  );
}
function Single({ e }: { e?: Item }) {
  const { open, now } = useApp();
  if (!e)
    return (
      <div className="noMeeting">
        <CalendarDays />
        暂无即将开始的会议
        <button className="end" onClick={() => open("alerts")}>
          <Bell />
          提醒设置
        </button>
      </div>
    );
  const upcoming = now < e.start;
  const participants = e.guests || e.attendees || [];
  return (
    <section className="hubMeeting">
      <div className="hubWhen">
        <button onClick={() => open("event", e)}>
          <span>
            <i />
            {upcoming ? "下一场会议" : "会议进行中"}
          </span>
          <strong>{eventTime(e, now)}</strong>
        </button>
        <button
          className="hubRem"
          onClick={() => open(upcoming ? "alerts" : "event", e)}
        >
          {upcoming ? (
            <>
              <Bell />
              {e.offset < 0
                ? "不提醒"
                : e.offset === 0
                  ? "开始时提醒"
                  : "提前 " + (e.offset ?? 15) + " 分钟"}
            </>
          ) : (
            <>
              <MoreHorizontal />
              更多
            </>
          )}
        </button>
      </div>
      <button className="hubTopic" onClick={() => open("event", e)}>
        <span>
          <strong>{e.title}</strong>
          {upcoming && day(e.start) === day(now) && (
            <small>还有 {remaining(e, now)}</small>
          )}
        </span>
        <span>
          <Video />
          {e.place || "未填写地点"}
          {participants.length > 0 && <em>{participants.length} 人参会</em>}
        </span>
      </button>
      <div className="hubControls">
        <Controls e={e} />
      </div>
    </section>
  );
}
export function MeetingCard() {
  const events = useMeetings();
  return (
    <div id="nextMeeting">
      <MeetingBanner events={events} single={(e) => <Single e={e} />} />
    </div>
  );
}
export function MeetingStrip({ home }: { home: boolean }) {
  const { now, open } = useApp();
  const events = useMeetings();
  const e = events[0];
  const [past, set] = useState(false);
  useEffect(() => {
    const el = document.getElementById("nextMeeting");
    if (!el || !home) {
      set(false);
      return;
    }
    const obs = new IntersectionObserver(([entry]) =>
      set(entry.boundingClientRect.bottom <= 0),
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [home, e?.id]);
  if (!e || (home && !past) || e.start - now > 3600000) return null;
  const clash = events.some((x) => x.id !== e.id && overlaps(e, x));
  return (
    <div className={"meetingStrip " + (home ? "floating" : "")}>
      <button
        onClick={() =>
          clash
            ? open("clashes", fresh("clashes", { focus: e.id }))
            : open("event", e)
        }
      >
        <Bell />
        <b>{now >= e.start ? "会议进行中" : remaining(e, now)}</b>
        <span>{clash ? "时间冲突" : e.title}</span>
      </button>
      <Controls e={e} mini />
    </div>
  );
}
