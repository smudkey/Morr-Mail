import { TravelPrep } from "./TravelPrep";
import { ensureSpace } from "./cache";
import { useEffect, useRef, useState, useMemo } from "react";
import { get, keys, set, setMany, del, delMany, getMany } from "./localStore";
import {
  api,
  prefix,
  day,
  shiftDay,
  bytes,
  fmt,
  verifiedDownload,
  fileKey,
  FileRef,
  Item,
  id,
  displayRange,
  viewEvent,
} from "./data";
import { useApp, FileButton } from "./ui";

const names: Record<string, string> = {
  folder: "邮箱与目录",
  week: "本周会议",
  project: "项目资料集",
  travel: "近期行程",
};
const boxes: Record<string, string> = {
  all: "全部目录",
  inbox: "收件箱",
  archive: "归档",
  sent: "已发送",
  remoteDraft: "远端草稿",
  trash: "垃圾箱",
};
const head = prefix + "range:";
type Ref = { id: string; rev: number; subject: string; size: number };
type Options = {
  mode: string;
  account: string;
  box: string;
  start: string;
  end: string;
  collection: string;
  unanswered: boolean;
  limit: number;
  unmetered: boolean;
  selection?: string[];
};
type Bundle = {
  id: string;
  title: string;
  epoch: string;
  options: Options;
  mails: Ref[];
  files: FileRef[];
  events: Item[];
  at: number;
  ready: number;
  complete: boolean;
  missing: number;
  total: number;
};
const bodyKey = (p: Bundle, m: Pick<Ref, "id" | "rev">) =>
  prefix + "body:" + p.epoch + ":" + m.id + ":" + m.rev;
export async function ranges() {
  const names = (await keys()).filter((k) => String(k).startsWith(head));
  return (await getMany<Bundle>(names))
    .filter((x): x is Bundle => !!x)
    .sort((a, b) => b.at - a.at);
}
async function cleanup(p: Bundle) {
  const refs = new Set(
    (await ranges()).flatMap((x) => x.mails.map((m) => bodyKey(x, m))),
  );
  const remove = p.mails.map((m) => bodyKey(p, m)).filter((k) => !refs.has(k));
  if (remove.length) await delMany(remove);
}
function dates(o: Options) {
  const today = +new Date(day(Date.now()) + "T00:00");
  const monday = shiftDay(today, -((new Date(today).getDay() + 6) % 7));
  return {
    ...o,
    after:
      o.mode === "week"
        ? monday
        : o.mode === "travel"
          ? shiftDay(today, -90)
          : o.start
            ? +new Date(o.start + "T00:00")
            : 0,
    before:
      o.mode === "week"
        ? shiftDay(monday, 7)
        : o.end
          ? +new Date(o.end + "T24:00")
          : 0,
  };
}

