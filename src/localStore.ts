import * as db from "idb-keyval";
import { Capacitor, registerPlugin } from "@capacitor/core";
interface NativeReplica {
  read(args: { owner: string }): Promise<{ data: string }>;
  write(args: { owner: string; data: string }): Promise<void>;
  widget(data: {
    at: number;
    unread: number;
    tasks: number;
    drafts: number;
    hidden: boolean;
  }): Promise<void>;
  wipe(): Promise<void>;
}
const android = registerPlugin<NativeReplica>("OfflineStore");
export const nativeStorage =
  Capacitor.getPlatform() === "android" &&
  Capacitor.isPluginAvailable("OfflineStore");

export async function publishWidget(
  at = 0,
  unread = 0,
  tasks = 0,
  drafts = 0,
  hidden = !!protection(),
) {
  if (nativeStorage)
    await android.widget({ at, unread, tasks, drafts, hidden });
}

async function readValue(secret: CryptoKey | undefined, k: Key) {
  const value = await decode(secret, k, await db.get(k));
  if (!value?.androidReplica || !String(k).endsWith("/snapshot")) return value;
  if (!nativeStorage) throw Error("本机数据库不可用，未更改离线队列");
  const data = JSON.parse(
    (await android.read({ owner: value.androidReplica })).data,
  );
  if (!data?.snapshot || !Array.isArray(data.queue))
    throw Error("本机快照不完整");
  return data;
}

type Key = IDBValidKey;
type Pair = [Key, any];
type Header = {
  version: 1;
  salt: Uint8Array<ArrayBuffer>;
  challenge: Box;
  minutes: number;
  id: string;
};
type Box = { nonce: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
const meta = "!device-lock",
  bearer = "!connection",
  signal = "nas-lock-signal";
const utf = new TextEncoder();
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
let config: Header | undefined;
let key: CryptoKey | undefined;
let paired = "";
let blocked = true;
let lockEpoch = 0;
export const protection = () => config?.minutes || 0;
export const locked = () => blocked;
export const connectionToken = () => (blocked ? "" : paired);
export const lockSignal = signal;
export const supported = () => !!(crypto.subtle && navigator.locks);
const preferences = new Map<string, string>();
const privatePref = (s: string) =>
  /\/(visits:|sections:|pinSender$|prep:|ungroup:)/.test(s);
const prefKey = (s: string) => "!pref:" + s;
const exclusive = <T>(fn: () => Promise<T>) =>
  navigator.locks ? navigator.locks.request("nas-mail-local-write", fn) : fn();

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const input = await crypto.subtle.importKey(
    "raw",
    utf.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    input,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function box(
  secret: CryptoKey,
  label: string,
  bytes: BufferSource,
): Promise<Box> {
  const nonce = random(12);
  return {
    nonce,
    data: await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: utf.encode(label) },
      secret,
      bytes,
    ),
  };
}
function openBox(secret: CryptoKey, label: string, x: Box) {
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv: x.nonce, additionalData: utf.encode(label) },
    secret,
    x.data,
  );
}

// Keep file bodies binary, including nested File objects in drafts and preview caches.
async function seal(secret: CryptoKey, k: Key, value: any) {
  const blobs: Blob[] = [];
  const marker = crypto.randomUUID();
  const json = JSON.stringify(value, (_, v) => {
    if (!(v instanceof Blob)) return v;
    const index = blobs.push(v) - 1;
    return {
      marker,
      index,
      type: v.type,
      ...(v instanceof File ? { name: v.name, modified: v.lastModified } : {}),
    };
  });
  const head = await box(
    secret,
    String(k),
    utf.encode(JSON.stringify([marker, json])),
  );
  const parts: Box[] = [];
  for (const blob of blobs)
    parts.push(
      await box(secret, marker + ":" + parts.length, await blob.arrayBuffer()),
    );
  return { head, parts };
}
async function decode(secret: CryptoKey | undefined, k: Key, v: any) {
  if (v === undefined) return undefined;
  if (!secret) {
    if (v?.head?.nonce && v?.parts) throw Error("本机资料已锁定");
    return v;
  }
  const [marker, json] = JSON.parse(
    new TextDecoder().decode(await openBox(secret, String(k), v.head)),
  );
  const parts = await Promise.all(
    v.parts.map((x: Box, i: number) => openBox(secret, marker + ":" + i, x)),
  );
  return JSON.parse(json, (_, x) =>
    x?.marker === marker
      ? x.name === undefined
        ? new Blob([parts[x.index]], { type: x.type })
        : new File([parts[x.index]], x.name, {
            type: x.type,
            lastModified: x.modified,
          })
      : x,
  );
}

