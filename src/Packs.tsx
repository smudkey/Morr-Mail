import { ensureSpace } from "./cache";
import { Join, Logistics, Preparation } from "./Meeting";
import { ClashLink } from "./Clashes";
import { active } from "./data";
import { overlaps } from "./conflicts";
import { RangeLibrary, ranges } from "./Ranges";
import { useEffect, useState } from "react";
import { get, keys, set, del, delMany } from "./localStore";
import {
  HardDriveDownload,
  CheckCircle2,
  Paperclip,
  Trash2,
  CloudOff,
  RefreshCw,
  CalendarDays,
} from "lucide-react";
import {
  prefix,
  packKey,
  viewEvent,
  displayRange,
  pinKey,
  fileKey,
  fmt,
  bytes,
  verifiedDownload,
  digest,
  api,
  FileRef,
  Item,
} from "./data";
import { useApp, FileButton, Empty } from "./ui";

type Pack = {
  event: Item;
  mail?: Item;
  files: FileRef[];
  ready: string[];
  at: number;
};
const keyList = async (tag: string) =>
  (await keys()).filter((k) => String(k).startsWith(prefix + tag));
async function readPacks() {
  const packs = (
    await Promise.all((await keyList("pack:")).map((k) => get<Pack>(k)))
  ).filter((p): p is Pack => !!p);
  return packs.sort((a, b) => b.at - a.at);
}
async function inspect(p: Pack) {
  const ready: string[] = [];
  for (const f of p.files) {
    const b = await get<Blob>(fileKey(f.hash));
    if (b && (await digest(b)) === f.hash) ready.push(f.hash);
  }
  return { ...p, ready };
}
async function releaseUnused(files: FileRef[]) {
  const used = new Set(
    [...(await readPacks()), ...(await ranges())].flatMap((p) =>
      p.files.map((f) => f.hash),
    ),
  );
  let released = 0;
  const remove = [];
  for (const f of files) {
    if (used.has(f.hash) || (await get(pinKey(f.hash)))) continue;
    released += (await get<Blob>(fileKey(f.hash)))?.size || 0;
    remove.push(fileKey(f.hash), ...(await keyList("partial:" + f.hash + ":")));
  }
  if (remove.length) await delMany(remove);
  return released;
}
function state(p: Pack, event?: Item) {
  if (!event || event.cancelled) return "日程已移除或取消";
  if (event.rev !== p.event.rev) return "日程已更新 · 资料包为旧版";
  const gap = p.files.filter((f) => !p.ready.includes(f.hash)).length;
  return gap ? "缺少 " + gap + " 个文件" : "可离线使用";
}
export function OfflineLibrary() {
  const { d, open, toast } = useApp();
  const [packs, load] = useState<Pack[]>([]),
    [pinned, pins] = useState<FileRef[]>([]);
  const [ready, done] = useState(false);
  async function refresh() {
    const all = await readPacks();
    load(await Promise.all(all.map(inspect)));
    const stored = new Set(
      [...all, ...(await ranges())].flatMap((p) => p.files.map((f) => f.hash)),
    );
    const files: FileRef[] = [];
    for (const key of await keyList("file:")) {
      const hash = String(key).slice((prefix + "file:").length);
      const pin = await get<FileRef>(pinKey(hash));
      if (pin) files.push(pin);
      else if (!stored.has(hash)) {
        const f = d.mail.flatMap((m) => m.files).find((x) => x.hash === hash);
        const blob = await get<Blob>(key);
        if (blob)
          files.push({
            hash,
            size: blob.size,
            name: f?.name || "已固定附件 " + hash.slice(0, 8),
          });
      }
    }
    pins(files);
    done(true);
  }
  useEffect(() => {
    refresh().catch((e) => toast(String(e)));
  }, []);
  if (!ready) return <p>核对本机文件…</p>;
  const sizes = new Map(
    [
      ...pinned,
      ...packs.flatMap((p) => p.files.filter((f) => p.ready.includes(f.hash))),
    ].map((f) => [f.hash, f.size]),
  );
  return (
    <div className="stack">
      <RangeLibrary release={releaseUnused} refresh={refresh} />
      <div className="row wrap">
        <h3>会议资料包</h3>
        <span className="end">
          {packs.length} 场 · 本机文件{" "}
          {bytes([...sizes.values()].reduce((a, b) => a + b, 0))}
        </span>
      </div>
      {!packs.length && (
        <Empty>从日程详情保存会议资料，断网后可以在这里查看。</Empty>
      )}
      {packs.map((p) => {
        const current = d.event.find((e) => e.id === p.event.id);
        return (
          <div className="line wrap" key={p.event.id}>
            <CalendarDays />
            <button
              className="packTitle"
              onClick={() => open("brief", current || p.event)}
            >
              <b>{p.event.title}</b>
              <small>
                {displayRange(viewEvent(p.event))} · {state(p, current)}
              </small>
            </button>
            <button
              className="end btn"
              onClick={async () => {
                if (
                  confirm(
                    "移除此会议的本机资料包？共用附件、固定文件与 NAS 原件会保留。",
                  )
                ) {
                  await del(packKey(p.event.id));
                  await releaseUnused(p.files);
                  await refresh();
                }
              }}
            >
              <Trash2 />
              释放
            </button>
          </div>
        );
      })}
      <h3>单独固定的附件</h3>
      {!pinned.length && (
        <small>在原信中选择「保存附件供离线使用」即可固定。</small>
      )}
      {pinned.map((f) => (
        <div className="line wrap" key={f.hash}>
          <FileButton file={f} />
          <small>{bytes(f.size)}</small>
          <button
            className="end"
            onClick={async () => {
              if (confirm("取消固定此文件？其他资料包引用的文件将保留。")) {
                await del(pinKey(f.hash));
                await releaseUnused([f]);
                await refresh();
              }
            }}
          >
            取消固定
          </button>
        </div>
      ))}
    </div>
  );
}

