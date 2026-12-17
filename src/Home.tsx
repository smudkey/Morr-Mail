import { ReviewButton } from "./ReplyQueue";
import { Deferred, SnoozeOptions, accepts } from "./Deferred";
import { CaseLinks } from "./Case";

import { entries, at, NowLine, label } from "./Planner";
import { ClashLink } from "./Clashes";
import { dayConflicts, rangeLabel, overlaps } from "./conflicts";
import { shortcuts } from "./Shortcuts";
import { pref } from "./Studio";
import { useEffect, useState } from "react";
import { parse } from "./Actions";
import {
  ArrowUp,
  CalendarRange,
  ClipboardList,
  Reply,
  Star,
  Search,
  FileText,
  TriangleAlert,
  ArrowUpRight,
  Bell,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ListFilter,
  PenLine,
  Plus,
  Send,
  Sparkles,
  Video,
  Check,
  ArrowRight,
} from "lucide-react";
import {
  covers,
  hasAssistant,
  routeFor,
  prefix,
  shiftDay,
  active,
  day,
  hm,
  fmt,
  dateLabel,
  fresh,
  Item,
  pending,
} from "./data";
import { useApp, Avatar, Empty, Files } from "./ui";

function Decision({
  m,
  drafts,
  skip,
  change,
}: {
  m: Item;
  drafts: Item[];
  skip?: () => void;
  change: (patch: Partial<Item>) => void;
}) {
  const { d, online, open, compose, save, now } = useApp();
  const canReply = online && routeFor(d, m.account, "reply");
  const canSummarize = online && routeFor(d, m.account, "summary");
  const clipped = m.body.trim().length > 240;
  const pinned = m.star || m.priority > 0 || m.urgency;
  return (
    <article className="card decision">
      <div className="row">
        <Avatar m={m} />
        <b>{m.sender}</b>
        <small>{day(m.date) === day(now) ? hm(m.date) : fmt(m.date)}</small>
        {!m.seen && <span className="unseen">未读</span>}
        <button className="end" onClick={() => open("read", m)}>
          查看原信
          <ArrowUpRight />
        </button>
      </div>
      <h2>{m.subject}</h2>
      <p className="originalExcerpt">
        {m.body.trim().replace(/\s+/g, " ").slice(0, 240) || "（无正文）"}
        {clipped ? "…" : ""}
      </p>
      <Files m={m} />
      <CaseLinks mail={m} drafts={drafts} />
      <div className="row wrap mailFacts">
        {pinned && (
          <button
            className={m.star ? "starred" : ""}
            onClick={() => save({ ...m, star: !m.star })}
          >
            <Star fill={m.star ? "currentColor" : "none"} />
            {m.star ? "已加星" : "加星"}
          </button>
        )}
        {m.files.length > 0 && <span>{m.files.length} 个附件</span>}
        {m.deadlineText && m.body.includes(m.deadlineText) && (
          <span>原文：{m.deadlineText}</span>
        )}
        {d.account.length > 1 && (
          <span>{d.account.find((x) => x.id === m.account)?.address}</span>
        )}
        {(canReply || canSummarize) && (
          <button className="blue" onClick={() => open("read", m)}>
            <Sparkles />
            {canSummarize ? "查看摘要工具" : "查看回复工具"}
          </button>
        )}
      </div>
      <div className="row wrap">
        <button className="primary" onClick={() => compose(m)}>
          <Reply />
          写回复
        </button>
        <button
          className="btn"
          onClick={() =>
            open(
              "task",
              fresh("task", { title: m.subject, source: m.id, done: false }),
            )
          }
        >
          <ClipboardList />
          建跟进
        </button>
        <button
          className="btn"
          onClick={() => change({ snooze: now + 3600000 })}
        >
          <Clock3 />
          稍后
        </button>
        {skip && (
          <button className="end" onClick={skip} title="跳到下一封">
            跳过
          </button>
        )}
        <button onClick={() => change({ done: true })} title="完成">
          <Check />
        </button>
      </div>
      <SnoozeOptions change={change} />
    </article>
  );
}