export function forget() {
  blocked = true;
  lockEpoch++;
  key = undefined;
  paired = "";
  preferences.clear();
}
export function lockNow() {
  if (!config) return;
  forget();
  window.dispatchEvent(new Event("nas-locked"));
  localStorage.setItem(signal, crypto.randomUUID());
}
export async function initialize() {
  config = await db.get<Header>(meta);
  if (config) {
    localStorage.removeItem("token");
    for (const name of Object.keys(localStorage).filter(privatePref))
      localStorage.removeItem(name);
    return false;
  }
  paired =
    (await db.get<string>(bearer)) ?? localStorage.getItem("token") ?? "";
  const names = (await db.keys<string>()).filter((k) =>
    String(k).startsWith("!pref:"),
  );
  const prefs = await db.getMany<string>(names);
  names.forEach((s, i) => preferences.set(s.slice(6), prefs[i] || ""));
  blocked = false;
  return true;
}
async function verify(password: string, header: Header) {
  const secret = await derive(password, header.salt);
  await openBox(secret, meta, header.challenge);
  return secret;
}
export async function unlock(password: string) {
  const attempt = lockEpoch;
  const header = await db.get<Header>(meta);
  if (!header) throw Error("本机设置已变化，请刷新");
  const secret = await verify(password, header);
  const auth = await decode(secret, bearer, await db.get(bearer));
  const names = (await db.keys<string>()).filter((k) =>
    String(k).startsWith("!pref:"),
  );
  const prefs = await Promise.all(
    names.map(
      async (name) =>
        [
          name.slice(6),
          await decode(secret, name, await db.get(name)),
        ] as const,
    ),
  );
  if ((await db.get<Header>(meta))?.id !== header.id || attempt !== lockEpoch)
    throw Error("本机设置已变化");
  config = header;
  key = secret;
  paired = auth || "";
  for (const [name, value] of prefs) preferences.set(name, value);
  blocked = false;
}

async function writable(id?: string) {
  const header = await db.get<Header>(meta);
  if (header?.id !== id) throw Error("设备锁设置已变化，请刷新后重试");
}
function session() {
  if (blocked) throw Error("本机已锁定");
  return { secret: key, id: config?.id };
}
export async function get<T = any>(k: Key): Promise<T | undefined> {
  const { secret } = session();
  return readValue(secret, k);
}
export async function getMany<T = any>(
  names: Key[],
): Promise<(T | undefined)[]> {
  const { secret } = session();
  return Promise.all(
    (await db.getMany(names)).map((v, i) => decode(secret, names[i], v)),
  );
}
export async function keys() {
  session();
  return (await db.keys()).filter((k) => !String(k).startsWith("!"));
}
export async function setMany(rows: Pair[]) {
  const { secret, id } = session();
  await exclusive(async () => {
    await writable(id);
    const out: Pair[] = [];
    for (const [k, v] of rows)
      out.push([k, secret ? await seal(secret, k, v) : v]);
    await db.setMany(out);
  });
}
export const set = (k: Key, v: any) => setMany([[k, v]]);
export async function update<T>(k: Key, fn: (v: T | undefined) => T) {
  const { secret, id } = session();
  await exclusive(async () => {
    await writable(id);
    if (String(k).endsWith("/snapshot")) {
      const pointer = await decode(secret, k, await db.get(k));
      if (nativeStorage || pointer?.androidReplica) {
        const owner = pointer?.androidReplica || crypto.randomUUID();
        const before = pointer?.androidReplica
          ? await readValue(secret, k)
          : pointer;
        const value = fn(before);
        await android.write({ owner, data: JSON.stringify(value) });
        if (!pointer?.androidReplica) {
          // Publish the pointer only after SQLite has committed the first complete copy.
          const ref = { androidReplica: owner };
          await db.set(k, secret ? await seal(secret, k, ref) : ref);
        }
        return;
      }
    }
    if (!secret) return db.update(k, fn);
    const value = fn(await decode(secret, k, await db.get(k)));
    await db.set(k, await seal(secret, k, value));
  });
}
export const delMany = (names: Key[]) => {
  const { id } = session();
  return exclusive(async () => {
    await writable(id);
    await db.delMany(names);
  });
};
export const del = (k: Key) => delMany([k]);
export const clear = () =>
  exclusive(async () => {
    if (nativeStorage) await android.wipe();
    await db.clear();
    localStorage.clear();
    localStorage.setItem(signal, "reset-" + Date.now());
    forget();
  });
