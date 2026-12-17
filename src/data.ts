import { connectionToken, locked, protection } from "./localStore";
import { timed } from "./quality";
import { ensureSpace } from "./cache";
import { get, set, del, keys, delMany, setMany } from "./localStore";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
export const native = Capacitor.isNativePlatform();
import { standalone, mobileEngine, product, nativeRequest } from "./platform";
export const base = standalone ? "" : localStorage.getItem("nas") || "";
const token =
  localStorage.getItem("paired-device") || localStorage.getItem("token");
export const prefix = standalone
  ? "morr/local/"
  : base + "#" + (token ? "paired" : "local") + "/";
export class Failure extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function api(
  path: string,
  body?: any,
  method?: string,
  binary = false,
) {
  if (path === "/agent")
    return timed("模型请求", () => request(path, body, method, binary));
  if (path === "/sync/attention")
    return timed("优先核对", () => request(path, body, method, binary));
  return request(path, body, method, binary);
}
async function request(
  path: string,
  body?: any,
  method?: string,
  binary = false,
) {
  if (locked()) throw Error("本机已锁定");
  const token = standalone ? "" : connectionToken();
  const form = body instanceof FormData;
  const resp = mobileEngine
    ? await nativeRequest(
        path,
        method || (body ? "POST" : "GET"),
        form ? body : JSON.stringify(body),
        form ? "" : "application/json",
      )
    : await fetch(base + "/api/v1" + path, {
        method: method || (body ? "POST" : "GET"),
        headers: {
          ...(!form && body ? { "Content-Type": "application/json" } : {}),
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: form ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(55000),
      });
  if (locked()) throw Error("本机已锁定");
  if (!resp.ok)
    throw new Failure(
      (await resp.json().catch(() => ({}))).detail || "服务暂不可用",
      resp.status,
    );
  return binary ? resp.blob() : resp.json();
}
export interface FileRef {
  originId?: string;
  originSubject?: string;
  originAccount?: string;
  shelf?: string;
  name: string;
  hash: string;
  size: number;
}
export interface RecordItem {
  id: string;
  rev: number;
  kind: string;
  [key: string]: any;
}
export type Item = RecordItem;
export type Data = {
  account: Item[];
  task: Item[];
  collection: Item[];
  mail: Item[];
  draft: Item[];
  event: Item[];
  activity: Item[];
  currentDevice?: string | null;
  deliveries: Item[];
  model: Item[];
  rule: Item[];
  template: Item[];
  minutes: Item[];
  tracker?: Item[];
  profile?: Item[];
  recipientGroup?: Item[];
  modelVersions?: Record<string, number>;
  delta?: boolean;
  omitted?: Record<string, number>;
  checkpoint?: number;
  epoch?: string;
  cursor: number;
  asof: number;
  total: number;
};
export const empty: Data = {
  account: [],
  task: [],
  collection: [],
  mail: [],
  draft: [],
  event: [],
  activity: [],
  deliveries: [],
  model: [],
  rule: [],
  template: [],
  minutes: [],
  total: 0,
  cursor: 0,
  asof: 0,
};
export const tagsOf = (s: string) =>
  Array.from(
    new Set(
      (s || "")
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
export const id = () =>
  crypto.randomUUID?.() ||
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
export const fresh = (kind: string, data: object = {}): Item => ({
  kind,
  id: id(),
  rev: 0,
  ...data,
});
export const put = (o: Item) =>
  api("/records/" + o.kind + "/" + o.id, o, "PUT");
export const draftKey = (o: Item) => prefix + "draft:" + o.id;
const reviewKey = (o: Item) => prefix + "review:" + o.id;
export const clearDraft = (o: Item) => delMany([draftKey(o), reviewKey(o)]);
export async function keepDraft(o: Item, review = false) {
  const copy: Item = {
    ...o,
    review,
    edited: Date.now(),
    snapshotId: review ? id() : "",
  };
  if (review)
    copy.files = await Promise.all(
      o.files.map(async (f: FileRef & { pending?: File }) => ({
        ...f,
        checksum: f.pending ? await digest(f.pending) : f.hash,
      })),
    );
  await setMany([
    [draftKey(o), review ? null : copy],
    [reviewKey(o), review ? copy : null],
  ]);
}
export async function checkReview(o: Item) {
  if (!o.review || !o.snapshotId) return;
  const stored = await get(reviewKey(o));
  if (stored?.snapshotId !== o.snapshotId)
    throw Error("待复核快照已失效，请重新打开");
  for (const f of o.files)
    if ((f.pending ? await digest(f.pending) : f.hash) !== f.checksum)
      throw Error("附件内容已变更，请重选附件");
}
export async function localDrafts(): Promise<Item[]> {
  const names = (await keys()).filter(
    (k) =>
      String(k).startsWith(prefix + "draft:") ||
      String(k).startsWith(prefix + "review:"),
  );
  return (await Promise.all(names.map((k) => get(k)))).filter(Boolean);
}
const block = 512 * 1024;
export const fileKey = (hash: string) => prefix + "file:" + hash;
export const packKey = (id: string) => prefix + "pack:" + id;
export const pinKey = (hash: string) => prefix + "pin:" + hash;
export const bytes = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + " MB"
    : n >= 1024
      ? Math.ceil(n / 1024) + " KB"
      : n + " B";
export async function digest(data: Blob) {
  if (!crypto.subtle) throw Error("分块校验需要 HTTPS 或本机访问");
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await data.arrayBuffer()),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
export async function upload(f: File, importMail = false) {
  if (f.size > 25 * 1024 * 1024) throw Error("单文件上限为 25 MB");
  if (importMail || f.size <= block || !crypto.subtle) {
    const form = new FormData();
    form.append("file", f);
    return api(importMail ? "/import" : "/uploads", form);
  }
  const hash = await digest(f),
    parts: string[] = [];
  for (let i = 0; i < f.size; i += block)
    parts.push(await digest(f.slice(i, i + block)));
  const info = { hash, size: f.size, name: f.name, parts };
  const { missing } = await api("/uploads/prepare", info);
  for (const i of missing) {
    const form = new FormData();
    form.append("file", f.slice(i * block, (i + 1) * block), "part");
    await api(
      "/uploads/" + hash + "/parts/" + i + "?checksum=" + parts[i],
      form,
      "PUT",
    );
  }
  return api("/uploads/complete", info);
}

const origin = (f: FileRef) =>
  f.originId ? "?mid=" + encodeURIComponent(f.originId) : "";
export async function verifiedDownload(
  f: FileRef,
  report?: (done: number, total: number) => void,
) {
  const key = fileKey(f.hash);
  const local = await get<Blob>(key);
  if (local && (await digest(local)) === f.hash) {
    report?.(local.size, local.size);
    return local;
  }
  if (local) await del(key);
  const meta = await api("/files/" + f.hash + "/manifest" + origin(f));
  if (
    meta.hash !== f.hash ||
    meta.block !== block ||
    meta.parts.length !== Math.ceil(meta.size / block)
  )
    throw Error("附件清单不一致");
  await ensureSpace(prefix, meta.size * 2);
  const pieces: Blob[] = [],
    saved: string[] = [];
  for (let i = 0; i < meta.parts.length; i++) {
    const k = prefix + "partial:" + f.hash + ":" + i;
    let b = await get<Blob>(k);
    if (!b || (await digest(b)) !== meta.parts[i]) {
      b = (await api(
        "/files/" + f.hash + "/parts/" + i + origin(f),
        undefined,
        "GET",
        true,
      )) as Blob;
      if ((await digest(b)) !== meta.parts[i])
        throw Error("第 " + (i + 1) + " 块校验失败，请继续下载");
      await set(k, b);
    }
    pieces.push(b);
    saved.push(k);
    report?.(Math.min(meta.size, (i + 1) * block), meta.size);
  }
  const full = new Blob(pieces);
  if (full.size !== meta.size || (await digest(full)) !== f.hash)
    throw Error("附件校验失败，未启用此副本");
  await set(key, full);
  if (saved.length) await delMany(saved);
  return full;
}
export async function cachedFile(f: FileRef, pin = false): Promise<Blob> {
  if (pin) {
    const b = await verifiedDownload(f);
    await set(pinKey(f.hash), { ...f, size: b.size });
    return b;
  }
  const local = await get<Blob>(fileKey(f.hash));
  if (local) return local;
  if (!standalone && !navigator.onLine)
    throw Error("此附件未保存到本机，请联网下载");
  return api("/files/" + f.hash + origin(f), undefined, "GET", true);
}
export async function download(blob: Blob, name: string) {
  if (native) {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const { Share } = await import("@capacitor/share");
    const fileName = name
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff._-]/g, "_")
      .slice(-140);
    const path = "exports/" + id() + "-" + fileName;
    const base64 = (part: Blob) =>
      new Promise<string>((ok, fail) => {
        const r = new FileReader();
        r.onerror = () => fail(Error("无法读取附件"));
        r.onload = () => ok(String(r.result).split(",")[1]);
        r.readAsDataURL(part);
      });
    const chunk = 384 * 1024;
    const opts = { path, directory: Directory.Cache };
    const result = await Filesystem.writeFile({
      ...opts,
      recursive: true,
      data: await base64(blob.slice(0, chunk)),
    });
    for (let i = chunk; i < blob.size; i += chunk)
      await Filesystem.appendFile({
        ...opts,
        data: await base64(blob.slice(i, i + chunk)),
      });
    await Share.share({
      title: fileName,
      files: [result.uri],
      dialogTitle: "保存或分享附件",
    });
    return;
  }
  let a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export function stamp(t: number) {
  const d = new Date(t);
  return new Date(+d - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export const day = (t: number) => stamp(t).slice(0, 10);
export const hm = (t: number) => stamp(t).slice(-5);
export const fmt = (t: number) =>
  t ? stamp(t).slice(5).replace("T", " ") : "无期限";
export const dateLabel = (t: number) =>
  new Date(t).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
export const actions: Record<string, string> = {
  summary: "摘要",
  reply: "建议回复",
  task: "提取待办",
  brief: "会前简报",
  translate: "翻译",
};
export const viewEvent = (e: Item): Item =>
  e.allDay
    ? {
        ...e,
        start: +new Date(e.startDay + "T00:00"),
        end: +new Date(e.endDay + "T00:00"),
      }
    : e;
export const calendarEvents = (d: Data) =>
  d.event
    .filter((e) => !e.cancelled)
    .map(viewEvent)
    .sort((a, b) => a.start - b.start);
export const active = (d: Data) =>
  calendarEvents(d).filter((e) => e.attendance !== "DECLINED");
export function covers(e: Item, t: number) {
  return day(e.start) <= day(t) && day(e.end - 1) >= day(t);
}
export function displayRange(e: Item) {
  if (e.allDay) {
    const last = day(e.end - 1);
    return e.startDay + (last !== e.startDay ? " 至 " + last : "") + " · 全天";
  }
  return (
    fmt(e.start) +
    " – " +
    (day(e.end) !== day(e.start) ? fmt(e.end) : hm(e.end))
  );
}
export function shiftDay(t: number, step: number) {
  const dt = new Date(t);
  return dt.setDate(dt.getDate() + step);
}
// Follow-ups own their original message even after completion. Never match
// by subject: a new message with the same title still needs attention.
export function taskMailIds(tasks: Item[]) {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (task.source) ids.add(task.source);
    if (!task.done && task.lane !== "review") continue;
    if (task.reply) ids.add(task.reply);
    for (const recipient of task.tracking || [])
      for (const reply of recipient.replies || []) ids.add(reply.id);
  }
  return ids;
}
export function pending(d: Data, t: number) {
  const handled = taskMailIds(d.task);
  const inactive = new Set(
    d.account.filter((a) => a.disabled).map((a) => a.id),
  );
  return d.mail.filter(
    (m) =>
      !inactive.has(m.account) &&
      !handled.has(m.id) &&
      m.box === "inbox" &&
      (m.priority !== -1 || m.star || m.urgency) &&
      !m.done &&
      (!m.snooze || m.snooze <= t) &&
      (m.snoozeView ||
        m.snooze > 0 ||
        !m.seen ||
        m.star ||
        m.requiresReply ||
        m.urgency ||
        m.priority ||
        /确认|审批|请|回复|截止|邀请|urgent/i.test(m.subject)),
  );
}
export function deviceName() {
  let name = localStorage.getItem(prefix + "remindDevice");
  if (!name) {
    name = id();
    localStorage.setItem(prefix + "remindDevice", name);
  }
  return name;
}
export function alertTimes(events: Item[]) {
  const device = deviceName();
  return events
    .filter(
      (e) =>
        e.offset >= 0 && (!e.reminderDevice || e.reminderDevice === device),
    )
    .flatMap((e) =>
      [...new Set([e.offset, ...(e.extraOffsets || [])])].map(
        (offset) => ({ ...e, offset, at: e.start - offset * 60000 }) as Item,
      ),
    )
    .sort((a, b) => a.at - b.at);
}
export function notificationText(e: Item) {
  return !protection() && localStorage.getItem(prefix + "showMeeting") === "yes"
    ? { title: e.title, body: fmt(e.start) + " " + (e.place || "") }
    : { title: product, body: "你有一项日程提醒，请打开应用查看" };
}
export function quietAt(at: number) {
  const h = new Date(at).getHours();
  return (
    localStorage.getItem(prefix + "quiet") === "true" && (h >= 22 || h < 8)
  );
}
export function canNotify(e: Item, at: number) {
  const mode = localStorage.getItem(prefix + "scene") || "work";
  if (localStorage.getItem(prefix + "system:" + mode) === "off") return false;
  if (
    e.urgentReminder &&
    localStorage.getItem(prefix + "urgent:" + mode) === "yes"
  )
    return true;
  if (quietAt(at)) return false;
  return (
    !!e.urgentReminder ||
    mode === "work" ||
    (mode === "travel" && ["travel", "appointment"].includes(e.eventType))
  );
}
let scheduled = Promise.resolve();
export function reminders(events: Item[], enable = false) {
  if (!native) return Promise.resolve();
  scheduled = scheduled
    .catch(() => {})
    .then(() => timed("本机通知排程", () => schedule(events, enable)));
  return scheduled;
}
async function schedule(events: Item[], enable = false) {
  if (!native) return;
  const p = enable
    ? await LocalNotifications.requestPermissions()
    : await LocalNotifications.checkPermissions();
  if (p.display !== "granted" || !events.length) {
    const pending = await LocalNotifications.getPending();
    const alerts = pending.notifications.filter(
      (n) => !!n.extra?.event || (n.id >= 1 && n.id <= 48),
    );
    if (alerts.length)
      await LocalNotifications.cancel({ notifications: alerts });
    if (enable && p.display !== "granted") throw Error("没有通知权限");
    return;
  }
  const upcoming = alertTimes(events)
    .filter((e) => e.at > Date.now() && canNotify(e, e.at))
    .slice(0, 48);
  const old = (await LocalNotifications.getPending()).notifications.filter(
    (n) => !!n.extra?.event || (n.id >= 1 && n.id <= 48),
  );
  if (old.length) await LocalNotifications.cancel({ notifications: old });
  if (upcoming.length)
    await LocalNotifications.schedule({
      notifications: upcoming.map((e, i) => ({
        id: i + 1,
        ...notificationText(e),
        schedule: {
          at: new Date(e.start - e.offset * 60000),
          allowWhileIdle: true,
        },
        extra: { event: e.id, rev: e.rev, at: e.at },
      })),
    });
}

// A configured connection alone does not grant access to any mailbox.
export function routeFor(d: Data, account: string, action: string) {
  const a = d.account.find((x) => x.id === account && !x.disabled);
  const route = a?.suggestions?.[action]?.slot || a?.routes?.[action];
  if (!route || route === "off") return undefined;
  return d.model.find(
    (m) =>
      m.id === route &&
      (!m.capabilities || m.capabilities.includes(action)) &&
      !m.removed &&
      !m.health?.issue &&
      m.verifiedAt &&
      m.limit > (m.used || 0),
  );
}
export const modelLabel = (m: Item) =>
  (m.id.startsWith("localModel") ? "本地" : "云端") +
  (m.id.match(/\d+$/)?.[0] || "1") +
  " · " +
  m.model;
export function modelConsent(
  d: Data,
  account: Item,
  action: string,
  cfg: Item,
) {
  const suggestion = account.suggestions?.[action];
  const primary = d.model.find((x) => x.id === account.routes?.[action]);
  const extra = suggestion && suggestion.slot === cfg.id;
  return {
    destination:
      (extra ? "备选连接（" + suggestion.reason + "）" : "") +
      modelLabel(cfg) +
      " · " +
      cfg.url,
    fields: {
      slot: cfg.id,
      modelRev: cfg.rev,
      ...(extra
        ? {
            confirmBackup: true,
            primaryRev: primary?.rev,
            backupReason: suggestion.reason,
          }
        : {}),
    },
  };
}
export function hasAssistant(d: Data, online: boolean) {
  return (
    online &&
    d.account.some((a) =>
      Object.keys(actions).some((k) => routeFor(d, a.id, k)),
    )
  );
}
