import { visit } from "./recent";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, Item, prefix, fmt, stamp, FileRef, native } from "./data";
import { useApp, FileButton } from "./ui";
import { Columns2, ExternalLink, X } from "lucide-react";

const dragType = "application/x-nasmail-ref";
const deskKey = (epoch?: string) => prefix + "desk:" + epoch;
type Tabs = { ids: string[]; current: string; second: string };
function readTabs(epoch?: string): Tabs {
  try {
    const x = JSON.parse(sessionStorage.getItem(deskKey(epoch)) || "null");
    if (Array.isArray(x?.ids)) return x;
  } catch {}
  return { ids: [], current: "", second: "" };
}
function insert(t: Tabs, id: string): Tabs {
  if (t.ids.includes(id))
    return {
      ...t,
      current: id,
      second: t.second === id ? t.current : t.second,
    };
  return t.ids.length < 10 ? { ...t, ids: [...t.ids, id], current: id } : t;
}

function useDesk(first?: Item) {
  const { d, online, toast } = useApp();
  const [tabs, update] = useState(() => {
    const x = readTabs(d.epoch);
    return first ? insert(x, first.id) : x;
  });
  const [extra, cache] = useState<Item[]>(() => (first ? [first] : []));
  const pool = new Map([...extra, ...d.mail].map((x) => [x.id, x]));
  useEffect(() => {
    sessionStorage.setItem(deskKey(d.epoch), JSON.stringify(tabs));
  }, [tabs, d.epoch]);
  useEffect(() => {
    let alive = true;
    if (!online) return;
    const missing = tabs.ids.filter((id) => !pool.has(id));
    if (missing.length)
      Promise.allSettled(missing.map((id) => api("/mail/" + id))).then(
        (data) => {
          if (alive)
            cache((old) => [
              ...old,
              ...data.flatMap((r) =>
                r.status === "fulfilled" ? [r.value] : [],
              ),
            ]);
        },
      );
    return () => {
      alive = false;
    };
  }, [tabs.ids, online, d.asof]);
  function add(m: Item) {
    const next = insert(tabs, m.id);
    if (next === tabs) return toast("工作区最多打开 10 封，请先关闭一个标签");
    if (!pool.has(m.id)) cache((old) => [...old, m]);
    update(next);
  }
  return { tabs, update, pool, add };
}

function Sheet({ m }: { m: Item }) {
  const { d, open, compose } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const key = deskKey(d.epoch) + ":" + m.id;
    queueMicrotask(() => {
      if (el.isConnected)
        el.scrollTop = Number(sessionStorage.getItem(key)) || 0;
    });
    return () => {
      sessionStorage.setItem(key, String(el.scrollTop));
    };
  }, [m.id, d.epoch]);
  return (
    <article className="deskSheet">
      <div className="row wrap">
        <small>
          {d.account.find((x) => x.id === m.account)?.address} · {fmt(m.date)}
        </small>
        {!native && (
          <button
            className="blue end"
            onClick={() =>
              window.open(
                "/#desk=" + m.id,
                "_blank",
                "noopener,popup,width=1100,height=820",
              )
            }
          >
            <ExternalLink />
            独立窗口
          </button>
        )}
      </div>
      <h3>{m.subject}</h3>
      <small>
        {m.sender} · {m.address}
      </small>
      <div className="deskBody" ref={ref}>
        {m.body}
      </div>
      <div className="row wrap">
        {m.files.map((f: FileRef, i: number) => (
          <FileButton key={i} file={f} />
        ))}
      </div>
      <div className="row wrap">
        <button className="btn" onClick={() => open("read", m)}>
          阅读原信
        </button>
        <button className="primary" onClick={() => compose(m)}>
          回复此信
        </button>
      </div>
    </article>
  );
}

