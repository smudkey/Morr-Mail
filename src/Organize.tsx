import { PromiseReview } from "./Promises";
import { Handoff } from "./Handoff";
import { DailyChanges } from "./Changes";
import { Replies } from "./Delivery";
import { Join, Logistics } from "./Meeting";
import { entries, label, at, eventTypes, TimePicker, NowLine } from "./Planner";
import { OrganizeInvite } from "./Host";
import { Minutes, lanes } from "./Follow";
import { MeetingPack, OfflineLibrary } from "./Packs";
import { useState } from "react";
import {
  Plus,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Trash2,
  Folder,
  Mail,
} from "lucide-react";
import { useApp, FileButton, Empty } from "./ui";
import {
  Item,
  active,
  calendarEvents,
  displayRange,
  covers,
  shiftDay,
  fresh,
  fmt,
  stamp,
  day,
  hm,
  dateLabel,
  put,
  Failure,
  FileRef,
  pending,
} from "./data";
import { ClashLink } from "./Clashes";
import { dayConflicts, clashes, bounds } from "./conflicts";
import { hasAssistant } from "./data";
import { useCalendarCreate } from "./useCalendarCreate";
import { WorkWeek } from "./WorkWeek";
import { Timeline } from "./Home";

export function Calendar() {
  const quickCreate = useCalendarCreate();
  const { d, now, open, online } = useApp();
  const [view, set] = useState("工作周"),
    [t, move] = useState(now);
  const month = view === "月",
    week = view === "周";
  const weekstart = (dt: number) =>
    shiftDay(dt, -((new Date(dt).getDay() + 6) % 7));
  const first = +new Date(day(t).slice(0, 7) + "-01T12:00");
  const events = calendarEvents(d);
  const dates = Array.from({ length: month ? 42 : week ? 7 : 1 }, (_, i) =>
    shiftDay(month ? weekstart(first) : week ? weekstart(t) : t, i),
  );
  const days = dates.map((dt) => {
    const current = events.filter((e) => covers(e, dt));
    const ids = new Set(
      dayConflicts(current, dt).flatMap((g) => g.items.map((x) => x.id)),
    );
    return { dt, current: entries(current, d.task, dt), ids };
  });
  const agenda = entries(events, d.task, t, 7);
  const meetings = agenda.filter((e) => e.kind === "event");
  const marked = new Set(
    clashes(meetings, bounds(t).start, bounds(shiftDay(t, 7)).start).flatMap(
      (g) => g.items.map((x) => x.id),
    ),
  );
  const step = (s: number) => {
    let dt = new Date(first);
    move(
      month
        ? dt.setMonth(dt.getMonth() + s)
        : shiftDay(t, s * (week || view === "议程" ? 7 : 1)),
    );
  };
  return (
    <div className={view === "工作周" ? "wkPage workspace" : "card workspace"}>
      {view === "工作周" ? (
        <WorkWeek t={t} move={move} show={set} />
      ) : (
        <div className="row wrap">
          <h2>日程</h2>
          <button className="blue" onClick={() => open("alerts")}>
            批量提醒
          </button>
          <button className="btn" onClick={() => move(now)}>
            今天
          </button>
          <button onClick={() => step(-1)}>
            <ChevronLeft />
          </button>
          <b>{day(t).slice(0, 7)}</b>
          <button onClick={() => step(1)}>
            <ChevronRight />
          </button>
          <button
            className="primary end"
            onClick={() =>
              open(
                "event",
                fresh("event", {
                  start: t + 3600000,
                  end: t + 7200000,
                  offset: 15,
                }),
              )
            }
          >
            <Plus />
            新建日程
          </button>
        </div>
      )}
      <CalendarExchange />
      <div className="tabs">
        {["工作周", "日", "周", "月", "议程"].map((v) => (
          <button
            key={v}
            className={view === v ? "on" : ""}
            onClick={() => set(v)}
          >
            {v}
          </button>
        ))}
      </div>
      {view === "议程" && (
        <>
          <h3>
            {day(t)} 至 {day(shiftDay(t, 6))}
          </h3>
          <ClashLink
            list={meetings}
            t={t}
            until={bounds(shiftDay(t, 7)).start}
            full
          />
        </>
      )}
      {view === "工作周" ? (
        <button className="blue" onClick={() => open("alerts")}>
          批量提醒
        </button>
      ) : view === "议程" ? (
        agenda.length ? (
          agenda.map((e, i) => (
            <div key={e.id}>
              {at(e) > now &&
                (i === 0 || at(agenda[i - 1]) <= now) &&
                day(t) <= day(now) &&
                day(shiftDay(t, 6)) >= day(now) && <NowLine />}
              <button
                className={
                  "line wrap agendaItem " +
                  (e.kind === "task" ? "deadline" : "")
                }
                onClick={() => open(e.kind, e)}
              >
                {e.kind === "task" ? fmt(e.due) : displayRange(e)} · {label(e)}{" "}
                <b>{e.title}</b>
                {marked.has(e.id) && (
                  <span className="conflictTag">时间冲突</span>
                )}
                {e.attendance === "DECLINED" && " · 已拒绝"}
                {e.place}
              </button>
              {i === agenda.length - 1 &&
                at(e) <= now &&
                day(now) <= day(shiftDay(t, 6)) &&
                day(t) <= day(now) && <NowLine />}
            </div>
          ))
        ) : (
          <Empty>暂无日程</Empty>
        )
      ) : view === "日" ? (
        <>
          <h3>{dateLabel(t)}</h3>
          <TimePicker key={day(t)} date={t} />
          <Timeline date={t} list={events.filter((e) => covers(e, t))} />
        </>
      ) : (
        <div className="scroll">
          <div className={"calendar " + (week ? "weekly" : "")}>
            {days.map(({ dt, current, ids }) => (
              <div
                key={dt}
                className={day(dt) === day(now) ? "today" : ""}
                title="双击日期空白处新建日程"
                {...quickCreate((cell, point) => {
                  if (
                    document.elementFromPoint(point.clientX, point.clientY) !==
                    cell
                  )
                    return;
                  const start = new Date(dt).setHours(9, 0, 0, 0);
                  const next = Math.ceil(now / 1800000) * 1800000;
                  const from =
                    day(now) === day(dt) && day(next) === day(dt)
                      ? Math.max(start, next)
                      : start;
                  return { start: from, end: from + 3600000 };
                })}
              >
                <button
                  onClick={() => {
                    move(dt);
                    set("日");
                  }}
                >
                  {"日一二三四五六"[new Date(dt).getDay()]} ·{" "}
                  {new Date(dt).getDate()}
                </button>
                {ids.size > 0 && (
                  <button
                    className="dayFlag"
                    onClick={() =>
                      open("clashes", fresh("clashes", { day: dt, all: true }))
                    }
                  >
                    {ids.size} 场冲突
                  </button>
                )}
                {current.map((e) =>
                  e.kind === "task" ? (
                    <button
                      className="event deadline"
                      key={e.id}
                      onClick={() => open("task", e)}
                    >
                      {hm(e.due)} 截止
                      <br />
                      {e.title}
                    </button>
                  ) : (
                    <button
                      className={
                        "event" +
                        (ids.has(e.id) ? " collides" : "") +
                        (e.attendance === "DECLINED" ? " declined" : "")
                      }
                      key={e.id}
                      onClick={() => open("event", e)}
                    >
                      {e.attendance === "DECLINED"
                        ? "已拒绝"
                        : e.allDay
                          ? "全天"
                          : day(e.start) !== day(dt)
                            ? "跨日"
                            : hm(e.start)}{" "}
                      {e.eventType && e.eventType !== "meeting" ? label(e) : ""}
                      {e.recurring ? "· 重复" : ""}
                      <br />
                      {e.title}
                    </button>
                  ),
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

import { CalendarExchange, ShareCalendar } from "./CalendarExchange";
import { Slots } from "./Slots";
export function Edit({ obj }: { obj: Item }) {
  const { run, open, d, close, save, online, toast } = useApp();
  const [m, update] = useState<Item>({
    ...obj,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const source = d.mail.find((x) => x.id === m.source);
  const field = (k: string, s: string, date = false) => (
    <label>
      {s}
      <input
        type={date ? "datetime-local" : "text"}
        value={date ? (m[k] ? stamp(m[k]) : "") : m[k] || ""}
        onChange={(e) =>
          update({
            ...m,
            [k]: date ? +new Date(e.target.value) : e.target.value,
          })
        }
      />
    </label>
  );
  function submit(remove = false, invite = false) {
    if (
      !remove &&
      m.command &&
      m.kind === "task" &&
      !m.due &&
      m.commandHint.includes("无效")
    )
      return toast("请先填写有效的截止时间");
    if (!remove && m.kind === "event" && (!m.start || !m.end)) {
      alert("请先填写起止时间");
      return;
    }
    if (!remove && m.previewSlot) {
      const lo = bounds(m.start).start;
      if (
        m.start < lo + 9 * 3600000 ||
        m.end > lo + 18 * 3600000 ||
        m.end <= m.start ||
        [0, 6].includes(new Date(m.start).getDay()) ||
        active(d).some((e) => e.start < m.end && e.end > m.start)
      )
        return toast("候选时间已占用或超出工作日 09:00–18:00");
    }
    if (remove && !confirm("确认移除这条记录？原始邮件和附件会保留。")) return;
    if (m.kind === "task") {
      save({ ...m, delete: remove }, remove ? "已移除" : "保存成功", obj).then(
        (ok) => {
          if (ok) close();
        },
      );
      return;
    }
    run(async () => {
      let saved: Item;
      try {
        saved = await put({ ...m, delete: remove });
      } catch (e) {
        if (
          !remove &&
          m.kind === "event" &&
          !m.previewSlot &&
          e instanceof Failure &&
          e.status === 409 &&
          e.message.startsWith("时间重叠：")
        ) {
          if (!confirm(e.message + "\n仍然保存这个安排？")) return;
          saved = await put({ ...m, allowConflict: true });
        } else throw e;
      }
      if (invite) open("inviteGuests", saved);
      else close();
      toast(remove ? "已移除" : "保存成功");
    });
  }
  return (
    <div className="stack">
      {m.evidence && (
        <div className="notice">
          原信时间线索：{m.evidence}
          。相对日期按来信日期推算，请核对时区，补齐起止时间后再保存。
        </div>
      )}
      {m.command && (
        <div className="notice">
          指令预览 · {m.command}
          <br />
          {m.commandHint}保存前不会创建{m.kind === "event" ? "日程" : "跟进"}。
        </div>
      )}
      {m.suggested && !m.command && (
        <div className="notice">
          请核对建议时间。未指定具体时刻或时长时，默认预留一小时，保存后才会加入日历。
        </div>
      )}
      {field("title", "标题")}
      {m.kind === "event" && (
        <label>
          日程类型
          <select
            value={m.eventType || "meeting"}
            onChange={(e) => update({ ...m, eventType: e.target.value })}
          >
            {Object.entries(eventTypes).map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      {m.kind === "event" ? (
        <>
          <label className="row">
            <input
              type="checkbox"
              checked={!!m.allDay}
              onChange={(e) => {
                const start = +new Date(day(m.start) + "T00:00");
                update({
                  ...m,
                  allDay: e.target.checked,
                  start,
                  end: shiftDay(start, 1),
                });
              }}
            />
            全天
          </label>
          {m.allDay ? (
            <div className="row wrap">
              <label>
                开始日期
                <input
                  type="date"
                  value={day(m.start)}
                  onChange={(e) => {
                    if (e.target.value) {
                      const start = +new Date(e.target.value + "T00:00");
                      update({
                        ...m,
                        start,
                        end: Math.max(m.end, shiftDay(start, 1)),
                      });
                    }
                  }}
                />
              </label>
              <label>
                最后一天
                <input
                  type="date"
                  value={day(m.end - 1)}
                  min={day(m.start)}
                  onChange={(e) => {
                    if (e.target.value)
                      update({
                        ...m,
                        end: shiftDay(+new Date(e.target.value + "T00:00"), 1),
                      });
                  }}
                />
              </label>
            </div>
          ) : (
            <>
              {field("start", "开始时间", true)}
              {field("end", "结束时间", true)}
            </>
          )}
          <Slots event={m} choose={update} />
          {!m.rev && (
            <div className="row">
              <label>
                重复
                <select
                  value={m.repeat || ""}
                  onChange={(e) =>
                    update({
                      ...m,
                      repeat: e.target.value,
                      count: m.count || 4,
                    })
                  }
                >
                  <option value="">不重复</option>
                  <option value="day">每天</option>
                  <option value="week">每周</option>
                  <option value="month">每月</option>
                </select>
              </label>
              {m.repeat && (
                <label>
                  次数（含本次）
                  <input
                    type="number"
                    value={m.count ?? 4}
                    min={2}
                    max={100}
                    onChange={(e) =>
                      update({ ...m, count: Number(e.target.value) })
                    }
                  />
                </label>
              )}
            </div>
          )}
          {m.personalSeries && (
            <small>
              重复日程 · 第 {m.index} / {m.count} 次。修改和移除仅对本次生效。
            </small>
          )}
          <small>按设备时区 {m.timezone} 保存</small>
          {field("place", "地点")}
          {field("url", "入会链接（HTTPS）")}
          {!!m.rev && (
            <>
              <Logistics event={m} mail={source} />
              <Join event={obj} />
            </>
          )}
          {!!m.rev && (
            <button className="blue" onClick={() => open("alerts", obj)}>
              多次提醒与设备
              {m.extraOffsets?.length
                ? " · 共 " + (1 + m.extraOffsets.length) + " 次"
                : ""}
            </button>
          )}
          <label>
            提醒
            <select
              value={m.offset}
              onChange={(e) => update({ ...m, offset: +e.target.value })}
            >
              {[-1, 0, 1, 5, 10, 15, 30, 60, 120, 1440].map((n) => (
                <option key={n} value={n}>
                  {n < 0
                    ? "不提醒"
                    : n === 0
                      ? "开始时"
                      : "提前 " + n + " 分钟"}
                </option>
              ))}
            </select>
          </label>
          <textarea
            placeholder="会议议题和资料"
            value={m.details || ""}
            onChange={(e) => update({ ...m, details: e.target.value })}
          />
        </>
      ) : m.kind === "task" ? (
        <>
          <Replies task={d.task.find((x) => x.id === m.id) || m} />
          {field("due", "截止时间", true)}
          {field("person", "负责人")}
          {m.lane === "promise" && <PromiseReview m={m} update={update} />}
          {m.lane === "desktop" && <Handoff m={m} update={update} />}
          <label>
            处理状态
            <select
              value={m.lane || "todo"}
              onChange={(e) => update({ ...m, lane: e.target.value })}
            >
              {Object.entries(lanes)
                .filter(([v]) => v !== "promise" || m.promiseRef)
                .filter(([v]) => v !== "partial" || m.lane === "partial")
                .map(([v, n]) => (
                  <option key={v} value={v}>
                    {n}
                  </option>
                ))}
            </select>
          </label>
        </>
      ) : null}
      {m.kind === "collection" && (
        <>
          {field("note", "资料集备注")}
          {field("expires", "有效期", true)}
        </>
      )}
      {m.kind === "event" && !!m.rev && (
        <>
          <ShareCalendar event={obj} />
          <OrganizeInvite event={obj} />
        </>
      )}
      {m.kind === "event" && !!m.rev && (
        <button className="btn" onClick={() => open("brief", obj)}>
          {hasAssistant(d, online) ? "会前简报与离线包" : "会议资料与离线包"}
        </button>
      )}
      {source && (
        <button className="blue" onClick={() => open("read", source)}>
          查看原信 · {source.subject}
        </button>
      )}
      <div className="row">
        <button className="primary" onClick={() => submit()}>
          保存
        </button>
        {m.kind === "event" && online && !m.rev && !m.repeat && (
          <button className="btn" onClick={() => submit(false, true)}>
            保存并准备邀请
          </button>
        )}
        {(!!m.rev || m.localChange) && (
          <button className="end" onClick={() => submit(true)}>
            <Trash2 />
            移除
          </button>
        )}
      </div>
    </div>
  );
}
export function Brief({ event }: { event?: Item }) {
  const { d, now, open, online } = useApp();

  return (
    <div className="stack">
      <small>
        更新于 {fmt(d.asof)} · 已载入 {d.mail.length} / {d.total} 封
      </small>
      {event ? (
        <>
          <MeetingPack event={event} />
          {d.event.some((x) => x.id === event.id) && (
            <Minutes event={d.event.find((x) => x.id === event.id)!} />
          )}
        </>
      ) : (
        <>
          <DailyChanges key={d.epoch} />
          <h3>今日日程</h3>
          <Timeline date={now} list={active(d).filter((e) => covers(e, now))} />
          <h3>{hasAssistant(d, online) ? "待你决策" : "待处理邮件"}</h3>
          {pending(d, now).map((m) => (
            <button key={m.id} onClick={() => open("read", m)}>
              {m.subject}
            </button>
          ))}
          <h3>其他待跟进</h3>
          {d.task
            .filter((t) => !t.done && (!t.due || day(t.due) !== day(now)))
            .map((t) => (
              <button key={t.id} onClick={() => open("task", t)}>
                {fmt(t.due)} · {t.title}
              </button>
            ))}
          <p>
            已完成 {d.task.filter((x) => x.done).length} 项跟进 · 未读{" "}
            {d.mail.filter((m) => m.box === "inbox" && !m.seen).length} 封 ·
            星标 {d.mail.filter((m) => m.star && m.box === "inbox").length}{" "}
            封（已载入范围）
          </p>
        </>
      )}
    </div>
  );
}
