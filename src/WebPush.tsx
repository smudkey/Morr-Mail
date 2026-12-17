import { useEffect, useState } from "react";
import { api, native } from "./data";
import { useApp } from "./ui";

export async function unsubscribe() {
  if (native || !navigator.serviceWorker) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const current = await registration?.pushManager?.getSubscription();
  if (current) await current.unsubscribe();
}

export function WebPush() {
  const { d, online, toast } = useApp();
  const [status, show] = useState<{
      available: boolean;
      active: boolean;
      state: string;
      public: string;
    }>(),
    [busy, wait] = useState(false);
  const available = !!(
    online &&
    d.currentDevice &&
    !native &&
    "PushManager" in window &&
    navigator.serviceWorker
  );
  useEffect(() => {
    if (!available) return;
    let live = true;
    api("/web-push")
      .then((x) => {
        if (live) show(x);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [available, d.asof]);
  if (!available || !status || (!status.available && !status.active))
    return null;
  async function change(on: boolean) {
    if (!status || busy) return;
    wait(true);
    try {
      if (on) {
        if ((await Notification.requestPermission()) !== "granted")
          throw Error("请先允许系统通知");
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg?.active) throw Error("网页离线服务未就绪，请刷新后重试");
        const source = status.public.replaceAll("-", "+").replaceAll("_", "/");
        const key = Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
        try {
          await api("/web-push", {
            enabled: true,
            endpoint: sub.endpoint,
            public: status.public,
          });
        } catch (e) {
          await sub.unsubscribe();
          throw e;
        }
      } else {
        await api("/web-push", { enabled: false });
        await unsubscribe();
      }
      show(await api("/web-push"));
    } catch (e) {
      toast(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <details className="kit">
      <summary>
        网页后台推送 · {status.active ? status.state : "未订阅"}
      </summary>
      <small>
        关闭网页后也可收到通用提醒。浏览器网关会获知推送时间和订阅地址，不接收邮件内容。此功能独立于应用内场景，请用系统设置安排免打扰。
      </small>
      <button
        className="btn"
        disabled={busy}
        onClick={() => change(!status.active)}
      >
        {status.active ? "取消后台订阅" : "订阅后台提醒"}
      </button>
    </details>
  );
}
