import { Capacitor } from "@capacitor/core";

const actions = [
  "工作台同步",
  "优先核对",
  "模型请求",
  "本机通知排程",
  "网页提醒延迟",
] as const;
type Action = (typeof actions)[number];
type Row = {
  name: Action;
  device: string;
  network: string;
  ms: number;
  ok: boolean;
};
const key = "nas-mail-quality-v1";
const networks = [
  "离线",
  "未提供",
  "wifi",
  "ethernet",
  "cellular",
  "slow-2g",
  "2g",
  "3g",
  "4g",
  "5g",
];
const devices = ["电脑浏览器", "移动浏览器", "Android", "iOS"];
function rows(): Row[] {
  try {
    return JSON.parse(localStorage.getItem(key) || "[]")
      .filter(
        (r: Row) =>
          r &&
          actions.includes(r.name) &&
          networks.includes(r.network) &&
          devices.includes(r.device) &&
          Number.isFinite(r.ms) &&
          typeof r.ok === "boolean",
      )
      .slice(-500);
  } catch {
    return [];
  }
}
export function sample(name: Action, ms: number, ok = true) {
  try {
    const platform = Capacitor.getPlatform();
    const device =
      platform === "android"
        ? "Android"
        : platform === "ios"
          ? "iOS"
          : matchMedia("(pointer:coarse)").matches
            ? "移动浏览器"
            : "电脑浏览器";
    const n = (navigator as any).connection;
    const network = !navigator.onLine
      ? "离线"
      : [n?.type, n?.effectiveType].find((x) => networks.includes(x)) ||
        "未提供";
    const list = rows();
    list.push({ device, name, network, ms: Math.max(0, Math.round(ms)), ok });
    localStorage.setItem(key, JSON.stringify(list.slice(-500)));
  } catch {}
}
export async function timed<T>(name: Action, job: () => Promise<T>) {
  const start = performance.now();
  try {
    const result = await job();
    sample(name, performance.now() - start);
    return result;
  } catch (e) {
    sample(name, performance.now() - start, false);
    throw e;
  }
}
export function quality() {
  const by = new Map<string, Row[]>();
  for (const x of rows()) {
    const k = [x.name, x.device, x.network].join("/");
    const list = by.get(k) || [];
    list.push(x);
    by.set(k, list);
  }
  return [...by].map(([label, list]) => {
    const times = list.map((x) => x.ms).sort((a, b) => a - b);
    const p = (n: number) => times[Math.ceil(times.length * n) - 1];
    return {
      label,
      n: list.length,
      failed: list.filter((x) => !x.ok).length,
      p50: p(0.5),
      p95: p(0.95),
    };
  });
}
export function resetQuality() {
  localStorage.removeItem(key);
}
