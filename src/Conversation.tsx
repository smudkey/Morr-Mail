import { useEffect, useMemo, useState } from "react";
import { api, fmt, Item, prefix } from "./data";
import { useApp } from "./ui";

export function cachedThread(mail: Item, items: Item[]) {
  const mails = [
    mail,
    ...items.filter((x) => x.account === mail.account && x.id !== mail.id),
  ];
  const refs = new Map<string, Item[]>();
  for (const m of mails)
    for (const ref of [m.messageId, ...(m.refs || [])])
      if (ref) {
        if (!refs.has(ref)) refs.set(ref, []);
        refs.get(ref)!.push(m);
      }
  const found = new Set<Item>([mail]);
  for (const m of found)
    for (const ref of [m.messageId, ...(m.refs || [])]) {
      for (const next of refs.get(ref) || []) found.add(next);
      refs.delete(ref);
    }
  return [...found];
}

export function Thread({ mail }: { mail: Item }) {
  const { d, online, run, open } = useApp();
  const [rows, load] = useState<Item[]>(),
    [term, search] = useState(""),
    [ascending, reverse] = useState(false),
    [page, move] = useState(0);
  const key = prefix + "threadView";
  const [expanded, expand] = useState(localStorage.getItem(key) === "open");
  useEffect(() => {
    let alive = true;
    if (online)
      api("/mail/" + mail.id + "/thread")
        .then((r) => {
          if (alive) load(r.items);
        })
        .catch(() => {
          if (alive) load(undefined);
        });
    return () => {
      alive = false;
    };
  }, [mail.id, d.cursor, online]);
  const local = useMemo(() => cachedThread(mail, d.mail), [mail, d.mail]);
  const list = useMemo(
    () =>
      [...(online && rows ? rows : local)].sort(
        (a, b) =>
          (ascending ? 1 : -1) *
          (a.date - b.date || (a.seq || 0) - (b.seq || 0)),
      ),
    [rows, online, local, ascending],
  );
  if (list.length < 2) return null;
  const q = term.trim().toLowerCase();
  const hits = q
    ? list.filter((x) =>
        [x.sender, x.subject, x.body, x.address]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : list;
  const current = Math.max(0, Math.min(page, Math.ceil(hits.length / 10) - 1));
  return (
    <details
      className="thread kit"
      open={expanded}
      onToggle={(e) => {
        expand(e.currentTarget.open);
        localStorage.setItem(key, e.currentTarget.open ? "open" : "closed");
      }}
    >
      <summary>
        相关往来 · {list.length} 封{!online || !rows ? " · 本机" : ""}
      </summary>
      <div className="row wrap">
        <input
          type="search"
          value={term}
          placeholder="查找会话中的发件人、主题或正文节选"
          onChange={(e) => {
            search(e.target.value);
            move(0);
          }}
        />
        <button
          className="blue"
          onClick={() => {
            reverse(!ascending);
            move(0);
          }}
        >
          {ascending ? "最早在前" : "最新在前"}
        </button>
        <button
          onClick={() => {
            search("");
            move(
              Math.max(
                0,
                Math.floor(list.findIndex((x) => x.id === mail.id) / 10),
              ),
            );
            requestAnimationFrame(() =>
              document
                .querySelector(".threadList [aria-current=true]")
                ?.scrollIntoView({ block: "center" }),
            );
          }}
        >
          定位当前邮件
        </button>
        <small>{hits.length} 封 · 在线正文检索每封前 1600 字</small>
      </div>
      <div className="threadList">
        {hits.slice(current * 10, current * 10 + 10).map((x) => {
          const i = x.body.toLowerCase().indexOf(q);
          return (
            <button
              key={x.id}
              className="line wrap"
              aria-current={x.id === mail.id}
              disabled={x.id === mail.id}
              onClick={() =>
                run(async () =>
                  open(
                    "read",
                    d.mail.find((m) => m.id === x.id) ||
                      (await api("/mail/" + x.id)),
                  ),
                )
              }
            >
              <span>
                <b>
                  {x.id === mail.id ? "当前 · " : ""}
                  {x.sender || x.address} · {fmt(x.date)}
                </b>
                <small>
                  {x.subject} ·{" "}
                  {x.body.slice(Math.max(0, i - 24), Math.max(0, i) + 76)}
                </small>
              </span>
            </button>
          );
        })}
      </div>
      {hits.length > 10 && (
        <div className="row">
          <button disabled={current === 0} onClick={() => move(current - 1)}>
            上一页
          </button>
          <small>
            {current + 1} / {Math.ceil(hits.length / 10)}
          </small>
          <button
            disabled={(current + 1) * 10 >= hits.length}
            onClick={() => move(current + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </details>
  );
}
