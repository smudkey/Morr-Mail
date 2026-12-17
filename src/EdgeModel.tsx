import { useEffect, useState } from "react";
import { device } from "./DeviceMailbox";
import { Capacitor } from "@capacitor/core";
import { get, set, del } from "./localStore";
import { bytes, prefix, digest, Item } from "./data";
import { useApp } from "./ui";

const key = prefix + "ranker";
type Ranker = {
  version: string;
  weights: Record<string, number>;
  size: number;
};
function extract(m: Item, w: Ranker["weights"]) {
  const tokens = (s: string) =>
    s.toLowerCase().match(/[\u4e00-\u9fff]|[a-z]+/g) || [];
  const title = new Set(tokens(m.subject));
  const lines: string[] = m.body
    .slice(0, 32000)
    .split(/\n(?:>|-- |On .* wrote:)/)[0]
    .replace(/([。！？!?])/g, "$1\n")
    .replace(/\.\s+/g, ".\n")
    .split(/[\r\n]+/)
    .map((s: string) => s.trim())
    .filter(Boolean);
  return [...new Set(lines)]
    .map((s, i) => {
      const words = tokens(s);
      const features = [
        ...words,
        ...words.slice(1).map((x, j) => words[j] + x),
      ];
      const score =
        features.reduce((n, x) => n + (Object.hasOwn(w, x) ? w[x] : 0), 0) /
          Math.sqrt(words.length || 1) +
        Math.min(0.65, words.filter((x) => title.has(x)).length * 0.1) +
        (/\d/.test(s) ? 0.35 : 0);
      return { s, i, score };
    })
    .sort((a, b) => b.score - a.score)
    .filter((x, i) => i === 0 || x.score > 0)
    .slice(0, 3)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s);
}

const meter = Capacitor.getPlatform() === "android" ? device : null;
async function energy() {
  return meter
    ?.energy()
    .then((r) => r.nwh)
    .catch(() => undefined);
}
type Result = { lines: string[]; ms: number; nwh?: number; version: string };

export function EdgeModel({ mail }: { mail?: Item }) {
  const { toast } = useApp();
  const [model, install] = useState<Ranker>(),
    [previous, show] = useState<Result>(),
    [busy, lock] = useState(false);
  const cache = key + ":" + (mail?.raw || mail?.id || "last");
  useEffect(() => {
    let alive = true;
    Promise.all([get(key), get(cache)]).then(([m, x]) => {
      if (alive) {
        install(m);
        show(x);
      }
    });
    return () => {
      alive = false;
    };
  }, [cache]);
  async function perform() {
    lock(true);
    try {
      if (!model) {
        const res = await fetch("/ranker.json", { cache: "no-store" });
        const file = await res.blob();
        if (
          !res.ok ||
          (await digest(file)) !==
            "baf9a0485e77f2e732756cb0acf00ceb54ed3a11b7662ca2e045b1b222ffde16"
        )
          throw Error("无法校验模型，请联网刷新应用");
        const m = { ...JSON.parse(await file.text()), size: file.size };
        await set(key, m);
        install(m);
      } else if (!mail) {
        await del(key);
        install(undefined);
      } else {
        const start = await energy(),
          t = performance.now();
        const lines = extract(mail, model.weights);
        const ms = performance.now() - t;
        const end = await energy();
        const stats = {
          ms,
          nwh: start && end && start > end ? start - end : undefined,
          version: model.version,
        };
        const record = { ...stats, lines };
        await Promise.all([set(cache, record), set(key + ":last", stats)]);
        show(record);
      }
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  if (mail && !model && !previous) return null;
  return (
    <section className="kit stack">
      <div className="row wrap">
        <b>本机摘录</b>
        {(!mail || model) && (
          <button disabled={busy} className="btn end" onClick={perform}>
            {mail ? "提取重点句" : model ? "卸载模型" : "安装离线摘要"}
          </button>
        )}
      </div>
      {!mail && (
        <small>
          {model
            ? "句子排序模型 v" + model.version + " · " + bytes(model.size)
            : "安装后，断网可在阅读页提取原文重点句。"}{" "}
          使用合成样本，不上传邮件。卸载后保留已有摘录。
        </small>
      )}
      {previous && (
        <>
          <small>
            {mail ? "已存摘录" : "最近一次"} · v{previous.version} ·{" "}
            {previous.ms.toFixed(2)} ms ·{" "}
            {previous.nwh
              ? "设备耗电变化 " + previous.nwh + " nWh"
              : "无有效能耗读数"}
          </small>
          {mail && (
            <div className="body">
              {previous.lines.join("\n\n") || "无可摘录正文"}
            </div>
          )}
        </>
      )}
    </section>
  );
}
