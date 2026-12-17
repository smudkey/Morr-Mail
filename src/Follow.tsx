import { RepeatReminder } from "./Promises";
import { Handoff, remindHere } from "./Handoff";
import { PlanStatus } from "./PlanStatus";
import { Scenes } from "./Scenes";
import { ReviewNotices } from "./Changes";
import { Replies } from "./Delivery";
import { lines } from "./Meeting";
import { get, set, del } from "./localStore";
import { useEffect } from "react";
import { pref, remember as storePref } from "./Studio";
import { waiting } from "./Hub";
import { prefix, shiftDay } from "./data";
import { ClashLink } from "./Clashes";
import { useState } from "react";
import { useApp, Empty } from "./ui";
import {
  Item,
  active,
  fmt,
  day,
  api,
  displayRange,
  fresh,
  put,
  download,
  stamp,
  tagsOf,
} from "./data";
import {
  Plus,
  CheckCircle2,
  ArrowUpRight,
  CalendarDays,
  Bell,
  Mail,
  Search,
} from "lucide-react";
export const lanes: Record<string, string> = {
  todo: "待我处理",
  waiting: "等待回复",
  partial: "部分回复",
  review: "收到回复，待核对",
  desktop: "回电脑处理",
  watch: "关注来信",
  promise: "双方承诺",
};
export function Follow({ initial = "" }: { initial?: string }) {
  const { d, now, open, save, run } = useApp();
  const [lane, choose] = useState(initial || "open");
  const undoKey = "delay:" + d.epoch;
  type Delay = { before: number; after: number };
  const [q, search] = useState(""),
    [previous, remember] = useState(() =>
      pref<Record<string, Delay>>(undoKey, {}),
    );
  const canRestore = (t: Item) =>
    previous[t.id]?.after === t.due && !!previous[t.id];
  async function delay(t: Item) {
    const restoring = canRestore(t);
    const due = restoring ? previous[t.id].before : shiftDay(t.due || now, 1);
    if (!(await save({ ...t, due }))) return;
    const saved = pref<Record<string, Delay>>(undoKey, {});
    delete saved[t.id];
    if (!restoring) saved[t.id] = { before: t.due || 0, after: due };
    const next = Object.fromEntries(Object.entries(saved).slice(-200));
    storePref(undoKey, next);
    remember(next);
  }
  const matched = (t: Item, k: string) =>
    k === "waiting"
      ? waiting(t)
      : k === "done"
        ? !!t.done
        : !t.done &&
          (k === "open" ||
            (k === "overdue"
              ? t.due && t.due < now
              : (t.lane || "todo") === k));
  const tasks = d.task
    .filter(
      (t) =>
        matched(t, lane) &&
        [t.title, t.person, d.mail.find((m) => m.id === t.source)?.subject]
          .join(" ")
          .toLowerCase()
          .includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => (a.due || Infinity) - (b.due || Infinity));
  return (
    <section className="workspace hubFollow">
      <div className="row">
        <h2>跟进</h2>
        <button className="primary end" onClick={() => open("task")}>
          <Plus />
          新建跟进
        </button>
      </div>
      <input
        type="search"
        value={q}
        onChange={(e) => search(e.target.value)}
        placeholder="搜索待办、联系人、主题"
      />
      <div className="tabs wrap">
        {Object.entries({
          waiting: "待回复",
          open: "待办",
          done: "已完成",
        }).map(([v, s]) => (
          <button
            key={v}
            className={lane === v ? "on" : ""}
            onClick={() => choose(v)}
          >
            {s} · {d.task.filter((t) => matched(t, v)).length}
          </button>
        ))}
      </div>
      <select
        aria-label="更多跟进筛选"
        className="compact"
        value={lane}
        onChange={(e) => choose(e.target.value)}
      >
        {Object.entries({
          open: "全部待办",
          overdue: "已逾期",
          ...lanes,
          done: "已完成",
        }).map(([v, s]) => (
          <option key={v} value={v}>
            {s}
          </option>
        ))}
      </select>
      <section className="card">
        {tasks.map((t) => (
          <div key={t.id} className="line wrap">
            <button
              className={t.done ? "blue" : ""}
              title={t.done ? "恢复" : "完成"}
              onClick={() => save({ ...t, done: !t.done })}
            >
              <CheckCircle2 />
            </button>
            <button className="entry" onClick={() => open("task", t)}>
              <b>
                {t.title}
                {t.lane === "promise" && t.promisePending
                  ? " · 新回复待核对"
                  : ""}
              </b>
              <small className={t.due && t.due < now && !t.done ? "warn" : ""}>
                {t.person || "我"} · {lanes[t.lane] || "待我处理"} ·{" "}
                {fmt(t.due)}
              </small>
            </button>
            {t.source && (
              <button
                className="blue end"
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
                原信
                <ArrowUpRight />
              </button>
            )}
            {t.lane === "desktop" && <Handoff m={t} />}
            {!t.done && (
              <button className="hubMinor" onClick={() => delay(t)}>
                {canRestore(t) ? "恢复时间" : "推迟一天"}
              </button>
            )}
            <Replies task={t} />
            {!t.tracking && t.reply && (
              <button
                className="btn"
                onClick={() =>
                  run(async () => open("read", await api("/mail/" + t.reply)))
                }
              >
                查看回复
              </button>
            )}
          </div>
        ))}
        {!tasks.length && (
          <Empty>
            没有符合条件的跟进事项
            <button
              className="blue"
              onClick={() => {
                search("");
                choose("open");
              }}
            >
              查看全部
            </button>
          </Empty>
        )}
      </section>
    </section>
  );
}
export function Minutes({ event }: { event: Item }) {
  const { d, open, run, now, online, toast } = useApp();
  const saved = d.minutes?.find((x) => x.eventId === event.id);
  const key = prefix + "minutes:" + d.epoch + ":" + event.id;
  const [m, edit] = useState(
    saved ||
      fresh("minutes", { eventId: event.id, title: event.title, body: "" }),
  );
  const [loaded, ready] = useState(false),
    [saving, lock] = useState(false),
    [excluded, omit] = useState<string[]>([]);
  useEffect(() => {
    let stop = false;
    get<Item>(key)
      .then((local) => {
        if (local && !stop && local.body !== saved?.body) edit(local);
      })
      .catch(() => toast("本机纪要暂不可读"))
      .finally(() => {
        if (!stop) ready(true);
      });
    return () => {
      stop = true;
    };
  }, [key]);
  const dirty = m.body !== (saved?.body || "");
  const conflict = saved && (saved.id !== m.id || saved.rev > m.rev);
  const rows = lines(m.body);
  const selected = rows.filter((x, i) => !excluded.includes(i + ":" + x.text));
  const preview = ["已确认", "待确认", "行动项", "记录"]
    .map((type) => {
      const group = selected.filter((x) => x.type === type);
      return group.length
        ? "【" + type + "】\n" + group.map((x) => "• " + x.content).join("\n")
        : "";
    })
    .filter(Boolean)
    .join("\n\n");
  function update(body: string) {
    const next = { ...m, body };
    edit(next);
    set(key, next).catch(() => toast("本机空间不足，暂未保存"));
  }
  const [person, assign] = useState(""),
    [due, deadline] = useState("");
  const source = d.mail.find((x) => x.id === event.source);
  return (
    <details className="kit minutes" open={event.end <= now || undefined}>
      <summary>会议纪要与行动项</summary>
      <div className="stack">
        <small>
          每行一项，以「结论：」「待确认：」「行动项：」开头分类。勾选要写入邮件的内容，原纪要保留全部记录。
        </small>
        <textarea
          disabled={!loaded || saving}
          rows={5}
          value={m.body}
          placeholder="记录决议，每条行动项单独一行"
          onChange={(e) => update(e.target.value)}
        />
        {conflict && (
          <div className="notice">
            已有其他版本，请先核对。<p className="body">{saved.body}</p>
            <button
              onClick={() => {
                edit(saved);
                void del(key);
              }}
            >
              采用 NAS 版本
            </button>
            <button
              onClick={() => {
                const merged = { ...saved, body: saved.body + "\n" + m.body };
                edit(merged);
                void set(key, merged);
              }}
            >
              合并到当前文本
            </button>
          </div>
        )}
        <div className="row wrap">
          <button
            className="btn"
            disabled={
              !online ||
              !loaded ||
              saving ||
              !!conflict ||
              !m.body.trim() ||
              !dirty
            }
            onClick={async () => {
              lock(true);
              await run(async () => {
                edit(await put(m));
                await del(key);
              }, "纪要已保存");
              lock(false);
            }}
          >
            保存纪要
          </button>
          <small>
            {dirty ? "本机编辑中 · 尚未同步" : saved ? "已保存到 NAS" : ""}
          </small>
        </div>
        {rows.length > 0 && (
          <details className="kit">
            <summary>预览纪要邮件 · {selected.length} 项</summary>
            {rows.map((x, i) => (
              <label className="row prepCheck" key={i}>
                <input
                  type="checkbox"
                  checked={!excluded.includes(i + ":" + x.text)}
                  onChange={(ev) =>
                    omit(
                      ev.target.checked
                        ? excluded.filter((v) => v !== i + ":" + x.text)
                        : [...excluded, i + ":" + x.text],
                    )
                  }
                />
                {x.text}
              </label>
            ))}
            <p className="body">{preview}</p>
            <button
              className="blue"
              disabled={!preview}
              onClick={() =>
                open(
                  "compose",
                  fresh("draft", {
                    account: event.account || source?.account || "local",
                    to: event.organizer || source?.address || "",
                    subject: "会议纪要：" + event.title,
                    body: preview,
                    files: [],
                  }),
                )
              }
            >
              起草纪要邮件
            </button>
          </details>
        )}
        <div className="row wrap">
          <label>
            负责人
            <input value={person} onChange={(e) => assign(e.target.value)} />
          </label>
          <label>
            截止时间
            <input
              type="datetime-local"
              value={due}
              onChange={(e) => deadline(e.target.value)}
            />
          </label>
        </div>

        {rows.map(({ text: line, type, content }, i) => {
          const task = d.task.find(
            (x) => x.eventId === event.id && x.title === line,
          );
          return (
            <div key={i} className="line">
              <span>
                <small>{type}</small>
                {content}
              </span>
              <button
                className="btn end"
                onClick={() =>
                  open(
                    "task",
                    task ||
                      fresh("task", {
                        title: line,
                        source: event.source || "",
                        eventId: event.id,
                        person,
                        due: due ? +new Date(due) : 0,
                        done: false,
                      }),
                  )
                }
              >
                {task ? (task.done ? "已完成" : "查看跟进") : "建跟进"}
              </button>
            </div>
          );
        })}
      </div>
    </details>
  );
}
export function Notices() {
  const { d, now, open, save, compose, toast } = useApp();
  const recent = active(d)
    .filter(
      (e) =>
        e.end <= now &&
        e.end > now - 86400000 &&
        !e.allDay &&
        (!e.eventType || e.eventType === "meeting") &&
        !d.minutes?.some((m) => m.eventId === e.id && m.body?.trim()),
    )
    .sort((a, b) => b.end - a.end);
  const soon = active(d).filter(
    (e) => e.end > now && e.start - now <= 86400000,
  );
  const tasks = d.task
    .filter((t) => !t.done && remindHere(d, t, now))
    .sort((a, b) => (a.due || Infinity) - (b.due || Infinity));
  const byProject = new Map<string, Item[]>();
  for (const t of tasks) {
    const src = d.mail.find((m) => m.id === t.source);
    const project = tagsOf(src?.tags || "")[0];
    const label = project
      ? project + " · " + d.account.find((a) => a.id === src?.account)?.address
      : t.id;
    byProject.set(label, [...(byProject.get(label) || []), t]);
  }
  const taskRow = (t: Item) => (
    <div className="line wrap" key={t.id}>
      <button onClick={() => open("task", t)}>
        {t.title} · {fmt(t.due)}
        {t.lane === "promise" && t.promisePending ? " · 新回复待核对" : ""}
      </button>
      <RepeatReminder task={t} />
      <button
        className="end"
        title="完成"
        onClick={() => save({ ...t, done: true })}
      >
        <CheckCircle2 />
      </button>
    </div>
  );
  const mail = d.mail.filter(
    (m) =>
      m.box === "inbox" && !m.seen && !m.done && (!m.snooze || m.snooze <= now),
  );
  const changes = d.event.filter(
    (e) =>
      e.updated >= now - 7 * 86400000 &&
      e.end > now - 86400000 &&
      (e.cancelled ||
        (e.previousStart && e.previousStart !== e.start) ||
        (e.previousPlace !== undefined && e.previousPlace !== e.place)),
  );
  const groups = new Map<string, Item[]>();
  const low = (m: Item) => m.priority === -1 && !m.star && !m.urgency;
  const rank = (m: Item) =>
    m.star || m.urgency || m.priority > 0 ? 0 : low(m) ? 2 : 1;
  for (const m of mail.sort((a, b) => rank(a) - rank(b) || b.date - a.date)) {
    const key =
      rank(m) === 0
        ? m.id
        : (low(m) ? "low:" : "normal:") +
          m.account +
          ":" +
          m.address.toLowerCase();
    groups.set(key, [...(groups.get(key) || []), m]);
  }
  return (
    <div className="stack">
      <button className="blue" onClick={() => open("out")}>
        发件箱 · {d.deliveries.length} 条记录
      </button>
      <Scenes />
      <PlanStatus />
      <ReviewNotices />
      {changes.length > 0 && (
        <details className="kit" open>
          <summary>近期日程变更 · {changes.length}</summary>
          {changes.map((e) => (
            <button
              key={e.id}
              className="line wrap"
              onClick={() => open(e.calUid ? "event" : "brief", e)}
            >
              {e.title} ·{" "}
              {e.cancelled
                ? "已取消"
                : [
                    e.previousStart && e.previousStart !== e.start
                      ? "改期至 " + fmt(e.start)
                      : "",
                    e.previousPlace !== undefined && e.previousPlace !== e.place
                      ? "地点改为 " + (e.place || "待定")
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </button>
          ))}
        </details>
      )}
      <b>未来 24 小时</b>
      <ClashLink list={soon} />
      {soon.map((e) => (
        <button className="line" key={e.id} onClick={() => open("event", e)}>
          <CalendarDays />
          {e.title} · {displayRange(e)}
        </button>
      ))}
      {recent.length > 0 && (
        <details className="kit">
          <summary>会后待补纪要 · {recent.length}</summary>
          {recent.map((e) => (
            <button
              key={e.id}
              className="line wrap"
              onClick={() => open("brief", e)}
            >
              {fmt(e.end)} · {e.title} · 补录纪要
            </button>
          ))}
        </details>
      )}
      <b>跟进提醒 · {tasks.length}</b>
      {[...byProject].map(([key, group]) =>
        group.length > 1 ? (
          <details key={key} className="kit">
            <summary>
              {key} · {group.length} 项跟进
            </summary>
            {group.map(taskRow)}
          </details>
        ) : (
          taskRow(group[0])
        ),
      )}
      <b>未读来信 · {mail.length}</b>
      {[...groups.values()].map((list) => (
        <details open={list.length === 1 && !low(list[0])} key={list[0].id}>
          <summary>
            {low(list[0])
              ? "低优先级 · "
              : rank(list[0]) === 0
                ? "重要 · "
                : ""}
            {list[0].sender} · {list.length} 封
            {d.account.length > 1 && (
              <small>
                {d.account.find((a) => a.id === list[0].account)?.address}
              </small>
            )}
          </summary>
          {list.map((m) => (
            <div key={m.id} className="line wrap">
              <button className="entry" onClick={() => open("read", m)}>
                {m.subject}
              </button>
              <button
                className="blue"
                onClick={() => save({ ...m, seen: true })}
              >
                已读
              </button>
              <button onClick={() => save({ ...m, snooze: now + 3600000 })}>
                稍后
              </button>
              <button onClick={() => compose(m)}>回复</button>
              <button
                onClick={() =>
                  open(
                    "task",
                    fresh("task", {
                      title: m.subject,
                      source: m.id,
                      done: false,
                    }),
                  )
                }
              >
                建跟进
              </button>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      m.subject + "\n" + m.body,
                    );
                    toast("已复制主题和正文");
                  } catch {
                    toast("复制失败，请从原信中选择文字");
                  }
                }}
              >
                复制
              </button>
              <button onClick={() => save({ ...m, box: "archive" })}>
                归档
              </button>
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}
