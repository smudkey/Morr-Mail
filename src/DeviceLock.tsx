import { product, standalone } from "./platform";
import { ReactNode, useState, useEffect } from "react";
import { clearNotices } from "./NoticeLink";
import { LockKeyhole } from "lucide-react";
import {
  configureLock,
  publishWidget,
  initialize,
  protection,
  unlock,
  lockNow,
  lockSignal,
  forget,
  supported,
  locked,
} from "./localStore";
import { active, native, prefix, reminders } from "./data";
import { useApp } from "./ui";

export function Gate({ children }: { children: ReactNode }) {
  const [mode, show] = useState("init"),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [phrase, write] = useState("");
  useEffect(() => {
    function hide() {
      forget();
      write("");
      fail("");
      show("locked");
    }
    function remote(e: StorageEvent) {
      if (e.key !== lockSignal && e.key !== null) return;
      if (
        !e.newValue ||
        e.newValue.startsWith("change-") ||
        e.newValue.startsWith("reset-")
      ) {
        hide();
        location.reload();
      } else if (protection()) hide();
    }
    window.addEventListener("nas-locked", hide);
    window.addEventListener("storage", remote);
    initialize()
      .then((ok) => show(ok ? "open" : "locked"))
      .catch(() => show("error"));
    return () => {
      window.removeEventListener("nas-locked", hide);
      window.removeEventListener("storage", remote);
    };
  }, []);
  useEffect(() => {
    if (mode !== "open" || !protection()) return;
    let last = Date.now();
    function check() {
      if (Date.now() - last >= protection() * 60000) {
        forget();
        show("locked");
      }
    }
    function touch() {
      check();
      last = Date.now();
    }
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "l"
      ) {
        e.preventDefault();
        lockNow();
      }
    }
    const timer = setInterval(check, 1000);
    const events = ["keydown", "pointerdown", "wheel", "touchstart"];
    events.forEach((name) =>
      window.addEventListener(name, touch, { capture: true, passive: true }),
    );
    document.addEventListener("visibilitychange", check);
    window.addEventListener("keydown", shortcut);
    window.addEventListener("pageshow", check);
    return () => {
      clearInterval(timer);
      events.forEach((name) => window.removeEventListener(name, touch, true));
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("pageshow", check);
    };
  }, [mode]);
  if (mode === "open") return children;
  if (mode === "init") return null;
  if (mode === "error")
    return (
      <div className="login card stack">
        <b>无法读取本机存储</b>
        <button className="btn" onClick={() => location.reload()}>
          重新载入
        </button>
      </div>
    );
  return (
    <form
      className="card login stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        wait(true);
        fail("");
        try {
          await unlock(phrase);
          if (!locked()) show("open");
        } catch {
          fail("口令不正确或本机资料不可读，请重试。");
        } finally {
          write("");
          wait(false);
        }
      }}
    >
      <LockKeyhole />
      <h2>{product} 已锁定</h2>
      <label>
        本机解锁口令
        <input
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          value={phrase}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>
        {busy ? "正在解锁…" : "解锁"}
      </button>
      <small>本机验证，断网可用。忘记口令后无法恢复未同步的本机资料。</small>
    </form>
  );
}

export function DeviceLock() {
  const { d } = useApp();
  const [old, original] = useState(""),
    [phrase, write] = useState(""),
    [repeat, confirmPhrase] = useState("");
  const [minutes, select] = useState(protection() || 5),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const enabled = !!protection();
  async function apply(remove: boolean) {
    if (!remove && phrase.trim().length < 8)
      return fail("请填写至少 8 位的口令");
    if (!remove && phrase !== repeat) return fail("两次输入的口令不一致");
    if (
      !confirm(
        remove
          ? "关闭本机锁并解密离线资料？"
          : "加密本机离线资料后重新打开应用。请记住口令，未同步资料无法通过 NAS 找回。",
      )
    )
      return;
    wait(true);
    fail("");
    try {
      if (!remove) {
        localStorage.setItem(prefix + "showMeeting", "no");
        window.dispatchEvent(new Event("nas-reminders"));
        await clearNotices();
        await publishWidget(d.asof, 0, 0, 0, true);
        if (native) await reminders(active(d));
      }
      await configureLock(old, remove ? "" : phrase, minutes);
      location.reload();
    } catch (e) {
      fail(e instanceof Error ? e.message : "本机资料更新失败，请检查可用空间");
      wait(false);
    }
  }
  return (
    <details className="kit">
      <summary>
        本机设备锁 · {enabled ? protection() + " 分钟后锁定" : "未开启"}
      </summary>
      {!supported() ? (
        <small>需要支持安全存储的浏览器，并通过 HTTPS 或本机地址访问。</small>
      ) : (
        <fieldset className="stack" disabled={busy}>
          <small>
            加密本机邮件快照、操作队列、草稿和附件缓存
            {!standalone && "及配对信息"}。启用后通知隐藏日程详情。导出文件、NAS
            原件及系统备份不在此范围。长时间未操作将关闭当前界面，请及时保存。
          </small>
          {enabled && (
            <>
              <button className="btn" onClick={lockNow}>
                立即锁定所有窗口
              </button>
              <label>
                原口令
                <input
                  type="password"
                  autoComplete="current-password"
                  value={old}
                  onChange={(e) => original(e.target.value)}
                />
              </label>
            </>
          )}
          <label>
            新口令
            <input
              type="password"
              placeholder="至少 8 位"
              autoComplete="new-password"
              value={phrase}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          <label>
            确认新口令
            <input
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(e) => confirmPhrase(e.target.value)}
            />
          </label>
          <label>
            空闲锁定
            <select value={minutes} onChange={(e) => select(+e.target.value)}>
              {[1, 5, 15, 30].map((n) => (
                <option key={n} value={n}>
                  {n} 分钟
                </option>
              ))}
            </select>
          </label>
          {error && (
            <div role="alert" className="notice">
              {error}
            </div>
          )}
          <button
            className="primary"
            disabled={!phrase.trim() || !repeat || (enabled && !old)}
            onClick={() => apply(false)}
          >
            {busy ? "正在迁移本机资料…" : enabled ? "更新设备锁" : "开启设备锁"}
          </button>
          {enabled && (
            <button
              className="danger"
              disabled={!old}
              onClick={() => apply(true)}
            >
              关闭设备锁
            </button>
          )}
        </fieldset>
      )}
    </details>
  );
}