import { Outline } from "./Outline";
export function MeetingPack({ event }: { event: Item }) {
  const { d, online, open, toast } = useApp();
  const current = d.event.find((x) => x.id === event.id);
  const live = viewEvent(current || event);
  const source = d.mail.find((m) => m.id === live.source);
  const [p, load] = useState<Pack>(),
    [older, original] = useState<Item>(),
    [checked, select] = useState<string[]>([]),
    [busy, progress] = useState(""),
    [error, fail] = useState(""),
    [loaded, init] = useState(false);
  const key = packKey(event.id);
  const linked =
    source ||
    (older?.id === live.source ? older : undefined) ||
    (p?.mail?.id === live.source ? p?.mail : undefined);
  const invalid = !current || current.cancelled;
  const stale = p && (p.event.rev !== live.rev || invalid);
  useEffect(() => {
    let stop = false;
    async function read() {
      const old = await get<Pack>(key);
      if (old) {
        const saved = await inspect(old);
        if (!stop) load(saved);
      }
      let m = source;
      if (!m && live.source && online) {
        try {
          m = await api("/mail/" + live.source);
        } catch {}
      }
      if (stop) return;
      original(m);
      select(
        old?.files.map((f) => f.hash) ||
          m?.files?.map((f: FileRef) => f.hash) ||
          [],
      );
      init(true);
    }
    read().catch((e) => fail(String(e)));
    return () => {
      stop = true;
    };
  }, [key, live.rev, online]);
  const available = new Map<string, FileRef>();
  for (const f of [
    ...(linked?.files || []).map((f: FileRef) => ({
      ...f,
      originId: linked!.id,
    })),
    ...d.mail
      .filter((m) => !d.account.find((a) => a.id === m.account)?.disabled)
      .flatMap((m) => m.files.map((f: FileRef) => ({ ...f, originId: m.id }))),
    ...(p?.files || []),
  ])
    if (!available.has(f.hash)) available.set(f.hash, f);
  const chosen = [...available.values()].filter((f) =>
    checked.includes(f.hash),
  );
  const size = chosen.reduce((n, f) => n + f.size, 0);
  const missing = live.source && !linked;
  async function prepare() {
    if (!current || current.cancelled || busy || missing) return;
    fail("");
    progress("核对本机空间");
    try {
      const exists = new Set(await keyList("file:"));
      const needed = chosen
        .filter((f) => !exists.has(fileKey(f.hash)))
        .reduce((n, f) => n + f.size, 0);
      await ensureSpace(prefix, needed * 2);
      const next: Pack = {
        event: current,
        mail: linked,
        files: chosen,
        ready: [],
        at: Date.now(),
      };
      const used = new Set(
        [...(await readPacks()), ...(await ranges())].flatMap((x) =>
          x.files.map((f) => f.hash),
        ),
      );
      for (const f of chosen) {
        if (!used.has(f.hash) && exists.has(fileKey(f.hash)))
          await set(pinKey(f.hash), f);
      }
      await set(key, next);
      load(next);
      if (p) await releaseUnused(p.files);
      for (const f of chosen) {
        await verifiedDownload(f, (n, total) =>
          progress(f.name + " · " + bytes(n) + " / " + bytes(total)),
        );
        next.ready = [...next.ready, f.hash];
        await set(key, next);
        load({ ...next });
      }
      // The persistent status beside the pack already confirms completion.
    } catch (e) {
      fail(
        e instanceof DOMException && e.name === "QuotaExceededError"
          ? "本机空间不足，已保留完成的文件。"
          : e instanceof TypeError
            ? "连接中断，重连后可继续下载。"
            : String(e),
      );
    } finally {
      progress("");
    }
  }

  return (
    <div className="stack">
      <div>
        <h2>{live.title}</h2>
        <p>
          {displayRange(live)} · {live.place || "未指定地点"}
        </p>
      </div>
      {invalid && <div className="notice">此日程已移除或取消，仅供查阅。</div>}
      <p className="body">{live.details || "暂无议题"}</p>
      {!invalid && (
        <>
          <Logistics event={live} mail={linked} />
          <Join event={live} inside />
          {live.attendees?.length > 0 && (
            <details>
              <summary>参会人 · {live.attendees.length}</summary>
              <p className="body">{live.attendees.join("、")}</p>
            </details>
          )}
          <ClashLink
            list={[live, ...active(d).filter((x) => overlaps(live, x))]}
          />
          <Outline key={live.id} event={live} mail={linked} />
          <Preparation
            event={live}
            mail={linked}
            missing={chosen.filter((f) => !p?.ready.includes(f.hash)).length}
          />
        </>
      )}
      {linked && (
        <button className="blue" onClick={() => open("read", linked)}>
          查看原信 · {linked.subject}
        </button>
      )}
      <section className="pack stack">
        <div className="row">
          <HardDriveDownload />
          <b>会议离线包</b>
          {p && (
            <span
              className={
                "end " + (state(p, current) === "可离线使用" ? "good" : "warn")
              }
            >
              {state(p, current)}
            </span>
          )}
        </div>
        {p && (
          <small>
            保存于 {fmt(p.at)} · 已核对 {p.ready.length} / {p.files.length}{" "}
            个附件
          </small>
        )}
        {stale && (
          <details>
            <summary>查看旧版 · {displayRange(viewEvent(p.event))}</summary>
            <p>
              {p.event.title} · {p.event.place}
            </p>
            <p className="body">{p.event.details}</p>
          </details>
        )}
        {p?.files.map((f) =>
          p.ready.includes(f.hash) ? (
            <FileButton file={f} key={f.hash} />
          ) : (
            <small className="warn" key={f.hash}>
              <CloudOff /> {f.name} · 尚未完整下载
            </small>
          ),
        )}
        {missing && (
          <p className="warn">关联邮件尚未载入，请重新连接后再准备。</p>
        )}
        {!invalid && (
          <>
            <small>
              保存会议时间、链接、议题和关联原信正文。可从当前邮箱资料中选入附件。
            </small>
            <details>
              <summary>
                选择附件 · {chosen.length} 个 · {bytes(size)}
              </summary>
              <div className="pickFiles">
                {[...available.values()].map((f) => (
                  <label key={f.hash} className="row">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={checked.includes(f.hash)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...checked, f.hash]
                            : checked.filter((h) => h !== f.hash),
                        )
                      }
                    />
                    {f.name}
                    <small className="end">{bytes(f.size)}</small>
                  </label>
                ))}
              </div>
            </details>

            <button
              className="primary"
              disabled={!loaded || !!busy || !online || !!missing}
              onClick={prepare}
            >
              <RefreshCw />
              {busy ||
                (!online
                  ? "离线中，联网后可更新"
                  : !p
                    ? "保存到本机"
                    : stale
                      ? "更新离线包"
                      : p.ready.length < p.files.length
                        ? "继续下载"
                        : "更新已选资料")}
            </button>
          </>
        )}
        {error && <p className="warn">{error}</p>}
      </section>
    </div>
  );
}
