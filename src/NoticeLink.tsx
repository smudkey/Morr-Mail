import {product} from "./platform"
import { useEffect, useState } from "react";
import { LocalNotifications } from "@capacitor/local-notifications";
import {
  active,
  api,
  Data,
  displayRange,
  fmt,
  fresh,
  Item,
  native,
  prefix,
  quietAt,
} from "./data";
import { locked } from "./localStore";
import { useApp } from "./ui";

const setting = prefix + "incomingNotices";
type Intent = { mail?: string; event?: string; rev: number; action?: string };
let pending: Intent | undefined;
export function followNotice(intent: Intent) {
  const id = intent.mail || intent.event;
  if (!id || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) return;
  pending = intent;
  window.dispatchEvent(new Event("nas-notice"));
}
function readLink() {
  const m = location.hash.match(
    /^#notice=([a-zA-Z0-9-]{1,80}):(\d+):(open|reply|archive)$/,
  );
  if (m) {
    history.replaceState(null, "", location.pathname + location.search);
    followNotice({ mail: m[1], rev: Number(m[2]), action: m[3] });
  }
}
if (native) {
  void LocalNotifications.addListener(
    "localNotificationActionPerformed",
    ({ actionId, notification }) => {
      const x = notification.extra;
      if (x)
        followNotice({
          event: x.event,
          mail: x.mail,
          rev: x.rev || 0,
          action: actionId,
        });
    },
  );
} else {
  readLink();
  window.addEventListener("hashchange", readLink);
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (e.data?.kind === "nas-notice") followNotice(e.data);
  });
}

export function useNoticeLink(
  ready: boolean,
  panel: boolean,
  open: (type: string, obj?: Item) => void,
) {
  useEffect(() => {
    function check() {
      if (!ready || panel || locked() || !pending) return;
      const intent = pending;
      pending = undefined;
      open("notice", fresh("notice", intent));
    }
    check();
    window.addEventListener("nas-notice", check);
    return () => window.removeEventListener("nas-notice", check);
  }, [ready, panel]);
}
export async function permission(request = false) {
  if (native)
    return (
      await (request
        ? LocalNotifications.requestPermissions()
        : LocalNotifications.checkPermissions())
    ).display;
  if (!("Notification" in window)) return "unsupported";
  return request ? Notification.requestPermission() : Notification.permission;
}
export async function clearNotices() {
  if (native) {
    await LocalNotifications.removeAllDeliveredNotifications();
    return;
  }
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration?.getNotifications)
    for (const n of await registration.getNotifications())
      if (n.tag.startsWith("nas-incoming-")) n.close();
}

export async function incoming(prev: Data, next: Data) {
  if (
    !prev.asof ||
    prev.epoch !== next.epoch ||
    next.cursor <= prev.cursor ||
    locked() ||
    localStorage.getItem(setting) !== "yes"
  )
    return;
  if (
    (localStorage.getItem(prefix + "scene") || "work") !== "work" ||
    localStorage.getItem(prefix + "system:work") === "off" ||
    quietAt(Date.now())
  )
    return;
  const arrivals = next.mail.filter(
    (m) =>
      m.arrival > prev.cursor &&
      m.box === "inbox" &&
      !m.sample &&
      !m.seen &&
      !m.done &&
      m.priority !== -1 &&
      !(m.snooze > Date.now()) &&
      m.date >= Date.now() - 86400000 &&
      next.account.some((a) => a.id === m.account && !a.disabled),
  );
  if (!arrivals.length || (await permission()) !== "granted" || locked())
    return;
  const m = arrivals.sort((a, b) => b.arrival - a.arrival)[0];
  const tag = "nas-incoming-" + m.id,
    title = product,
    body =
      arrivals.length > 1
        ? "有多封新邮件，打开查看最新一封"
        : "收到新邮件，打开应用处理";
  const data = { mail: m.id, rev: m.rev };
  const actions = [
    { action: "reply", title: "回复" },
    { action: "archive", title: "核对归档" },
  ];
  if (native) {
    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: "mail-review",
          actions: actions.map((x) => ({
            id: x.action,
            title: x.title,
            requiresAuthentication: true,
            foreground: true,
          })),
        },
      ],
    });
    if (!locked())
      await LocalNotifications.schedule({
        notifications: [
          {
            id: 100000 + Math.abs(m.arrival % 1000000000),
            actionTypeId: "mail-review",
            title,
            body,
            extra: data,
          },
        ],
      });
  } else {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (locked()) return;
    if (registration?.active && registration.showNotification)
      await registration.showNotification(title, {
        body,
        tag,
        data,
        actions,
      } as NotificationOptions);
    else {
      const n = new Notification(title, { body, tag });
      n.onclick = () => {
        window.focus();
        followNotice(data);
        n.close();
      };
    }
  }
}

