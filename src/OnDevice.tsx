import { useEffect, useState } from "react";
import { get, set, del, locked } from "./localStore";
import { Item, prefix, fmt } from "./data";
import { useApp } from "./ui";

type Session = {
  summarize: (text: string) => Promise<string>;
  destroy: () => void;
};
type Engine = {
  availability: (options: object) => Promise<string>;
  create: (options: object) => Promise<Session>;
};
type Result = { text: string; at: number; ms: number; partial: boolean };
const enabled = prefix + "system-summarizer";
const options = {
  type: "key-points",
  format: "plain-text",
  length: "short",
  outputLanguage: "zh",
  expectedInputLanguages: ["zh", "en"],
};

export function OnDevice({ mail }: { mail?: Item }) {
  const { d, toast } = useApp();
  const engine = (globalThis as typeof globalThis & { Summarizer?: Engine })
    .Summarizer;
  const [state, status] = useState(""),
    [busy, wait] = useState(false),
    [opt, toggle] = useState(false),
    [summary, display] = useState<Result>();
  const cache =
    prefix +
    "generated:" +
    d.epoch +
    ":" +
    mail?.account +
    ":" +
    mail?.id +
    ":" +
    mail?.raw;
  const allowed =
    !mail || d.account.some((a) => a.id === mail.account && !a.disabled);
  useEffect(() => {
    let live = true;
    if (!allowed) return;
    Promise.all([get<boolean>(enabled), mail ? get<Result>(cache) : undefined])
      .then(async ([on, result]) => {
        if (!live) return;
        const availability =
          mail && !on
            ? "disabled"
            : await engine?.availability(options).catch(() => "unavailable");
        if (!live) return;
        toggle(!!on);
        display(result);
        status(availability || "unavailable");
      })
      .catch(() => {
        if (live) status("unavailable");
      });
    return () => {
      live = false;
    };
  }, [cache, allowed]);
  async function perform() {
    if (busy) return;
    let session: Session | undefined;
    wait(true);
    try {
      if (!mail && opt) {
        await del(enabled);
        toggle(false);
        return;
      }
      if (!engine) return;
      if (mail && state !== "available")
        throw Error("本地模型未就绪，请先在设备设置中准备");
      const start = performance.now();
      session = await engine.create(options);
      if (locked()) return;
      if (!mail) {
        await set(enabled, true);
        toggle(true);
        status("available");
        return;
      }
      const input = mail.subject + "\n" + mail.body;
      const text = await session.summarize(input.slice(0, 6000));
      if (locked()) return;
      if (!text.trim()) throw Error("未生成摘要");
      const value = {
        text,
        partial: input.length > 6000,
        at: Date.now(),
        ms: performance.now() - start,
      };
      await set(cache, value);
      display(value);
    } catch {
      toast("设备未能完成生成，可使用本机重点句摘录。");
    } finally {
      session?.destroy();
      wait(false);
    }
  }
  if (
    !allowed ||
    !state ||
    (mail && !opt && !summary) ||
    (!mail && !engine && !opt)
  )
    return null;
  return (
    <section className="kit stack">
      <b>浏览器本地摘要</b>
      <small>
        {mail
          ? "手动处理标题和正文前 6000 字符，不读取附件。结果仅供参考。"
          : "使用浏览器内置的中文摘要能力，首次启用可能下载模型。关闭后保留已有结果，模型文件由浏览器管理。"}
      </small>

      {state === "unavailable" && (
        <small>当前浏览器或设备不支持中文生成。</small>
      )}
      {(!mail || opt) && (
        <button
          className="btn"
          disabled={
            busy ||
            (mail ? state !== "available" : !opt && state === "unavailable")
          }
          onClick={perform}
        >
          {busy
            ? "正在准备…"
            : mail
              ? "在本机生成摘要"
              : opt
                ? "关闭本地生成"
                : "准备浏览器本地模型"}
        </button>
      )}
      {summary && (
        <>
          <small>
            {fmt(summary.at)} · 本机生成 · {Math.round(summary.ms)} ms
            {summary.partial ? " · 已截取开头" : ""}
          </small>
          <div className="body">{summary.text}</div>
          <button
            className="blue"
            onClick={async () => {
              await del(cache);
              display(undefined);
            }}
          >
            移除此摘要
          </button>
        </>
      )}
    </section>
  );
}