export async function storeToken(value: string) {
  await set(bearer, value);
  localStorage.removeItem("token");
  if (value) localStorage.setItem("paired-device", "yes");
  else localStorage.removeItem("paired-device");
  paired = value;
}
export function localValue(k: string) {
  if (!privatePref(k)) return localStorage.getItem(k);
  if (blocked) return null;
  return preferences.get(k) ?? localStorage.getItem(k);
}
export function localSave(k: string, v: string) {
  if (!privatePref(k)) return localStorage.setItem(k, v);
  if (blocked) return;
  preferences.set(k, v);
  void set(prefKey(k), v).catch(() =>
    window.dispatchEvent(new Event("nas-store-error")),
  );
}

export async function configureLock(
  current: string,
  password: string,
  minutes: number,
) {
  if (!supported())
    throw Error("设备锁需要支持 Web Crypto 和 Web Locks 的安全环境");
  if (
    password &&
    (password.trim().length < 8 || ![1, 5, 15, 30].includes(minutes))
  )
    throw Error("请填写至少 8 位的口令");
  const { secret, id } = session();
  const salt = random(16);
  const next = password ? await derive(password, salt) : undefined;
  if (config)
    await verify(current, config).catch(() => {
      throw Error("原口令不正确");
    });
  const header: Header | undefined = next
    ? {
        version: 1,
        salt,
        minutes,
        challenge: await box(next, meta, random(32)),
        id: crypto.randomUUID(),
      }
    : undefined;
  await exclusive(async () => {
    await writable(id);
    const names = await db.keys();
    const out: Pair[] = [];
    for (const k of names) {
      if (k === meta || k === bearer) continue;
      const plain = await decode(secret, k, await db.get(k));
      if (!next && String(k).includes("/direct-reserved:") && plain?.mime) {
        if (plain.offlineUntil > Date.now())
          throw Error("请先在发件箱处理已领取邮件，或等领取到期后关闭设备锁");
        plain.mime = "";
        plain.state = "consumed";
      }
      if (!next && String(k).includes("/direct-inbox:")) {
        out.push([k, null]);
        continue;
      }
      out.push([k, next ? await seal(next, k, plain) : plain]);
    }
    for (const k of Object.keys(localStorage).filter(privatePref)) {
      const name = prefKey(k);
      if (!names.includes(name))
        out.push([
          name,
          next
            ? await seal(next, name, localStorage.getItem(k))
            : localStorage.getItem(k),
        ]);
    }
    if (blocked) throw Error("本机已锁定");
    out.push(
      [bearer, next ? await seal(next, bearer, paired) : paired],
      [meta, header || null],
    );
    // Values and the new header either all commit or all remain on the old key.
    await db.setMany(out);
    config = header;
    key = next;
    if (paired) localStorage.setItem("paired-device", "yes");
    localStorage.removeItem("token");
    for (const k of Object.keys(localStorage).filter(privatePref))
      localStorage.removeItem(k);
    localStorage.setItem(signal, "change-" + crypto.randomUUID());
  });
}
