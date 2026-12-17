import { get, keys, set, delMany } from "./localStore";
export const modes = {
  light: { name: "轻量", mb: 8, days: 3 },
  standard: { name: "标准", mb: 64, days: 30 },
};
export type Mode = keyof typeof modes;
export function mode(prefix: string): Mode {
  return localStorage.getItem(prefix + "cacheMode") === "light"
    ? "light"
    : "standard";
}
type Page = {
  at: number;
  blob: Blob;
  pages: number;
  account: string;
  box: string;
  mid: string;
  name: string;
};
const tag = (p: string) => p + "preview:";
const limit = (p: string) => modes[mode(p)].mb * 1024 ** 2;
const expired = (p: string, at: number) =>
  Date.now() - at > modes[mode(p)].days * 86400000;
export async function temporary(p: string) {
  const rows = [];
  for (const key of (await keys())
    .map(String)
    .filter((k) => k.startsWith(tag(p)) || k.startsWith(p + "translation:"))) {
    const v = await get<Page | string>(key);
    if (!v) continue;
    if (typeof v === "string")
      rows.push({
        key,
        size: new Blob([v]).size,
        at: 0,
        account: "",
        box: "",
        mid: "",
        name: "已存译文",
        translation: true,
      });
    else
      rows.push({
        key,
        size: v.blob.size,
        at: v.at,
        account: v.account,
        box: v.box,
        mid: v.mid,
        name: v.name,
        translation: false,
      });
  }
  return rows.sort((a, b) => a.at - b.at);
}
export async function trim(p: string, reserve = 0, space = 0) {
  const rows = (await temporary(p)).filter((x) => !x.translation);
  let size = rows.reduce((n, r) => n + r.size, reserve);
  const remove = [];
  for (const r of rows) {
    if (size <= limit(p) && space <= 0 && !expired(p, r.at)) break;
    size -= r.size;
    space -= r.size;
    remove.push(r.key);
  }
  if (remove.length) await delMany(remove);
}
export async function ensureSpace(p: string, need: number) {
  let stats = await navigator.storage?.estimate?.();
  if (!stats?.quota) return;
  const shortfall = need - (stats.quota - (stats.usage || 0));
  if (shortfall > 0) {
    await trim(p, 0, shortfall);
    stats = await navigator.storage?.estimate?.();
    if (stats?.quota && stats.quota - (stats.usage || 0) < need)
      throw Error("本机空间不足，请减少附件或释放旧资料包");
  }
}
export async function rememberPage(
  p: string,
  k: string,
  data: Omit<Page, "at">,
) {
  if (data.blob.size > limit(p)) return false;
  try {
    await trim(p, data.blob.size);
    await ensureSpace(p, data.blob.size);
    await set(tag(p) + k, { ...data, at: Date.now() });
    return true;
  } catch {
    return false;
  }
}
export async function localPage(p: string, k: string) {
  const page = await get<Page>(tag(p) + k);
  if (!page) return;
  if (expired(p, page.at)) {
    await delMany([tag(p) + k]);
    return;
  }
  return page;
}
