import { useState } from "react";
import { pref } from "./Studio";
import {
  CalendarRange,
  Check,
  ChevronRight,
  Files,
  Plus,
  Sparkles,
  Clock3,
  ArrowUpRight,
} from "lucide-react";
import {
  Item,
  active,
  day,
  shiftDay,
  fmt,
  hm,
  dateLabel,
  hasAssistant,
  fresh,
  pending,
  api,
} from "./data";
import { bounds } from "./conflicts";
import { useApp, Avatar, Empty } from "./ui";
import { Timeline } from "./Home";
import { parse } from "./Actions";
import { MeetingCard, isMeeting } from "./MeetingStrip";

export function waiting(t: Item) {
  return !t.done && ["waiting", "partial"].includes(t.lane);
}
export function period(now: number, weekly: boolean) {
  const today = bounds(now).start;
  const start = weekly
    ? shiftDay(today, -((new Date(today).getDay() + 6) % 7))
    : today;
  return { start, end: shiftDay(start, weekly ? 7 : 1) };
}
function useMetrics(weekly: boolean) {
  const { d, now } = useApp();
  const { start, end } = period(now, weekly);
  const within = (t: number) => t >= start && t < end;
  const scheduledForPeriod = (t: Item) =>
    !waiting(t) && within(t.due || t.created || t.updated);
  const tasks = d.task
    .filter(scheduledForPeriod)
    .sort((a, b) => (a.due || Infinity) - (b.due || Infinity));
  const mail = d.mail.filter(
    (m) => within(m.date) && ["inbox", "archive"].includes(m.box),
  );
  const events = active(d).filter((e) => e.start < end && e.end > start);
  const hours = (a: number, b: number) =>
    events.reduce(
      (sum, e) => sum + Math.max(0, Math.min(e.end, b) - Math.max(e.start, a)),
      0,
    ) / 3600000;
  return {
    tasks,
    mail,
    events,
    wait: d.task
      .filter(waiting)
      .sort((a, b) => (a.due || Infinity) - (b.due || Infinity)),
    hours: Math.round(hours(start, end) * 100) / 100,
    days: Array.from({ length: weekly ? 7 : 9 }, (_, i) => {
      const inc = weekly ? 86400000 : 3600000;
      const base = weekly ? shiftDay(start, i) : start + (9 + i) * inc;
      return hours(base, weekly ? shiftDay(base, 1) : base + inc);
    }),
  };
}
export function SourceButton({ t }: { t: Item }) {
  const { run, d, open } = useApp();
  return t.source ? (
    <button
      className="hubMinor"
      onClick={() =>
        run(async () =>
          open(
            "read",
            d.mail.find((m) => m.id === t.source) ||
              (await api("/mail/" + t.source)),
          ),
        )
      }
    >
      原邮件
      <ArrowUpRight />
    </button>
  ) : null;
}
function TaskRow({ t }: { t: Item }) {
  const { open, save, d } = useApp();
  const source = d.mail.find((m) => m.id === (t.reply || t.source));
  const title = t.title;
  return (
    <div className="hubRow">
      <button
        className="hubCheck"
        role="checkbox"
        aria-label={(t.done ? "恢复 " : "完成 ") + title}
        aria-checked={!!t.done}
        onClick={() => save({ ...t, done: !t.done })}
      >
        {t.done && <Check />}
      </button>
      <button className="hubTitle" onClick={() => open("task", t)}>
        <b>{title}</b>
        <small>
          {[
            t.source
              ? !t.reply && source?.done && !t.done
                ? "原信已处理，仍需跟进"
                : "邮件跟进"
              : "",
            source?.sender || t.person,
            source?.subject !== title ? source?.subject : "",
            t.done ? "已完成" : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </button>
      {t.due > 0 && <time>{fmt(t.due)}</time>}
      {source && (
        <button className="hubMinor" onClick={() => open("read", source)}>
          {t.reply ? "看回信" : "看原信"}
          <ChevronRight />
        </button>
      )}
    </div>
  );
}
function WaitRow({ t }: { t: Item }) {
  const { d, open } = useApp();
  const source = d.mail.find((m) => m.id === t.source);
  return (
    <div className="hubRow">
      <Avatar m={source || { ...t, sender: t.person || "待" }} />
      <button className="hubTitle" onClick={() => open("task", t)}>
        <b>{t.title}</b>
        <small>
          {t.person || source?.sender || "等待回复"}　
          {t.due ? fmt(t.due) + " 提醒" : "未设提醒"}
        </small>
      </button>
      <SourceButton t={t} />
    </div>
  );
}
export function MetricDetail({ obj }: { obj: Item }) {
  const { tasks, events, wait, mail } = useMetrics(!!obj.weekly);
  const { open, go, d } = useApp();
  const groups = [tasks, events, wait, mail];
  const a = groups[obj.index];
  return (
    <div className="stack">
      <h3>
        {obj.index === 2
          ? "所有未结束的等待"
          : (obj.weekly ? "本周" : "今日") +
            (obj.index === 0 ? "事项进度" : obj.label)}
      </h3>
      {obj.index === 0 && (
        <p>
          仅统计本期任务，待处理邮件和等待回复单独列出。已完成{" "}
          {tasks.filter((t) => t.done).length} / {tasks.length} 项
        </p>
      )}
      {obj.index === 3 && (
        <p>
          {mail.length} 封来信 ·{" "}
          {mail.filter((m) => m.box === "inbox" && !m.seen).length} 封未读
          {d.total > d.mail.length ? "（已载入范围）" : ""}
        </p>
      )}
      {a.map((x) =>
        obj.index === 0 ? (
          <TaskRow key={x.id} t={x} />
        ) : obj.index === 2 ? (
          <WaitRow key={x.id} t={x} />
        ) : (
          <button
            className="line"
            key={x.id}
            onClick={() => open(obj.index === 1 ? "event" : "read", x)}
          >
            <span className="entry">
              <b>{x.subject || x.title}</b>
              <small>
                {x.sender || x.place}　
                {obj.index === 1
                  ? fmt(x.start) + " – " + fmt(x.end)
                  : fmt(x.date)}
              </small>
            </span>
            <ChevronRight />
          </button>
        ),
      )}
      {!a.length && <Empty>暂无记录</Empty>}
      <button
        className="btn"
        onClick={() => go(["跟进", "日程", "跟进", "邮件"][obj.index])}
      >
        打开{["跟进", "日历", "跟进", "邮件"][obj.index]}
      </button>
    </div>
  );
}
export function Hub({ weekly }: { weekly: boolean }) {
  const { d, now, go, open, online } = useApp();
  const { tasks, mail, events, wait, hours, days } = useMetrics(weekly);
  const dt = new Date(now),
    h = dt.getHours(),
    assisted = hasAssistant(d, online);
  const account = d.account.find((a) => !a.disabled && a.id !== "local");
  const local = d.account.find((a) => !a.disabled && a.id === "local");
  const name =
    account?.displayName?.trim() ||
    account?.address?.split("@")[0]?.trim() ||
    local?.displayName?.trim() ||
    (d.mail.some((m) => m.sample) ? "Alex" : "本地用户");
  const todo = tasks.filter((t) => !t.done);
  const count = todo.length;
  const pendingCount = pending(d, now).length;
  const complete = tasks.length - count;
  const pct = tasks.length ? Math.round((complete * 100) / tasks.length) : 0;
  const [chosen, setDay] = useState<number>();
  const date =
    weekly &&
    chosen &&
    day(chosen) >= day(period(now, true).start) &&
    chosen < period(now, true).end
      ? chosen
      : now;
  const labels = [
    "已完成任务",
    "已排日程",
    "等待回复",
    assisted ? "邮件简报" : "收到邮件",
  ];
  const numbers = [complete, hours, wait.length, mail.length];
  const unit = ["/ " + tasks.length + " 项", "小时", "件", "封"];
  const max = Math.max(...days, 1);
  const side = pref<string>("side", "right");
  return (
    <>
      <div className="hubGreet">
        <button className="hubDate" onClick={() => go("日程")} title="打开日历">
          <span>星期{"日一二三四五六"[dt.getDay()]}</span>
          <b>{dt.getDate()}</b>
        </button>
        <div className="hubHello">
          <h1 title={name}>
            {h < 6
              ? "夜深了"
              : h < 12
                ? "早上好"
                : h < 18
                  ? "下午好"
                  : "晚上好"}
            ，{name}
          </h1>
          <p>
            {weekly ? "本周" : "今天"}有{" "}
            <b>{events.filter(isMeeting).length} 场会议</b>，
            <b>{count} 项任务</b>，另有 <b>{pendingCount} 封邮件</b>待处理。
          </p>
        </div>
        <div className="hubClock">
          <strong>{hm(now)}</strong>
          <small>{dateLabel(now)}</small>
        </div>
        <button className="hubBrief" onClick={() => open("brief")}>
          {assisted ? <Sparkles /> : <CalendarRange />}
          {assisted ? "今日简报" : "今日概览"}
        </button>
      </div>
      <MeetingCard />
      <section className="hubStats" aria-label="工作统计">
        {labels.map((label, i) => (
          <button
            key={label}
            onClick={() =>
              open("metric", fresh("metric", { index: i, weekly, label }))
            }
          >
            <span>
              {label}
              <small>
                <strong>{numbers[i]}</strong> {unit[i]}
              </small>
            </span>
            {i === 0 ? (
              <span
                className="hubRing"
                style={{
                  background: "conic-gradient(#4e65ff " + pct + "%,#ebeffb 0)",
                }}
              >
                <b>{pct}%</b>
              </span>
            ) : i === 1 ? (
              <span className="hubBars">
                {days.map((n, j) => (
                  <i
                    key={j}
                    style={{ height: Math.max(9, (n / max) * 100) + "%" }}
                  />
                ))}
              </span>
            ) : i === 2 ? (
              <span className="hubPeople">
                {wait.slice(0, 3).map((t) => (
                  <Avatar
                    key={t.id}
                    m={
                      d.mail.find((m) => m.id === t.source) || {
                        ...t,
                        sender: t.person || "待",
                      }
                    }
                  />
                ))}
              </span>
            ) : (
              <i className="hubFiles">
                <Files />
              </i>
            )}
          </button>
        ))}
      </section>
      <div className={"hubGrid panels-" + side}>
        <section>
          <div className="hubHead">
            <h3>{assisted ? "待你决策" : "待处理事项"}</h3>
            <span>{count}</span>
            <button onClick={() => open("task")}>
              <Plus />
              添加任务
            </button>
          </div>
          {todo.slice(0, 5).map((t) => (
            <TaskRow key={t.id} t={t} />
          ))}
          {!count && <Empty>暂无待处理事项</Empty>}
          {todo.length > 5 && (
            <button
              className="blue"
              onClick={() =>
                open("metric", fresh("metric", { index: 0, weekly }))
              }
            >
              查看全部事项
            </button>
          )}
        </section>
        <section>
          <div className="hubHead">
            <h3>日程</h3>
            <button onClick={() => go("日程")}>
              打开日历
              <ChevronRight />
            </button>
          </div>
          {weekly && (
            <div className="week">
              {Array.from("一二三四五六日", (s, i) => {
                const a = shiftDay(period(now, true).start, i);
                return (
                  <button
                    key={s}
                    onClick={() => setDay(a)}
                    className={day(a) === day(date) ? "selected" : ""}
                  >
                    {s}
                    <b>{new Date(a).getDate()}</b>
                  </button>
                );
              })}
            </div>
          )}
          <Timeline
            date={date}
            list={events.filter(
              (e) => e.start < bounds(date).end && e.end > bounds(date).start,
            )}
          />
        </section>
        <section>
          <div className="hubHead">
            <h3>等待回复</h3>
            <span>{wait.length}</span>
            <button onClick={() => go("跟进", "waiting")}>
              管理跟进
              <ChevronRight />
            </button>
          </div>
          {wait.slice(0, 4).map((t) => (
            <WaitRow key={t.id} t={t} />
          ))}
          {!wait.length && <Empty>暂无等待回复的事项</Empty>}
        </section>
        <section>
          <div className="hubHead">
            <h3>{assisted ? "Agent 动态" : "操作动态"}</h3>
            <button onClick={() => open("agent", parse("归档记录", now))}>
              归档记录
              <ChevronRight />
            </button>
          </div>
          {d.activity.slice(0, 4).map((a) => (
            <div className="hubRow" key={a.id}>
              <Clock3 />
              <span className="hubTitle">{a.title}</span>
              <small>{fmt(a.updated)}</small>
            </div>
          ))}
          {!d.activity.length && <Empty>暂无操作记录</Empty>}
        </section>
      </div>
    </>
  );
}