export function Timeline({ list, date }: { list: Item[]; date: number }) {
  const { open, now, d } = useApp();
  const conflicts = dayConflicts(list, date);
  const items = entries(list, d.task, date);
  const mark =
    day(date) === day(now) ? items.filter((e) => at(e) <= now).length : -1;
  return items.length ? (
    <div className="dayAgenda">
      {!!conflicts.length && <ClashLink list={list} t={date} full />}
      <div className="times">
        {items.map((e, i) => {
          const line = i === mark ? <NowLine /> : null;
          if (e.kind === "task")
            return (
              <div key={e.id}>
                {line}
                <button
                  className={"taskDot" + (e.due < now ? " overdue" : "")}
                  onClick={() => open("task", e)}
                >
                  <span>
                    {hm(e.due)}
                    <small>截止</small>
                  </span>
                  <i />
                  <span className="timeName">
                    <b>{e.title}</b>
                    <small>
                      {e.due < now ? "已逾期" : e.person || "待跟进"}
                    </small>
                  </span>
                  <Clock3 className="end" />
                </button>
              </div>
            );
          const clash = conflicts.some((g) =>
            g.items.some((x) => x.id === e.id),
          );
          const declined = e.attendance === "DECLINED";
          const past = e.end <= now;
          return (
            <div key={e.id}>
              {line}
              <button
                className={
                  (declined
                    ? "declined"
                    : past
                      ? "past"
                      : e.start - now < 3600000
                        ? "soon"
                        : "") + (clash ? " timeClash" : "")
                }
                onClick={() => open("event", e)}
              >
                <span>
                  {e.allDay
                    ? "全天"
                    : day(e.start) === day(date)
                      ? hm(e.start)
                      : "跨日"}
                  <small>
                    {e.allDay
                      ? ""
                      : day(e.end) === day(date)
                        ? hm(e.end)
                        : "次日"}
                  </small>
                </span>
                <i />
                <span className="timeName">
                  <b>
                    {e.eventType && e.eventType !== "meeting"
                      ? label(e) + " · "
                      : ""}
                    {e.title}
                  </b>
                  <small>
                    {declined
                      ? "已拒绝"
                      : past
                        ? "已结束"
                        : e.place || dateLabel(e.start)}
                  </small>
                </span>
                {clash ? (
                  <span className="conflictTag end">冲突</span>
                ) : (
                  e.offset >= 0 && !declined && <Bell className="end" />
                )}
              </button>
            </div>
          );
        })}
        {mark === items.length && <NowLine />}
      </div>
    </div>
  ) : (
    <Empty>这一天没有日程或截止事项</Empty>
  );
}

