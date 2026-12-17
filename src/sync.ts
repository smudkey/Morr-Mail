import { get, update, keys, getMany } from "./localStore";
import { api, prefix, Item, Data, id, empty, FileRef } from "./data";
export type Kind = "mail" | "task";
type Values = Record<string, string | number | boolean | null>;
type Conflict = { reason: string; remote: Values | null; fields?: string[] };
export type Op = {
  id: string;
  op: string;
  kind: Kind;
  epoch: string;
  action: "create" | "edit" | "delete";
  base: Values;
  patch: Values;
  caption: string;
  time: number;
  conflict?: Conflict;
};
export type DraftChange = { before: Item; after: Item };
export type Replica = { snapshot: Data; queue: Op[] };
const stateKey = prefix + "snapshot";
const fields = {
  mail: [
    "seen",
    "star",
    "box",
    "note",
    "done",
    "snooze",
    "snoozeView",
    "priority",
    "tags",
  ],
  task: [
    "title",
    "source",
    "done",
    "due",
    "lane",
    "person",
    "eventId",
    "deskNote",
    "deskFile",
    "deskDevice",
    "promiseRef",
    "repeatDays",
    "remindAfter",
  ],
};
function upgrade(state?: Replica | Data): Replica {
  if (state && "snapshot" in state) return state;
  return { snapshot: state || empty, queue: [] };
}
export const readReplica = async () => upgrade(await get(stateKey));
const channel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel(prefix + "sync")
    : null;
export function subscribe(refresh: () => void) {
  channel?.addEventListener("message", refresh);
  return () => channel?.removeEventListener("message", refresh);
}
async function commit(fn: (old: Replica) => Replica) {
  let saved: Replica;
  await update<Replica>(stateKey, (old) => (saved = fn(upgrade(old))));
  channel?.postMessage("update");
  return saved!;
}
export function project(state: Replica): Data {
  const { snapshot, queue } = state;
  if (!queue.length) return snapshot;
  const groups = {
    mail: new Map(snapshot.mail.map((x) => [x.id, x])),
    task: new Map(snapshot.task.map((x) => [x.id, x])),
  };
  for (const op of queue) {
    if (op.epoch !== snapshot.epoch) continue;
    const group = groups[op.kind];
    const current = group.get(op.id);
    if (op.action === "delete") {
      group.delete(op.id);
      continue;
    }
    if (!current && op.action !== "create") continue;
    const row: Item = current || {
      id: op.id,
      kind: op.kind,
      rev: 0,
      created: op.time,
      done: false,
    };
    const next: Item = { ...row, ...op.patch, localChange: true };
    if (op.kind === "mail" && op.patch.done !== undefined)
      next.doneAt = op.patch.done ? op.time : 0;
    group.set(op.id, next);
  }
  return {
    ...snapshot,
    mail: [...groups.mail.values()],
    task: [...groups.task.values()],
  };
}

export function enqueue(changes: DraftChange[], epoch: string) {
  const additions: Op[] = [];
  for (const { before, after } of changes) {
    const kind = after.kind as Kind;
    const create = kind === "task" && !after.rev && !before.localChange;
    const action = after.delete ? "delete" : create ? "create" : "edit";
    const patch: Values = {},
      base: Values = {};
    for (const name of fields[kind]) {
      if (
        action === "delete" ||
        (after[name] !== undefined && (create || before[name] !== after[name]))
      ) {
        base[name] = before[name] ?? null;
        if (action !== "delete" && (name !== "source" || create))
          patch[name] = after[name];
      }
    }
    if (action === "edit" && !Object.keys(patch).length) continue;
    if ("title" in patch && !String(patch.title).trim())
      throw Error("请填写跟进标题");
    if (
      (typeof patch.note === "string" && patch.note.length > 64000) ||
      (typeof patch.title === "string" && patch.title.length > 64000)
    )
      throw Error("文本过长");
    additions.push({
      id: after.id,
      op: id(),
      action,
      kind,
      epoch,
      patch,
      base,
      time: Date.now(),
      caption: after.subject || after.title || "无主题",
    });
  }
  return commit((s) => ({ ...s, queue: [...s.queue, ...additions] }));
}
function sendable(ops: Op[]) {
  const blocked = new Set(ops.filter((o) => o.conflict).map((o) => o.id));
  return ops.filter((o) => !blocked.has(o.id));
}