function Saved({ p }: { p: Bundle }) {
  const { d } = useApp();
  const [q, query] = useState(""),
    [list, show] = useState<Item[]>([]),
    [limit, more] = useState(20);
  useEffect(() => {
    let alive = true;
    getMany<Item>(p.mails.map((m) => bodyKey(p, m))).then((rows) => {
      if (alive) show(rows.filter((x): x is Item => !!x));
    });
    return () => {
      alive = false;
    };
  }, [p]);
  const hits = useMemo(
    () =>
      !q.trim()
        ? list
        : list.filter((x) =>
            [
              x.subject,
              x.sender,
              x.address,
              x.body,
              ...x.files.map((f: FileRef) => f.name),
            ]
              .join(" ")
              .toLowerCase()
              .includes(q.trim().toLowerCase()),
          ),
    [list, q],
  );
  return (
    <div className="stack">
      {p.events.map((e) => (
        <div key={e.id}>
          {e.title} · {displayRange(viewEvent(e))}{" "}
          {d.event.find((x) => x.id === e.id)?.rev !== e.rev && (
            <b className="warn">日程已变化</b>
          )}
          <small>
            {e.place} {e.details}
          </small>
        </div>
      ))}
      <input
        type="search"
        placeholder="在已下载的邮件中查找"
        value={q}
        onChange={(e) => query(e.target.value)}
      />
      <small>
        本机只读副本 · 已下载 {list.length} / {p.mails.length} 封 · 匹配{" "}
        {hits.length} 封
      </small>
      {hits.slice(0, limit).map((m) => (
        <details key={m.id}>
          <summary>{m.subject}</summary>
          <small>
            {m.sender} · {fmt(m.date)}
          </small>
          <p className="body">{m.body}</p>
          {m.files.map((f: FileRef, i: number) =>
            p.files.some((x) => x.hash === f.hash) ? (
              <FileButton file={f} key={i} />
            ) : (
              <small key={i}>{f.name} · 未选入</small>
            ),
          )}
        </details>
      ))}
      {hits.length > limit && (
        <button onClick={() => more(limit + 20)}>显示更多</button>
      )}
    </div>
  );
}
export function RangeLibrary({
  release,
  refresh,
}: {
  release: (files: FileRef[]) => Promise<number>;
  refresh: () => Promise<void>;
}) {
  const { d, online, toast } = useApp();
  const [o, edit] = useState<Options>({
    mode: "folder",
    account: "",
    box: "inbox",
    start: "",
    end: "",
    collection: d.collection[0]?.id || "",
    unanswered: false,
    limit: 0,
    unmetered: false,
  });
  const [packs, load] = useState<Bundle[]>([]),
    [plan, preview] = useState<Bundle>(),
    [busy, status] = useState(""),
    [selected, select] = useState(""),
    [err, fail] = useState("");
  const stop = useRef(false);
  useEffect(() => {
    ranges().then(load);
    return () => {
      stop.current = true;
    };
  }, []);
  const update = (patch: Partial<Options>) => {
    edit({ ...o, ...patch });
    preview(undefined);
    fail("");
  };
  async function check(opts: Options, old?: Bundle) {
    status("核对范围…");
    preview(undefined);
    fail("");
    try {
      const scope = dates(opts);
      if (opts.mode === "folder" && scope.before && scope.before <= scope.after)
        throw Error("请核对日期范围");
      const data = await api("/offline/plan", scope);
      data.files = data.files.map((f: FileRef) => ({
        ...f,
        originId: data.origins?.[f.hash],
      }));
      const title =
        opts.mode === "folder"
          ? (d.account.find((x) => x.id === opts.account)?.address ||
              "全部邮箱") +
            " · " +
            boxes[opts.box]
          : opts.mode === "project"
            ? d.collection.find((x) => x.id === opts.collection)?.title
            : opts.mode === "suggested"
              ? "出行建议资料包"
              : names[opts.mode];
      preview({
        ...data,
        id: old?.id || id(),
        title,
        options: opts,
        ready: 0,
        complete: false,
        at: Date.now(),
      });
    } catch (e) {
      fail(String(e));
    } finally {
      status("");
    }
  }
  async function start(p: Bundle) {
    stop.current = false;
    fail("");
    status("检查可用空间…");
    try {
      const checkNetwork = () => {
        if (stop.current) throw Error("已暂停，已下载内容会保留");
        const network = (navigator as any).connection;
        if (
          p.options.unmetered &&
          (!network ||
            network.saveData ||
            !["wifi", "ethernet"].includes(network.type))
        )
          throw Error("未确认 Wi-Fi 或有线网络，请切换网络或重新选择下载偏好");
      };
      checkNetwork();
      const existing = await keys();
      const exists = new Set(existing);
      const need = p.mails.filter((m) => !exists.has(bodyKey(p, m)));
      const size =
        p.files
          .filter((f) => !exists.has(fileKey(f.hash)))
          .reduce((s, f) => s + f.size, 0) +
        need.reduce((s, m) => s + m.size, 0);
      await ensureSpace(prefix, size * 2);
      const old = packs.find((x) => x.id === p.id);
      const replace = old?.complete;
      const next = {
        ...p,
        id: replace ? id() : p.id,
        complete: false,
        ready: 0,
        at: Date.now(),
      };
      await set(head + next.id, next);
      preview(undefined);
      if (old && !replace) {
        await cleanup(old);
        await release(old.files);
      }
      for (let i = 0; i < need.length; i += 25) {
        checkNetwork();
        status(
          "下载邮件 " +
            (p.mails.length - need.length + i) +
            " / " +
            p.mails.length,
        );
        const rows: Item[] = await api("/offline/chunk", {
          epoch: p.epoch,
          refs: need.slice(i, i + 25).map(({ id, rev }) => ({ id, rev })),
        });
        await setMany(rows.map((m) => [bodyKey(p, m), m]));
      }
      for (const f of p.files) {
        checkNetwork();
        await verifiedDownload(f, (n) => {
          status(
            "附件 " +
              (next.ready + 1) +
              " / " +
              p.files.length +
              " · " +
              bytes(n),
          );
          checkNetwork();
        });
        next.ready++;
        await set(head + next.id, next);
      }
      next.complete = true;
      await set(head + next.id, next);
      if (old && replace) {
        await del(head + old.id);
        await cleanup(old);
        await release(old.files);
      }
      select(next.id);
    } catch (e) {
      fail(String(e));
    } finally {
      status("");
      load(await ranges());
      await refresh();
    }
  }
  const size = plan
    ? plan.total + plan.files.reduce((s, f) => s + f.size, 0)
    : 0;

  return (
    <div className="stack">
      <TravelPrep
        disabled={!!busy}
        preview={(selection, limit) =>
          check({ ...o, mode: "suggested", selection, limit })
        }
      />
      <details className="kit">
        <summary>新建离线资料包</summary>
        <fieldset className="stack" disabled={!!busy}>
          <div className="tabs wrap">
            {Object.entries(names).map(([v, n]) => (
              <button
                key={v}
                className={v === o.mode ? "on" : ""}
                onClick={() =>
                  update({ mode: v, limit: v === "folder" ? 0 : -1 })
                }
              >
                {n}
              </button>
            ))}
          </div>
          {o.mode === "folder" && (
            <>
              <select
                aria-label="离线邮箱"
                value={o.account}
                onChange={(e) => update({ account: e.target.value })}
              >
                <option value="">全部邮箱</option>
                {d.account.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.address}
                  </option>
                ))}
              </select>
              <select
                aria-label="离线目录"
                value={o.box}
                onChange={(e) => update({ box: e.target.value })}
              >
                {Object.entries(boxes).map(([v, n]) => (
                  <option key={v} value={v}>
                    {n}
                  </option>
                ))}
              </select>
              <div className="row wrap archiveDates">
                <label>
                  开始日期
                  <input
                    type="date"
                    value={o.start}
                    onChange={(e) => update({ start: e.target.value })}
                  />
                </label>
                <label>
                  结束日期
                  <input
                    type="date"
                    value={o.end}
                    onChange={(e) => update({ end: e.target.value })}
                  />
                </label>
              </div>
            </>
          )}
          {o.mode === "week" && (
            <label className="row">
              <input
                type="checkbox"
                checked={o.unanswered}
                onChange={(e) => update({ unanswered: e.target.checked })}
              />
              仅未答复邀请
            </label>
          )}
          {o.mode === "project" &&
            (d.collection.length ? (
              <select
                value={o.collection}
                onChange={(e) => update({ collection: e.target.value })}
              >
                {d.collection.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            ) : (
              <small>请先创建资料集并加入附件。</small>
            ))}
          {o.mode === "travel" && (
            <small>
              搜索最近 90
              天的行程与预约邮件，按来信从新到旧排列，请核对改签及取消信息。
            </small>
          )}
          <select
            aria-label="离线附件"
            value={o.limit}
            onChange={(e) => update({ limit: +e.target.value })}
          >
            {[0, 1, 5, 25, -1].map((n) => (
              <option key={n} value={n}>
                {n < 0
                  ? "全部附件"
                  : n
                    ? "单件不超过 " + n + " MB"
                    : "仅邮件正文"}
              </option>
            ))}
          </select>
          <label className="row">
            <input
              type="checkbox"
              checked={o.unmetered}
              onChange={(e) => update({ unmetered: e.target.checked })}
            />
            仅确认 Wi-Fi 或有线网络时下载
          </label>
          <small>
            每包最多 2,000 封、正文 128 MB。离线内容为保存时的副本，可手动更新。
          </small>
          <button
            className="btn"
            disabled={!online || (o.mode === "project" && !o.collection)}
            onClick={() => check(o)}
          >
            预览下载范围
          </button>
        </fieldset>
      </details>
      {plan && (
        <section className="pack stack">
          <b>{plan.title}</b>
          <span>
            {plan.events.length} 场日程 · {plan.mails.length} 封邮件 ·{" "}
            {plan.files.length} 个附件 · 约 {bytes(size)}
          </span>
          {!!plan.missing && (
            <small className="warn">{plan.missing} 封关联原信缺失</small>
          )}
          <details>
            <summary>核对内容</summary>
            <div className="body">
              {plan.events.map((x) => (
                <p key={x.id}>
                  {x.title} · {displayRange(viewEvent(x))}
                </p>
              ))}
              {plan.mails.map((m) => (
                <p key={m.id}>{m.subject}</p>
              ))}
              {plan.files.map((f) => (
                <p key={f.hash}>
                  {f.name} · {bytes(f.size)}
                </p>
              ))}
            </div>
          </details>
          <div className="row wrap">
            <button
              className="primary"
              disabled={
                !online || !!busy || !(plan.mails.length + plan.events.length)
              }
              onClick={() => start(plan)}
            >
              确认下载
            </button>
            <button disabled={!!busy} onClick={() => preview(undefined)}>
              取消
            </button>
          </div>
        </section>
      )}
      {busy && (
        <div className="row wrap">
          <progress />
          {busy}
          <button
            className="end"
            onClick={() => {
              stop.current = true;
            }}
          >
            暂停
          </button>
        </div>
      )}
      {err && <div className="notice">{err}</div>}
      {packs.map((p) => (
        <section className="pack stack" key={p.id}>
          <button
            className="entry"
            onClick={() => select(p.id === selected ? "" : p.id)}
          >
            <b>{p.title}</b>
            <small>
              {fmt(p.at)} · {p.mails.length} 封 · 附件 {p.ready}/
              {p.files.length} ·{" "}
              {p.epoch !== d.epoch
                ? "历史副本"
                : p.complete
                  ? "已下载"
                  : "待补齐"}
            </small>
          </button>
          <div className="row wrap">
            <button
              className="blue"
              onClick={() => select(p.id === selected ? "" : p.id)}
            >
              {selected === p.id ? "收起" : "离线查阅"}
            </button>
            <button
              disabled={!!busy || !online}
              className="btn"
              onClick={() => check(p.options, p)}
            >
              预览更新
            </button>
            {!p.complete && (
              <button
                disabled={!!busy || !online || p.epoch !== d.epoch}
                className="btn"
                onClick={() => start(p)}
              >
                继续下载
              </button>
            )}
            <button
              disabled={!!busy}
              className="end"
              onClick={async () => {
                if (confirm("释放本机资料包？其他资料包及固定附件会保留。")) {
                  await del(head + p.id);
                  await cleanup(p);
                  const n = await release(p.files);
                  load(await ranges());
                  await refresh();
                  preview(undefined);
                  toast("已释放附件 " + bytes(n));
                }
              }}
            >
              释放资料包
            </button>
          </div>
          {selected === p.id && <Saved p={p} />}
        </section>
      ))}
    </div>
  );
}
