import { useEffect, useState } from "react";
import { LocalNotifications } from "@capacitor/local-notifications";
import { permission } from "./NoticeLink";
import {
  active,
  alertTimes,
  canNotify,
  fmt,
  native,
  prefix,
  reminders,
} from "./data";
import { useApp } from "./ui";

export function PlanStatus() {
  const { d, now, open, toast } = useApp();
  const [allowed, show] = useState(""),
    [pending, list] = useState<Set<string>>(new Set()),
    [round, update] = useState(0);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const planned = alertTimes(active(d)).filter((e) => e.at >= now - 86400000);
  const future = planned.filter((e) => e.at > now);
  const recent = planned.filter((e) => e.at <= now).reverse();
  const shown = [...future.slice(0, 12), ...recent.slice(0, 12)];
  const first = planned
    .filter((e) => e.at > now && canNotify(e, e.at))
    .slice(0, 48);
  useEffect(() => {
    let live = true;
    async function load() {
      const p = await permission();
      if (!live) return;
      show(p);
      if (!native || p !== "granted") return;
      const notices = (await LocalNotifications.getPending()).notifications;
      if (live)
        list(new Set(notices.map((n) => n.extra?.event + ":" + n.extra?.at)));
    }
    function refresh() {
      update((i) => i + 1);
    }
    load().catch(() => {
      if (live) show("unsupported");
    });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("nas-reminders", refresh);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("nas-reminders", refresh);
    };
  }, [zone, round, d.asof, Math.floor(now / 60000)]);
  async function recheck() {
    try {
      if (native) await reminders(active(d));
      update((i) => i + 1);
      toast("已重新核对提醒计划");
    } catch {
      toast("无法核对，请检查系统通知设置");
    }
  }
  const label = (e: (typeof planned)[number]) => {
    if (e.at <= now) {
      const key = prefix + "reminder:" + e.id + ":" + e.start + ":" + e.offset;
      return !native && localStorage.getItem(key)
        ? "网页已处理"
        : "已过计划时间，送达未知";
    }
    if (allowed !== "granted") return "仅应用内 · 通知未授权";
    if (!canNotify(e, e.at)) return "仅应用内 · 受场景或免打扰限制";
    if (!native) return "网页需保持打开";
    if (!first.includes(e)) return "等待进入最近 48 条";
    return pending.has(e.id + ":" + e.at) ? "系统已排程" : "等待核对系统排程";
  };
  return (
    <details className="kit">
      <summary>本机提醒记录 · 未来 {future.length} 条</summary>
      <div className="stack">
        <small>
          {zone} · {allowed === "granted" ? "系统已授权" : "未获系统授权"} ·
          显示最近 24 小时及即将到来的各 12 条计划。记录不代表系统已送达。
        </small>
        <div className="row wrap">
          <button className="btn" onClick={recheck}>
            重新核对排程
          </button>
          <button className="blue" onClick={() => open("alerts")}>
            修改提醒计划
          </button>
        </div>
        {shown.map((e) => (
          <button
            className="line"
            key={e.id + ":" + e.offset}
            onClick={() => open("event", e)}
          >
            <span className="entry">
              <b>{e.title}</b>
              <small>
                {fmt(e.at)} · {label(e)}
              </small>
            </span>
          </button>
        ))}
      </div>
    </details>
  );
}