type Ack = { op: string; state: "applied" | "conflict" } & Conflict;
type Progress = (label: string) => void;
async function pull(base: Data, progress: Progress): Promise<Data> {
  progress(base.epoch ? "正在核对增量变化" : "正在下载工作台快照");
  const query = base.epoch
    ? "?compact=1&epoch=" +
      encodeURIComponent(base.epoch) +
      "&since=" +
      base.checkpoint
    : "";
  const response = await api("/workspace" + query);
  if (response.delta) {
    if (
      response.epoch !== base.epoch ||
      response.checkpoint < (base.checkpoint || 0)
    )
      throw Error("同步版本无效");
    for (const [kind, ids] of Object.entries<string[]>(
      response.removed || {},
    )) {
      const old = (base as any)[kind];
      if (!Array.isArray(old)) {
        progress("副本缺少记录，重新下载快照");
        return await api("/workspace");
      }
      const merged = new Map<string, Item>(old.map((m: Item) => [m.id, m]));
      for (const mid of ids) merged.delete(mid);
      for (const row of response[kind]) merged.set(row.id, row);
      response[kind] = [...merged.values()].sort(
        (a, b) => b.updated - a.updated,
      );
    }
    delete response.removed;
    const rows = new Map(base.mail.map((m) => [m.id, m]));
    for (const m of response.mail) rows.set(m.id, m);
    if (
      response.mailOrder.some(
        (key: string) => !rows.has(key) && !base.omitted?.[key],
      )
    ) {
      progress("副本缺少邮件，重新下载快照");
      return await api("/workspace");
    }
    response.mail = response.mailOrder
      .map((key: string) => rows.get(key))
      .filter(Boolean);
    response.omitted = Object.fromEntries(
      response.mailOrder
        .filter((key: string) => !rows.has(key))
        .map((key: string) => [key, base.omitted?.[key]]),
    );
    delete response.mailOrder;
  }
  return response as Data;
}
async function pump(progress: Progress) {
  let state = await readReplica();
  const receipts = new Map<string, Ack>();
  let queue = sendable(state.queue);
  const count = queue.length;
  while (queue.length) {
    progress("正在提交本机修改 · 已核对 " + receipts.size + " / " + count);
    const batch = queue.splice(0, 100);
    const { results } = await api("/operations", { items: batch });
    const blocked = new Set<string>();
    for (const r of results as Ack[]) {
      receipts.set(r.op, r);
      if (r.state === "conflict")
        blocked.add(batch.find((op) => op.op === r.op)!.id);
    }
    queue = queue.filter((o) => !blocked.has(o.id));
  }
  const next = await pull(state.snapshot, progress);
  progress(
    "正在保存" +
      ((next as Data & { delta?: boolean }).delta ? "增量变化" : "新快照"),
  );
  return commit((current) => {
    if (
      current.snapshot.epoch === next.epoch &&
      (current.snapshot.checkpoint ?? 0) > (next.checkpoint ?? 0)
    )
      return current;
    const pending: Op[] = [];
    for (const op of current.queue) {
      const result = receipts.get(op.op);
      if (result?.state === "applied" && op.epoch === next.epoch) continue;
      if (result?.state === "conflict")
        op.conflict = {
          reason: result.reason,
          remote: result.remote,
          fields: result.fields,
        };
      pending.push(op);
    }
    if (current.snapshot.epoch === next.epoch && current.snapshot.omitted) {
      const omitted: Record<string, number> = { ...next.omitted };
      next.mail = next.mail.filter((m) => {
        if (current.snapshot.omitted?.[m.id] !== m.rev) return true;
        omitted[m.id] = m.rev;
        return false;
      });
      next.omitted = omitted;
    }
    return { snapshot: next, queue: pending };
  });
}
let active: Promise<Replica> | undefined;
export function reconcile(progress: Progress): Promise<Replica> {
  // Serialize the ACK + snapshot cycle, including calls from other open windows.
  if (active)
    return active.then((s) =>
      sendable(s.queue).length ? reconcile(progress) : s,
    );
  const request = (async () =>
    navigator.locks
      ? await navigator.locks.request(prefix + "replicate", () =>
          pump(progress),
        )
      : await pump(progress))();
  active = request.finally(() => {
    active = undefined;
  });
  return active;
}
export type Choice = "remote" | "local" | "copy" | "combine";
export function resolveConflict(op: Op, choice: Choice) {
  return commit((s) => {
    const recorded = s.queue.find((x) => x.op === op.op);
    if (!recorded?.conflict) return s;
    const { remote } = recorded.conflict;
    const next: Op = {
      ...recorded,
      op: id(),
      time: Date.now(),
      epoch: s.snapshot.epoch || "",
    };
    delete next.conflict;
    if (choice === "copy") {
      next.id = id();
      next.action = "create";
      next.kind = "task";
      next.patch = {
        title: String(
          op.patch.title || op.patch.note || op.base.title || op.caption,
        ),
        done: false,
      };
      const due = op.patch.due ?? op.base.due;
      if (typeof due === "number") next.patch.due = due;
      next.base = {};
    } else if (choice !== "remote" && remote) {
      next.base = remote;
      if (choice === "combine" && op.kind === "mail") {
        next.patch = {
          ...op.patch,
          note: [remote.note, op.patch.note].filter(Boolean).join("\n\n"),
        };
      }
    }
    const index = s.queue.findIndex((x) => x.op === op.op);
    const queue = s.queue.slice();
    queue.splice(index, 1, ...(choice === "remote" ? [] : [next]));
    return { ...s, queue };
  });
}

