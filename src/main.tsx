import {
  NoticeReview,
  followNotice,
  useNoticeLink,
  incoming,
  clearNotices,
} from "./NoticeLink";
import { Gate } from "./DeviceLock";
import { publishWidget, protection, lockNow, locked } from "./localStore";
import { LockKeyhole } from "lucide-react";
import { unsubscribe as stopPush } from "./WebPush";
import { timed, sample } from "./quality";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Sparkles,
  LayoutDashboard,
  Mail,
  CalendarDays,
  CircleCheck,
  Folder,
  Bell,
  Search,
  SquarePen,
  ChevronDown,
  CloudCheck,
  CloudOff,
  X,
  Plus,
  History,
} from "lucide-react";
import {
  enqueue,
  project,
  readReplica,
  reconcile,
  resolveConflict,
  subscribe,
  Choice,
  Op,
  Replica,
  DraftChange,
} from "./sync";
import { attention, Attention } from "./Attention";
import { connection } from "./Health";
import { SyncCenter } from "./SyncCenter";
import {
  api,
  Data,
  base,
  empty,
  Failure,
  put,
  Item,
  fresh,
  native,
  active,
  reminders,
  alertTimes,
  notificationText,
  deviceName,
  canNotify,
  prefix,
  localDrafts,
  hasAssistant,
  fmt,
} from "./data";
import { Context, Panel } from "./ui";
import { Composer, Inbox, Reader, Outbox } from "./Mail";
import { Settings, Login } from "./Settings";
import { Preview, Vault as Library } from "./Vault";
import { Follow as Tasks, Notices } from "./Follow";
import { pref } from "./Studio";
import { Calendar, Brief, Edit } from "./Organize";
import { remindHere } from "./Handoff";
import { updatedNotices } from "./Changes";
import { Information } from "./Information";
import { Invite } from "./Invite";
import { MailDecisions, Command } from "./Home";
import { Hub, MetricDetail } from "./Hub";
import { OrganizeInvite } from "./Host";
import { AssistantOrb } from "./AssistantOrb";
import { MeetingStrip } from "./MeetingStrip";
import { Alerts } from "./Alerts";
import { shortcuts, Palette } from "./Shortcuts";
import { Desk } from "./Desk";
import { ClashPanel } from "./Clashes";
import { Jobs } from "./Jobs";
import { Agent } from "./Actions";
import { standalone, product } from "./platform";
import "./styles.css";
import "./hub.css";
import { ReplyQueue } from "./ReplyQueue";
const tabs = [Sparkles, Mail, CalendarDays, CircleCheck, Folder];
const labels = ["工作台", "邮件", "日程", "跟进", "资料库"];
const titles: Record<string, string> = {
  assistant: product + " 助手",
  batchReplies: "集中审稿",
  inviteGuests: "邀请参会人",
  metric: "工作统计",
  actions: "快捷入口",
  clashes: "日程冲突",
  jobs: "跨页批量任务",
  alerts: "提醒计划",
  palette: "快捷操作",
  info: "信息中心",
  desk: "多邮件工作区",
  compose: "写邮件",
  read: "阅读原信",
  attachment: "附件预览",
  brief: "今日简报",
  event: "日程详情",
  task: "跟进事项",
  collection: "专题资料集",
  settings: "设置",
  out: "发件箱",
  notifications: "提醒中心",
  notice: "核对通知",
  sync: "同步中心",
};
function App() {
  const [weekly, setWeekly] = useState(false);
  const [page, show] = useState("工作台"),
    [q, query] = useState(""),
    [panel, modal] = useState<Panel | null>(null);
  const [d, data] = useState<Data>(empty),
    [online, status] = useState(false),
    [now, tick] = useState(Date.now()),
    [login, auth] = useState(!standalone && native && !base);
  const [queue, setQueue] = useState<Op[]>([]),
    [syncing, spin] = useState(false);
  const [drafts, setDrafts] = useState<Item[]>([]);
  useEffect(() => {
    let active = true;
    if (!login && d.asof)
      localDrafts()
        .then((rows) => {
          if (active)
            setDrafts(rows.sort((a, b) => (b.edited || 0) - (a.edited || 0)));
        })
        .catch(() => toast("无法读取本机草稿"));
    return () => {
      active = false;
    };
  }, [panel, login, d.asof]);
  const [msg, message] = useState(""),
    timer = useRef(0),
    start = useRef(0);
  function toast(s: string) {
    message(s);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => message(""), 4200);
  }

  function publish(replica: Replica) {
    data(project(replica));
    setQueue(replica.queue);
  }
  const [phase, report] = useState(""),
    [retryAt, defer] = useState(0),
    [priority, listChanges] = useState<Item[]>([]);
  const backoff = useRef({ failures: 0, at: 0, check: true });
  const current = useRef({ d, drafts });
  current.current = { d, drafts };
  const running = useRef(false);
  function poll() {
    if (
      !running.current &&
      Date.now() >= backoff.current.at &&
      (standalone || navigator.onLine)
    )
      void refresh();
  }
  async function refresh() {
    if (locked()) return;
    if (
      (!standalone && native && !base) ||
      (!standalone && localStorage.getItem("revoked"))
    ) {
      auth(true);
      return;
    }
    const seq = ++start.current;
    const state = backoff.current;
    spin(true);
    running.current = true;
    const progress = (label: string) => {
      if (seq === start.current) report(label);
    };
    try {
      if (state.check && current.current.d.epoch) {
        progress("优先核对草稿和近期日程");
        const rows = await attention(
          current.current.d,
          current.current.drafts,
        ).catch((e) => {
          if (e instanceof Failure && e.status !== 401) return [];
          throw e;
        });
        if (seq !== start.current) return;
        listChanges(rows);
      }
      const replica = await timed("工作台同步", () => reconcile(progress));
      if (seq !== start.current) return;
      if (replica.snapshot.epoch !== current.current.d.epoch) listChanges([]);
      state.check = false;
      state.at = Date.now() + 20000;
      state.failures = 0;
      defer(0);
      auth(false);
      status(true);
      void incoming(current.current.d, project(replica)).catch(() =>
        toast("系统通知未送达，请到提醒中心查看"),
      );
      publish(replica);
    } catch (e) {
      if (seq !== start.current) return;
      if (e instanceof DOMException && e.name === "QuotaExceededError") {
        state.at = Date.now() + 120000;
        toast("本机空间不足，无法更新离线副本");
        return;
      }
      status(false);
      state.check = true;
      state.at =
        Date.now() +
        Math.min(120000, 5000 * 2 ** Math.min(5, state.failures++));
      defer(state.at);
      if (!standalone && e instanceof Failure && e.status === 401) {
        auth(true);
        void stopPush().catch(() => {});
        void clearNotices().catch(() => {});
        localStorage.setItem("revoked", "yes");
        if (native) void reminders([]).catch(() => {});
        close();
        setQueue([]);
        setDrafts([]);
        data(empty);
        listChanges([]);
      }
    } finally {
      if (seq === start.current) {
        spin(false);
        report("");
        running.current = false;
      }
    }
  }
  useEffect(() => {
    async function reload() {
      const replica = await readReplica();
      if (
        replica.snapshot.asof &&
        (standalone || !localStorage.getItem("revoked"))
      ) {
        current.current = {
          d: project(replica),
          drafts: await localDrafts().catch(() => []),
        };
        publish(replica);
      }
    }
    const unsubscribe = subscribe(reload);
    reload()
      .catch(() => toast("无法读取本机副本"))
      .finally(refresh);
    const t = setInterval(() => tick(Date.now()), 1000);
    const r = setInterval(poll, 1000);
    window.addEventListener("online", refresh);
    const off = () => {
      start.current++;
      running.current = false;
      backoff.current.check = true;
      defer(0);
      report("");
      status(false);
      spin(false);
    };
    if (!standalone) window.addEventListener("offline", off);
    return () => {
      start.current++;
      unsubscribe();
      for (const { notice } of showing.current.values()) notice.close();
      clearInterval(t);
      clearInterval(r);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", off);
    };
  }, []);
  const due = d.deliveries.some(
    (r) =>
      r.state === "sending" ||
      (r.state === "hold" && !r.directOwner && r.due <= now + 12000),
  );
  useEffect(() => {
    if (due) {
      const poll = setInterval(() => {
        if (
          !running.current &&
          !backoff.current.failures &&
          (standalone || navigator.onLine)
        )
          void refresh();
      }, 2000);
      return () => clearInterval(poll);
    }
  }, [due]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        panel ||
        login ||
        !d.asof ||
        e.isComposing ||
        (e.target as HTMLElement)?.isContentEditable ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName)
      )
        return;
      const [write, find, , , palette] = shortcuts(),
        key = e.key.toLowerCase();
      if (key === palette) {
        e.preventDefault();
        open("palette");
      }
      if (key === write) {
        e.preventDefault();
        compose();
      }
      if (key === find) {
        e.preventDefault();
        go("邮件", " ");
        setTimeout(
          () =>
            document
              .querySelector<HTMLInputElement>("input[type=search]")
              ?.focus(),
          80,
        );
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [panel, d.account, login, d.asof]);
  useEffect(() => {
    if (login) {
      void publishWidget().catch(() => {});
      return;
    }
    if (!d.asof) return;
    const ids = new Set(
      [...drafts, ...d.draft.filter((x) => !x.locked && !x.rsvp)].map(
        (x) => x.id,
      ),
    );
    void publishWidget(
      d.asof,
      d.mail.filter((x) => x.box === "inbox" && !x.seen).length,
      d.task.filter((t) => !t.done).length,
      ids.size,
    ).catch(() => toast("桌面速览未能更新"));
  }, [d, drafts, login]);
  const events = active(d);
  const claiming = useRef(new Set<string>());
  const showing = useRef(
    new Map<string, { notice: Notification; event: Item }>(),
  );
  const [wake, reschedule] = useState(0);
  useEffect(() => {
    function changed() {
      reschedule((x) => x + 1);
    }
    function restored() {
      if (document.visibilityState === "visible") {
        changed();
        if ((standalone || navigator.onLine) && !running.current)
          void refresh();
      }
    }
    document.addEventListener("visibilitychange", restored);
    window.addEventListener("nas-reminders", changed);
    window.addEventListener("storage", changed);
    return () => {
      document.removeEventListener("visibilitychange", restored);
      window.removeEventListener("nas-reminders", changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const eventKey = JSON.stringify(events.map((e) => [e.id, e.rev, e.start]));
  useEffect(() => {
    for (const [key, { notice, event }] of showing.current) {
      if (
        (!!protection() && notice.title !== product) ||
        !events.some((e) => e.id === event.id && e.rev === event.rev) ||
        !canNotify(event, now) ||
        event.end <= now
      ) {
        notice.close();
        showing.current.delete(key);
      }
    }
  }, [wake, zone, eventKey, Math.floor(now / 60000)]);
  useEffect(() => {
    if (native && d.asof)
      reminders(events).catch(() => toast("通知未排程，请检查系统权限"));
  }, [eventKey, zone, wake, online, !!d.asof, Math.floor(now / 900000)]);
  useEffect(() => {
    if (
      native ||
      !("Notification" in window) ||
      Notification.permission !== "granted"
    )
      return;

    if (!online && (standalone || navigator.onLine) && running.current) return;
    alertTimes(events).forEach(async (e) => {
      const delta = now - (e.start - e.offset * 60000),
        k = prefix + "reminder:" + e.id + ":" + e.start + ":" + e.offset;
      if (
        canNotify(e, now) &&
        e.offset >= 0 &&
        delta >= 0 &&
        delta < 60000 &&
        !localStorage.getItem(k) &&
        !claiming.current.has(k)
      ) {
        try {
          claiming.current.add(k);
          if (online && (standalone || navigator.onLine)) {
            const claim = await api("/events/web-notice", {
              id: e.id,
              rev: e.rev,
              start: e.start,
              offset: e.offset,
              device: deviceName(),
            });
            if (!claim.show) {
              if (!claim.stale) localStorage.setItem(k, "1");
              return;
            }
          }
          if (
            locked() ||
            !canNotify(e, Date.now()) ||
            !active(current.current.d).some(
              (x) => x.id === e.id && x.rev === e.rev,
            ) ||
            Date.now() - e.at >= 60000
          )
            return;
          const text = notificationText(e);
          const notice = new Notification(text.title, {
            body: text.body,
            tag: k,
          });
          showing.current.set(k, { notice, event: e });
          notice.onclose = () => showing.current.delete(k);
          notice.onclick = () => {
            window.focus();
            followNotice({ event: e.id, rev: e.rev });
            notice.close();
          };
          localStorage.setItem(k, "1");
          sample("网页提醒延迟", delta);
        } catch {
          sample("网页提醒延迟", delta, false);
        } finally {
          claiming.current.delete(k);
        }
      }
    });
  }, [Math.floor(now / 15000), d.asof, zone, wake, online]);
  async function run(job: () => Promise<any>, msg?: string) {
    try {
      await job();
      if (msg) toast(msg);
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof Failure && [502, 503, 504, 429].includes(e.status))
        void refresh();
      toast(
        e instanceof Failure
          ? e.message
          : e instanceof TypeError
            ? "连接失败，请检查网络和 NAS"
            : String(e),
      );
      return false;
    }
  }
  async function stage(changes: DraftChange[], msg?: string) {
    try {
      const state = await enqueue(changes, d.epoch || "");
      publish(state);
      if (!online) toast("已保存在本机，联网后自动同步");
      else {
        if (msg) toast(msg);
        void refresh();
      }
      return true;
    } catch (e) {
      toast(e instanceof DOMException ? "无法保存，请检查本机空间" : String(e));
      return false;
    }
  }
  const save = (o: Item, msg?: string, before?: Item) => {
    const original =
      before ||
      d[o.kind === "mail" ? "mail" : "task"].find((x) => x.id === o.id);
    if ((o.kind === "mail" || o.kind === "task") && original && d.epoch)
      return stage([{ before: original, after: o }], msg);
    return run(() => put(o), msg);
  };
  async function resolve(op: Op, choice: Choice) {
    try {
      publish(await resolveConflict(op, choice));
      if (online) await refresh();
    } catch (e) {
      toast(String(e));
    }
  }
  const conflicts = queue.filter((o) => o.conflict).length;
  function dismiss() {
    const draft = document.querySelector<HTMLFieldSetElement>(".replyQueue");
    if (draft?.disabled) return;
    if (
      draft?.dataset.unsaved === "true" &&
      !confirm("尚有未保存的回复，放弃这些正文并关闭？")
    )
      return;
    close();
  }
  function close() {
    document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    modal(null);
  }
  function open(type: string, obj?: Item) {
    if (!obj && ["task", "collection", "event"].includes(type))
      obj = fresh(type, {
        title: "",
        members: [],
        start: Date.now() + 3600000,
        end: Date.now() + 7200000,
        offset: 15,
        done: false,
      });
    if (type === "event" && obj && !obj.rev && !obj.calUid) {
      const account =
        d.mail.find((m) => m.id === obj!.source)?.account || "local";
      obj = {
        ...obj,
        offset:
          d.account.find((a) => a.id === account)?.reminderOffset ??
          obj.offset ??
          15,
      };
    }
    modal({ type, obj });
  }
  function go(p: string, s = "") {
    show(p);
    query(s);
    close();
    window.scrollTo(0, 0);
  }
  function compose(m?: Item, text = "", forward = false, replyAll = false) {
    const self = new Set(
      d.account.flatMap((a) =>
        [a.address, a.alias, a.replyAddress]
          .filter(Boolean)
          .map((s) => s.toLowerCase()),
      ),
    );
    const seen = new Set<string>();
    function distinct(list: string[]) {
      return list
        .filter((recipient) => {
          const addr = recipient.trim().toLowerCase();
          if (!addr || self.has(addr) || seen.has(addr)) return false;
          seen.add(addr);
          return true;
        })
        .join(", ");
    }
    const outgoing = m?.box === "sent" || self.has(m?.address?.toLowerCase());
    let to = "",
      cc = "";
    if (m && !forward) {
      to = distinct(
        outgoing
          ? m.toList || [m.to]
          : m.replyTo?.length
            ? m.replyTo
            : [m.address],
      );
      if (replyAll) cc = distinct([...(m.toList || []), ...(m.ccList || [])]);
      if (!to && cc) {
        to = cc;
        cc = "";
      }
    }
    const a =
      d.account.find((x) =>
        m ? x.id === m.account : x.id !== "local" && x.canSend,
      ) || d.account.find((x) => x.id === "local")!;
    open(
      "compose",
      fresh("draft", {
        to,
        cc,
        account: a.id,
        signature: a.signature || "",
        subject: m
          ? (forward ? "转发：" : "回复：") +
            m.subject.replace(/^(回复：|Re:\s*)+/i, "")
          : "",
        body: forward ? "\n\n—— 转发邮件 ——\n" + m?.body : text,
        files: forward
          ? m?.files.map((f: object) => ({
              ...f,
              originId: m.id,
              originSubject: m.subject,
              originAccount: m.account,
            }))
          : [],
        source: m?.id,
        sourceRev: m?.rev,
        contextCursor: d.cursor,
      }),
    );
  }
  function sync() {
    run(async () => {
      for (const a of d.account)
        if (!a.disabled && !a.paused && a.id !== "local")
          await api("/accounts/" + a.id + "/sync", {});
    }, "已请求同步");
  }
  const routed = useRef(false);
  useEffect(() => {
    if (!login && !routed.current && d.asof && location.hash === "#drafts") {
      routed.current = true;
      go("邮件");
      return;
    }
    if (
      !login &&
      !routed.current &&
      d.asof &&
      (online || !navigator.onLine || !location.hash.startsWith("#event="))
    ) {
      if (location.hash === "#notifications") {
        routed.current = true;
        history.replaceState(null, "", location.pathname);
        open("notifications");
        return;
      }
      const event = location.hash.match(/^#event=([a-zA-Z0-9-]{1,80})$/)?.[1];
      if (event) {
        routed.current = true;
        const current = active(d).find((x) => x.id === event);
        if (current) open("event", current);
        else toast("这场会议已取消、拒绝或移除");
        return;
      }
      const page = (
        { "#mail": "邮件", "#tasks": "跟进", "#calendar": "日程" } as Record<
          string,
          string
        >
      )[location.hash];
      if (page) {
        routed.current = true;
        go(page);
        return;
      }
    }
    const id = location.hash.match(/^#desk=([a-zA-Z0-9-]{1,80})$/)?.[1];
    if (!id || login || routed.current || !d.asof) return;
    const cached = d.mail.find((m) => m.id === id);
    if (!cached && !online) return;
    routed.current = true;
    if (cached) open("desk", cached);
    else
      api("/mail/" + id)
        .then((m) => open("desk", m))
        .catch(() => toast("无法载入此邮件"));
  }, [d.asof, login, online]);
  const obj = panel?.obj!,
    type = panel?.type;
  useNoticeLink(!!d.asof && !login, !!panel, open);
  if (!standalone && login) return <Login />;
  if (!d.asof)
    return (
      <div className="card login stack">
        <img width={72} src="/orb.webp" />
        <h2>{product}</h2>
        <p>
          {standalone
            ? "正在打开本机邮箱…"
            : "正在连接 NAS，如长时间未响应请检查网络。"}
        </p>
        <button className="btn" onClick={refresh}>
          重新连接
        </button>
      </div>
    );
  const assisted = hasAssistant(d, online);
  const demo = d.account.find(
    (a) => a.id === "local" && Array.isArray(a.demoSteps),
  );
  const issue = connection(d, online);
  const notices = [
    ...updatedNotices(d),
    ...events.filter((e) => e.end > now && e.start - now <= 86400000),
    ...d.task.filter((t) => !t.done && remindHere(d, t, now)),
  ];
  return (
    <Context.Provider
      value={{
        d,
        online,
        now,
        refresh,
        go,
        open,
        close,
        run,
        save,
        stage,
        publish,
        queue,
        toast,
        compose,
      }}
    >
      <header className="hubHeader">
        <button
          className="brand"
          aria-label={product}
          onClick={() => go("工作台")}
        >
          <img src="/logo.svg" alt="" />
          <span>{product}</span>
        </button>
        <nav aria-label="主导航">
          {tabs.map((Icon, i) => (
            <button
              className={page === labels[i] ? "on" : ""}
              aria-current={page === labels[i] ? "page" : undefined}
              key={i}
              onClick={() => go(labels[i])}
            >
              {i === 0 && !assisted ? <LayoutDashboard /> : <Icon />}
              {labels[i]}
            </button>
          ))}
        </nav>
        <div className="hubTools">
          {page === "工作台" && (
            <>
              <div className="rangeChoice">
                {["今日", "本周"].map((x, i) => (
                  <button
                    key={x}
                    aria-pressed={weekly === !!i}
                    onClick={() => setWeekly(!!i)}
                  >
                    {x}
                  </button>
                ))}
              </div>
              <button
                className="hubNew"
                title="新建"
                onClick={() => open("palette")}
              >
                <Plus />
                <span>新建</span>
              </button>
            </>
          )}
          <button
            className={notices.length || conflicts || issue ? "notify" : ""}
            title="快捷入口与提醒"
            onClick={() => open("actions")}
          >
            <History />
          </button>
          <button
            className="hubSettings"
            title="设置"
            onClick={() => open("settings")}
          >
            <img className="profile" src="/20.jpg" alt="设置" />
          </button>
        </div>
      </header>
      <main className="hubMain">
        {demo && (
          <div className="workdayDemo">
            <b>演示邮箱</b>
            <span>
              仅本地投递 · {demo.demoStep}/{demo.demoSteps.length}
            </span>
            {demo.demoSteps[demo.demoStep] ? (
              <button
                disabled={!online || syncing}
                onClick={() =>
                  run(
                    () => api("/demo/advance?step=" + demo.demoStep, {}),
                    demo.demoSteps[demo.demoStep] + " · 新邮件已到达",
                  )
                }
              >
                模拟：{demo.demoSteps[demo.demoStep]}
              </button>
            ) : (
              <span>全部场景已送达</span>
            )}
          </div>
        )}
        <MeetingStrip home={page === "工作台"} />
        {!!priority.length && (
          <button className="notice syncStrip" onClick={() => open("sync")}>
            重连发现 {priority.length} 项变化 · 核对草稿和日程
          </button>
        )}
        {(!online || conflicts > 0) && (
          <button className="notice syncStrip" onClick={() => open("sync")}>
            {online
              ? ""
              : (standalone
                  ? "本机服务未就绪"
                  : navigator.onLine
                    ? "NAS 暂不可达"
                    : "设备离线") +
                " · " +
                fmt(d.asof) +
                " "}
            {conflicts
              ? conflicts + " 项需核对"
              : queue.length
                ? queue.length + " 项待同步"
                : "已使用本机快照"}
            <span className="end">同步中心</span>
          </button>
        )}
        {drafts.length > 0 && !panel && (
          <div className="draftBar">
            <small>继续写</small>
            {drafts.slice(0, 5).map((x) => (
              <button key={x.id} onClick={() => open("compose", x)}>
                <SquarePen />
                {x.subject || x.to || "无主题"}
              </button>
            ))}
          </div>
        )}
        {page === "工作台" ? (
          <>
            <Hub weekly={weekly} />
            <MailDecisions drafts={drafts} />
          </>
        ) : page === "邮件" ? (
          <Inbox query={q} key={q} local={drafts} />
        ) : page === "日程" ? (
          <Calendar />
        ) : page === "跟进" ? (
          <Tasks initial={q} key={q} />
        ) : (
          <Library query={q} key={q} />
        )}
      </main>

      {assisted && <AssistantOrb />}
      {panel && (
        <dialog
          className={
            type === "desk" ? "desk" : type === "compose" ? "writing" : ""
          }
          ref={(el) => {
            if (el && !el.open) {
              el.showModal();
              if (type === "palette") el.querySelector("input")?.focus();
            }
          }}
          onCancel={(e) => {
            e.preventDefault();
            dismiss();
          }}
          key={type + String(obj?.id)}
        >
          <div className="dialogHead row">
            <h3>
              {type === "agent"
                ? (
                    {
                      waiting: "等待回复",
                      archive: "订阅归档预览",
                      history: "归档记录",
                      invoices: "发票与报销",
                      reply: "选择回复对象",
                      lookup: "查找邮件",
                      meetings: "会议安排",
                    } as Record<string, string>
                  )[obj.intent]
                : type === "brief" && obj
                  ? assisted
                    ? "会前简报"
                    : "会议资料"
                  : type === "brief" && !assisted
                    ? "今日概览"
                    : titles[type!]}
            </h3>
            <button title="关闭" className="end" onClick={dismiss}>
              <X />
            </button>
          </div>
          {type === "inviteGuests" ? (
            <OrganizeInvite event={obj} expanded />
          ) : type === "batchReplies" ? (
            <ReplyQueue obj={obj} />
          ) : type === "assistant" ? (
            <div className="stack hubAssistant">
              <Command />
              <Palette />
            </div>
          ) : type === "metric" ? (
            <MetricDetail obj={obj} />
          ) : type === "actions" ? (
            <div className="stack">
              {" "}
              <div className="row wrap allActions">
                {!!protection() && (
                  <button title="立即锁定" onClick={lockNow}>
                    <LockKeyhole />
                    锁定
                  </button>
                )}
                <button
                  title="同步中心"
                  className={conflicts || issue ? "notify" : ""}
                  onClick={() => open("sync")}
                >
                  {online ? <CloudCheck color="#008d86" /> : <CloudOff />}
                  <span className="linkLabel">
                    {issue ||
                      (queue.length
                        ? queue.length + " 待同步"
                        : online
                          ? standalone
                            ? "本机"
                            : "已连接"
                          : "离线")}
                  </span>
                </button>
                <button
                  title="搜索"
                  onClick={() => {
                    go("邮件", " ");
                    setTimeout(
                      () =>
                        document
                          .querySelector<HTMLInputElement>("input[type=search]")
                          ?.focus(),
                      50,
                    );
                  }}
                >
                  <Search />
                  搜索
                </button>
                <button
                  title="提醒中心"
                  className={notices.length ? "notify" : ""}
                  onClick={() => open("notifications")}
                >
                  <Bell />
                  提醒中心
                </button>
                <button title="写邮件" onClick={() => compose()}>
                  <SquarePen />
                  写邮件
                </button>
                <button title="设置" onClick={() => open("settings")}>
                  <img className="profile" src="/20.jpg" alt="" />
                  设置
                </button>
              </div>
              <Command />
              <Palette />
            </div>
          ) : type === "clashes" ? (
            <ClashPanel obj={obj} />
          ) : type === "desk" ? (
            <Desk obj={obj} />
          ) : type === "palette" ? (
            <Palette />
          ) : type === "alerts" ? (
            <Alerts obj={obj} />
          ) : type === "jobs" ? (
            <Jobs obj={obj} />
          ) : type === "info" ? (
            <Information obj={obj} />
          ) : type === "agent" ? (
            <Agent obj={obj} />
          ) : type === "event" && obj?.calUid ? (
            <Invite obj={obj} />
          ) : type === "sync" ? (
            <div className="stack">
              <Attention
                rows={priority}
                drafts={drafts}
                clear={() => listChanges([])}
                busy={syncing}
              />
              <SyncCenter
                phase={phase}
                retryAt={retryAt}
                queue={queue}
                syncing={syncing}
                resolve={resolve}
                sync={sync}
              />
            </div>
          ) : type === "settings" ? (
            <Settings />
          ) : type === "attachment" ? (
            <Preview row={obj as any} close={close} dialog />
          ) : type === "read" ? (
            <Reader obj={obj} />
          ) : type === "compose" ? (
            <Composer obj={obj} drafts={drafts} />
          ) : type === "brief" ? (
            <Brief event={obj} />
          ) : type === "out" ? (
            <Outbox local={drafts} />
          ) : type === "notice" ? (
            <NoticeReview intent={obj} />
          ) : type === "notifications" ? (
            <Notices />
          ) : (
            <Edit obj={obj} />
          )}
          {msg && (
            <div role="status" className="toast">
              {msg}
            </div>
          )}
        </dialog>
      )}
      {msg && !panel && (
        <div role="status" className="toast">
          {msg}
        </div>
      )}
    </Context.Provider>
  );
}
createRoot(document.getElementById("root")!).render(
  <Gate>
    <App />
  </Gate>,
);
if (!standalone && !native && "serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js");