export function Command() {
  const { go, open, compose, online, now, d } = useApp();
  const assisted = hasAssistant(d, online);
  const [q, set] = useState(""),
    [menu, toggle] = useState(false);
  function submit(text: string) {
    const s = text.trim();
    toggle(false);
    if (!s) return;
    const raw = s.replace(/^(?:麻烦|请)?(?:帮我|帮忙|给我)?\s*/, "");
    const writing = raw.match(
      /^(?:给([^\s，,]+?)\s*)?(?:写|拟|起草)(?:一封)?(?:邮件|信|回复)(.*)$/,
    );
    if (writing && (writing[1] || writing[2])) {
      const a =
        d.account.find((x) => x.canSend && !x.disabled && x.id !== "local") ||
        d.account.find((x) => x.id === "local")!;
      const addr =
        writing[1] || writing[2].match(/^给\s*([^\s，,]+)/)?.[1] || "";
      const to = /^[\w.+%~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/.test(addr)
        ? addr
        : "";
      const subject =
        writing[2].match(/主题(?:为|是|[:：])\s*([^，,。]+)/)?.[1] || "";
      const body = writing[2].match(/正文(?:为|是|[:：])\s*(.+)/)?.[1] || "";
      open(
        "compose",
        fresh("draft", {
          account: a.id,
          to,
          subject,
          body,
          files: [],
          localRequest: s,
          signature: a.signature || "",
        }),
      );
    } else if (writing || /^(写信|写邮件)$/.test(raw)) compose();
    else if (/^(今日简报|今天的简报|今日概览)$/.test(raw)) open("brief");
    else if (/^(附件|找文件)/.test(raw))
      go("资料库", raw.replace(/^(附件|找文件)\s*/, ""));
    else {
      const obj = parse(s, now);
      if (
        obj.kind === "event" ||
        obj.kind === "task" ||
        obj.intent !== "lookup" ||
        assisted ||
        /^(查找|搜索|查询|查看|找出|找|来自)/.test(raw)
      )
        open(obj.kind, obj);
      else go("邮件", s);
    }
    set("");
  }
  return (
    <form
      className={"command inlineSearch" + (assisted ? " assisted" : "")}
      onSubmit={(e) => {
        e.preventDefault();
        submit(q);
      }}
    >
      {menu && (
        <div className="card pop">
          {[
            "写邮件",
            "安排会议",
            "跟进",
            assisted ? "今日简报" : "今日概览",
            "找文件",
            "今天还有哪些会议",
            "整理本周的发票",
            "批量归档订阅邮件",
            "归档记录",
          ].map((s) => (
            <button type="button" key={s} onClick={() => submit(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      <button type="button" onClick={() => toggle(!menu)} title="快捷指令">
        <Plus />
      </button>
      <input
        value={q}
        onChange={(e) => set(e.target.value)}
        placeholder={
          assisted ? "查找邮件、安排会议或整理待办…" : "搜索邮件、联系人或附件…"
        }
      />
      <button className="desktop" type="button" onClick={() => toggle(!menu)}>
        常用操作 <ChevronDown />
      </button>
      {!assisted && (
        <button type="button" className="desktop" onClick={() => compose()}>
          <PenLine />
          写邮件
        </button>
      )}
      <button
        type="submit"
        title={assisted ? "执行指令" : "搜索或执行快捷操作"}
      >
        {assisted ? <ArrowUp /> : <Search />}
      </button>
    </form>
  );
}

export function MailDecisions({ drafts }: { drafts: Item[] }) {
  const { d, now, open, go, online, stage } = useApp();
  const assisted = hasAssistant(d, online);
  const cursorKey = prefix + "home:" + d.epoch;
  const [focus, set] = useState(() => sessionStorage.getItem(cursorKey) || ""),
    [byTime, sort] = useState(pref("byTime", false)),
    [mode, filter] = useState("所有");
  const [undo, rememberChange] = useState<{ before: Item; after: Item }>();
  const [baseline, acknowledge] = useState(
    () => new Set(d.mail.map((x) => x.id)),
  );
  const pins = new Set(
    pref("pinSender", "")
      .toLowerCase()
      .split(/[,，;；]/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const list = pending(d, now)
    .filter((x) => accepts(x, mode))
    .sort(
      (a, b) =>
        Number(pins.has((b.address || "").toLowerCase())) -
          Number(pins.has((a.address || "").toLowerCase())) ||
        (byTime
          ? b.date - a.date
          : (b.star ? 10 : 0) +
              (b.priority || 0) -
              (a.star ? 10 : 0) -
              (a.priority || 0) || b.date - a.date),
    );
  const m = list.find((x) => x.id === focus) || list[0];
  const added = list.filter((x) => !baseline.has(x.id));
  const nextId =
    list.length > 1 ? list[(list.indexOf(m) + 1) % list.length].id : "";
  useEffect(() => {
    if (m) {
      sessionStorage.setItem(cursorKey, m.id);
      set(m.id);
    }
  }, [m?.id, cursorKey]);
  async function resume(x: Item) {
    const [prior, order] = String(x.snoozeView || "所有:rank").split(":");
    if (
      await stage([
        { before: x, after: { ...x, snooze: 0, snoozeView: "active" } },
      ])
    ) {
      filter(
        ["未读", "重要", "需回复"].includes(prior) && accepts(x, prior)
          ? prior
          : "所有",
      );
      sort(order === "time");
      set(x.id);
      rememberChange(undefined);
      requestAnimationFrame(() =>
        document
          .querySelector(".decision")
          ?.scrollIntoView({ block: "center" }),
      );
    }
  }
  async function change(patch: Partial<Item>) {
    const changed = {
      ...m,
      ...patch,
      snoozeView: patch.snooze ? mode + ":" + (byTime ? "time" : "rank") : "",
      snooze: patch.snooze || 0,
    };
    if (await stage([{ before: m, after: changed }])) {
      rememberChange({
        before: changed,
        after: {
          ...m,
          done: !!m.done,
          snooze: m.snooze || 0,
          snoozeView: m.snoozeView || "",
        },
      });
      set(nextId);
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !list.length ||
        document.querySelector("dialog") ||
        /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName) ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey
      )
        return;
      const [, , next, prev] = shortcuts();
      if (
        !e.isComposing &&
        !(e.target as HTMLElement)?.isContentEditable &&
        [next, prev].includes(e.key.toLowerCase())
      )
        set(
          list[
            (list.indexOf(m) +
              (e.key.toLowerCase() === next ? 1 : -1) +
              list.length) %
              list.length
          ].id,
        );
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [list, m]);
  return (
    <>
      <div className="hubInbox">
        <section>
          <div className="head">
            <h3>待处理邮件</h3>
            <span className="badge">{list.length}</span>
            <select
              className="compact"
              aria-label="邮件筛选"
              value={mode}
              onChange={(e) => filter(e.target.value)}
            >
              {["所有", "未读", "重要", "需回复"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <button
              className="end"
              onClick={() => {
                sort(!byTime);
                set("");
              }}
            >
              <ListFilter />
              {byTime ? "按时间" : "按优先级"}
              <ChevronDown />
            </button>
          </div>
          <ReviewButton list={list} local={drafts} />
          <Deferred resume={resume} />
          {!!added.length && (
            <button
              className="blue"
              onClick={() => {
                acknowledge(new Set(d.mail.map((x) => x.id)));
                set(added[0].id);
              }}
            >
              {added.length} 封新来信 · 查看
            </button>
          )}
          {undo && (
            <div className="row wrap undoHome">
              <span>
                {undo.before.done ? "已完成" : "已稍后"} · {undo.before.subject}
              </span>
              <button
                className="end blue"
                onClick={async () => {
                  if (await stage([undo])) {
                    set(undo.after.id);
                    rememberChange(undefined);
                  }
                }}
              >
                撤销
              </button>
            </div>
          )}
          {m ? (
            <Decision
              key={d.epoch + ":" + m.id}
              drafts={drafts}
              m={m}
              change={change}
              skip={nextId ? () => set(nextId) : undefined}
            />
          ) : (
            <div className="card">
              <Empty>
                暂无符合条件的待处理邮件
                <button className="blue" onClick={() => go("邮件")}>
                  查看全部邮件
                </button>
              </Empty>
            </div>
          )}
          {pref("mini", true) && (
            <div className="mini">
              {list
                .filter((x) => x !== m)
                .slice(0, 8)
                .map((x) => (
                  <button key={x.id} className="card" onClick={() => set(x.id)}>
                    <Avatar m={x} />
                    <span>
                      <b>{x.subject}</b>
                      <small>
                        {x.sender} · {fmt(x.date)}
                      </small>
                    </span>
                    <ChevronDown className="end" />
                  </button>
                ))}
            </div>
          )}
          {list.length > 9 && (
            <button onClick={() => go("邮件")}>查看全部</button>
          )}
        </section>
      </div>
    </>
  );
}