export async function archiveCandidates(
  state: Replica,
  account: string,
  allFolders = false,
) {
  const s = state.snapshot;
  const pinned = await localReferences();
  const held = new Set([
    ...state.queue.map((o) => o.id),
    ...s.draft.map((m) => m.source),
    ...s.event.map((e) => e.source),
    ...s.task.map((t) => t.source),
    ...(s.tracker || []).map((t) => t.source),
    ...s.collection.flatMap((g) =>
      g.members.map((k: string) => k.split("/")[0]),
    ),
  ]);
  for (const x of s.draft)
    for (const f of [...(x.files || []), ...(x.citations || [])])
      held.add(f.originId || f.id);
  return s.mail.filter(
    (m) =>
      (!account || m.account === account) &&
      (allFolders || m.box === "archive") &&
      !m.note &&
      !m.star &&
      !m.snooze &&
      !m.tags &&
      !held.has(m.id) &&
      !pinned.has(m.id) &&
      !m.files.some((f: FileRef) => pinned.has(f.hash)),
  );
}
export async function localReferences() {
  const refs = new Set<string>();
  const data = (await keys()).filter(
    (k) =>
      typeof k === "string" &&
      ["draft:", "review:", "pack:", "range:", "pin:"].some((kind) =>
        k.startsWith(prefix + kind),
      ),
  );
  for (const x of await getMany<Item>(data)) {
    if (!x) continue;
    for (const k of [x.hash, x.mail?.id, x.source, x.event?.source])
      if (typeof k === "string" && k) refs.add(k);
    for (const r of [
      ...(x.files || []),
      ...(x.mails || []),
      ...(x.citations || []),
    ])
      for (const k of [r.id, r.hash, r.originId])
        if (typeof k === "string" && k) refs.add(k);
  }
  return refs;
}
export async function pruneArchive(
  account: string,
  ids: Item[],
  epoch?: string,
  allFolders = false,
) {
  const before = await readReplica();
  const safe = new Map(
    (await archiveCandidates(before, account, allFolders)).map((x) => [
      x.id,
      x.rev,
    ]),
  );
  const selected = new Set(
    ids.filter((m) => safe.get(m.id) === m.rev).map((m) => m.id),
  );
  return commit((state) => {
    const s = state.snapshot;
    if (
      s.epoch !== epoch ||
      s.checkpoint !== before.snapshot.checkpoint ||
      state.queue.length ||
      selected.size !== ids.length
    )
      throw Error("资料发生变化或存在待同步操作，请重新预览");
    const omitted = { ...s.omitted };
    s.mail = s.mail.filter((m) => {
      if (!selected.has(m.id)) return true;
      if (m.rev !== safe.get(m.id)) throw Error("邮件已变化，请重新预览");
      omitted[m.id] = m.rev;
      return false;
    });
    s.omitted = omitted;
    return state;
  });
}

export async function restoreSnapshot() {
  async function restore() {
    const next: Data = await api("/workspace");
    return commit((s) => {
      if (
        s.snapshot.epoch !== next.epoch ||
        (s.snapshot.checkpoint ?? 0) > (next.checkpoint ?? 0)
      )
        throw Error("NAS 已变更，请先同步");
      return { snapshot: next, queue: s.queue };
    });
  }
  return navigator.locks
    ? navigator.locks.request(prefix + "replicate", restore)
    : restore();
}