export function IncomingSettings() {
  const [enabled, toggle] = useState(localStorage.getItem(setting) === "yes");
  const [status, show] = useState("");
  const { toast } = useApp();
  useEffect(() => {
    void permission()
      .then(show)
      .catch(() => show("unsupported"));
  }, []);
  async function change(on: boolean) {
    if (on) {
      const value = await permission(true);
      show(value);
      if (value !== "granted") return toast("请先在系统设置中允许通知");
    }
    localStorage.setItem(setting, on ? "yes" : "no");
    toggle(on);
    if (!on) await clearNotices();
  }
  return (
    <div>
      <label className="row">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) =>
            void change(e.target.checked).catch(() => toast("无法更新系统通知"))
          }
        />
        同步收到新邮件时通知我
      </label>
      <small>
        {status === "granted" ? "系统已授权" : "未获系统授权，提醒中心仍可用"}
        。仅在工作场景、应用运行并完成同步时提示最近一天的新信。每批提示一次，隐藏邮件内容。点击后核对最新版本再处理。
      </small>
    </div>
  );
}

export function NoticeReview({ intent }: { intent: Item }) {
  const { d, online, open, save, compose, toast, queue, close, refresh } =
    useApp();
  const [item, show] = useState<Item>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const id = intent.mail || intent.event;
  const event = !!intent.event;
  const current = event
    ? active(d).find((x) => x.id === id)
    : d.mail.find((x) => x.id === id);
  useEffect(() => {
    let live = true;
    show(undefined);
    fail("");
    if (!online) return;
    api("/notices/" + (event ? "event" : "mail") + "/" + id)
      .then((x) => {
        if (live) show(x);
      })
      .catch(() => {
        if (live) fail("记录已失效或无法访问，请刷新提醒中心。");
      });
    return () => {
      live = false;
    };
  }, [id, online, current?.rev, d.epoch, d.checkpoint]);
  if (!online || error)
    return (
      <div className="stack">
        <p>{error || "离线时无法核对原始通知，可查看本机提醒。"}</p>
        <button className="btn" onClick={refresh}>
          重新连接
        </button>
        <button className="blue" onClick={() => open("notifications")}>
          查看提醒中心
        </button>
      </div>
    );
  if (!item) return <p>正在核对通知来源…</p>;
  const changed = item.rev !== intent.rev || (!event && item.box !== "inbox");
  const blocked = queue.some((x) => x.id === id);
  async function act(patch: object) {
    wait(true);
    try {
      const fresh = await api("/notices/mail/" + id);
      if (fresh.rev !== item!.rev) {
        show(fresh);
        toast("原信已更新，请再次核对");
        return;
      }
      if (await save({ ...fresh, ...patch }, "已处理", fresh)) close();
    } catch {
      fail("原信已失效，请重新核对。");
    } finally {
      wait(false);
    }
  }

  return (
    <fieldset className="stack" disabled={busy}>
      {changed && (
        <div className="notice">通知已过期，以下为最新内容，请重新核对。</div>
      )}
      {event ? (
        <>
          <b>{item.title}</b>
          <span>
            {displayRange(item)} · {item.place}
          </span>
          <button className="primary" onClick={() => open("event", item)}>
            查看日程
          </button>
        </>
      ) : (
        <>
          <b>{item.subject}</b>
          <small>
            {item.sender} · {fmt(item.date)} ·{" "}
            {item.box === "archive" ? "已归档" : item.seen ? "已读" : "未读"}
          </small>
          <p className="body">{item.body.slice(0, 800)}</p>
          {blocked ? (
            <button className="notice" onClick={() => open("sync")}>
              本机有未同步修改，先前往同步中心
            </button>
          ) : (
            <div className="row wrap">
              <button
                className={intent.action === "reply" ? "primary" : "btn"}
                onClick={() => compose(item)}
              >
                回复
              </button>
              {!item.seen && (
                <button className="btn" onClick={() => act({ seen: true })}>
                  标为已读
                </button>
              )}
              {item.box === "inbox" && (
                <>
                  <button
                    className={intent.action === "archive" ? "primary" : "btn"}
                    onClick={() => act({ box: "archive" })}
                  >
                    确认归档
                  </button>
                  <button
                    className="btn"
                    onClick={() => act({ snooze: Date.now() + 3600000 })}
                  >
                    稍后 1 小时
                  </button>
                </>
              )}
              <button
                className="btn"
                onClick={() =>
                  open(
                    "task",
                    fresh("task", {
                      source: id,
                      title: item.subject,
                      done: false,
                    }),
                  )
                }
              >
                建跟进
              </button>
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      item.subject + "\n" + item.body,
                    );
                    toast("已复制主题和正文");
                  } catch {
                    toast("复制失败，请打开原信");
                  }
                }}
              >
                复制
              </button>
              <button className="blue" onClick={() => open("read", item)}>
                查看原信
              </button>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