export function Desk({ obj }: { obj?: Item }) {
  const { d, online, toast } = useApp();
  const { tabs, update, pool, add } = useDesk(obj);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const active = bar.current?.querySelector<HTMLElement>(".selected");
    if (active && bar.current)
      bar.current.scrollLeft +=
        active.getBoundingClientRect().left -
        bar.current.getBoundingClientRect().left;
  }, [tabs.current]);
  const [q, query] = useState(""),
    [files, only] = useState(false),
    [hits, load] = useState<Item[]>([]);
  const [expanded, expand] = useState(
    !tabs.ids.length || (!!obj && !tabs.ids.includes(obj.id)),
  );
  useEffect(() => {
    let active = true;
    if (!expanded) return;
    if (!online) {
      load(
        d.mail
          .filter(
            (m) =>
              (!files || m.files.length) &&
              [
                m.sender,
                m.subject,
                m.body,
                ...m.files.map((x: FileRef) => x.name),
              ]
                .join(" ")
                .toLowerCase()
                .includes(q.toLowerCase()),
          )
          .slice(0, 30),
      );
      return;
    }
    const timer = setTimeout(
      () =>
        api("/search?limit=30&files=" + files + "&q=" + encodeURIComponent(q))
          .then((x) => {
            if (active) load(x);
          })
          .catch((e) => {
            if (active) toast(String(e));
          }),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, files, online, expanded, d.asof]);
  function close(id: string) {
    const m = pool.get(id);
    if (m) visit(d.epoch, "关闭标签", m as any);
    const ids = tabs.ids.filter((x) => x !== id);
    const current = id === tabs.current ? ids[0] || "" : tabs.current;
    const second = [id, current].includes(tabs.second) ? "" : tabs.second;
    update({ ids, current, second });
    if (!ids.length) expand(true);
  }
  const show = (id: string) => {
    const m = pool.get(id);
    return m ? (
      <Sheet key={id} m={m} />
    ) : (
      <p key={id}>此邮件未载入，请检查连接或关闭标签。</p>
    );
  };
  return (
    <div className="stack">
      <div className="row wrap">
        <button className="btn" onClick={() => expand(!expanded)}>
          {expanded ? "收起搜索" : "添加邮件"}
        </button>
        <small>{tabs.ids.length} / 10 封</small>
        {tabs.ids.length > 1 && (
          <label className="row end">
            <Columns2 />
            <select
              aria-label="并排比对"
              value={tabs.second}
              onChange={(e) => update({ ...tabs, second: e.target.value })}
            >
              <option value="">单封显示</option>
              {tabs.ids
                .filter((id) => id !== tabs.current)
                .map((id) => (
                  <option key={id} value={id}>
                    对照 · {pool.get(id)?.subject || "历史邮件"}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {obj && !tabs.ids.includes(obj.id) && (
        <div className="notice">
          标签已满，请关闭一个标签后{" "}
          <button onClick={() => add(obj)}>打开这封邮件</button>
        </div>
      )}
      {expanded && (
        <section className="kit stack">
          <input
            type="search"
            placeholder="查找主题、联系人、附件名"
            value={q}
            onChange={(e) => query(e.target.value)}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={files}
              onChange={(e) => only(e.target.checked)}
            />
            仅有附件 · {online ? "NAS" : "本机"}前 30 条
          </label>
          <div className="deskHits">
            {hits.map((x) => (
              <button key={x.id} className="line wrap" onClick={() => add(x)}>
                <span className="entry">
                  <b>{x.subject}</b>
                  <small>
                    {x.sender} · {fmt(x.date)} · {x.files.length} 个附件
                  </small>
                </span>
                <small>{tabs.ids.includes(x.id) ? "已打开" : "＋ 打开"}</small>
              </button>
            ))}
            {!hits.length && <small>未找到匹配的邮件</small>}
          </div>
        </section>
      )}
      <div ref={bar} className="deskTabs">
        {tabs.ids.map((id, i) => (
          <div className={id === tabs.current ? "selected" : ""} key={id}>
            <button
              onClick={() => update(insert(tabs, id))}
              title={pool.get(id)?.subject}
            >
              {i + 1} · {pool.get(id)?.subject || "历史邮件"}
            </button>
            <button
              aria-label={"关闭标签 " + (i + 1)}
              onClick={() => close(id)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      <div className={"deskGrid" + (tabs.second ? " split" : "")}>
        {tabs.current && show(tabs.current)}
        {tabs.second && show(tabs.second)}
      </div>
    </div>
  );
}

export function CitationPicker({ onPick }: { onPick: (m: Item) => void }) {
  const { tabs, pool } = useDesk();
  return (
    <details className="kit">
      <summary>引用工作区邮件 · {tabs.ids.length} 封</summary>
      <small>
        从邮件页的多邮件工作区打开历史邮件。拖到正文或点击引用，将插入来源信息和原文节选。
      </small>
      {tabs.ids
        .map((id) => pool.get(id))
        .filter((x): x is Item => !!x)
        .map((m) => (
          <button
            key={m.id}
            className="line wrap"
            draggable
            onDragStart={(e) => e.dataTransfer.setData(dragType, m.id)}
            onClick={() => onPick(m)}
          >
            <span className="entry">
              <b>{m.subject}</b>
              <small>
                {m.sender} · {fmt(m.date)}
              </small>
            </span>
            <span className="blue">引用</span>
          </button>
        ))}
    </details>
  );
}
export function citation(m: Item) {
  return (
    "\n\n—— 引用：" +
    m.subject +
    " · " +
    m.address +
    " · " +
    stamp(m.date).replace("T", " ") +
    " ——\n> " +
    m.body.slice(0, 2000).split("\n").join("\n> ") +
    (m.body.length > 2000 ? "\n> …" : "") +
    "\n"
  );
}
export const isCitation = (e: React.DragEvent) =>
  e.dataTransfer.types.includes(dragType);
export const draggedId = (e: React.DragEvent) =>
  e.dataTransfer.getData(dragType);
