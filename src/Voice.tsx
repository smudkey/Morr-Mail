import { useEffect, useState } from "react";
import { api, fmt, Item } from "./data";
import { useApp } from "./ui";

export function Voice({
  account,
  updated,
}: {
  account: Item;
  updated: (x: Item) => void;
}) {
  const { online, toast, refresh } = useApp();
  const [identity, choose] = useState(account.address);
  const [q, query] = useState(""),
    [list, show] = useState<Item[]>([]),
    [busy, lock] = useState(false);
  const [selected, select] = useState<string[]>(
    account.styles?.[account.address]?.ids || [],
  );
  const profile = account.styles?.[identity];
  const [expanded, toggle] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!online || !expanded) return;
    const t = setTimeout(
      () =>
        api(
          "/search?" +
            new URLSearchParams({
              account: account.id,
              box: "sent",
              q,
              limit: "100",
            }),
        )
          .then((data) => {
            if (alive)
              show(
                data.filter(
                  (x: Item) =>
                    x.address.toLowerCase() === identity.toLowerCase(),
                ),
              );
          })
          .catch((e) => toast(String(e))),
      180,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, account.id, identity, online, expanded]);
  async function apply(ids: string[]) {
    if (!ids.length && !confirm("仅清除此身份的写作偏好？已发邮件保留。"))
      return;
    lock(true);
    try {
      const next = await api(
        "/accounts/" + account.id + "/style",
        { identity, ids, rev: account.rev },
        "PUT",
      );
      updated(next);
      select(ids);
      await refresh();
      toast(ids.length ? "已生成写作偏好" : "已清除偏好");
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>从已发邮件学习写作偏好</summary>
      <fieldset
        disabled={busy || !online || account.disabled}
        className="stack"
      >
        <select
          value={identity}
          aria-label="写作身份"
          onChange={(e) => {
            choose(e.target.value);
            select(account.styles?.[e.target.value]?.ids || []);
            show([]);
          }}
        >
          {[...new Set([account.address, account.alias].filter(Boolean))].map(
            (x) => (
              <option key={x}>{x}</option>
            ),
          )}
        </select>
        <small>
          从最近 100 封搜索结果中选择此身份的 1–8 封邮件。只在 NAS
          本地分析，不发送样例原文。授权模型在建议回复与润色时可参考下方特征。
        </small>
        {profile && <div className="pack">{profile.profile}</div>}
        <input
          type="search"
          placeholder="查找已发样例"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        <div className="deskHits">
          {list.map((x) => (
            <label key={x.id} className="line row wrap">
              <input
                type="checkbox"
                checked={selected.includes(x.id)}
                disabled={selected.length >= 8 && !selected.includes(x.id)}
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...selected, x.id]
                      : selected.filter((id) => id !== x.id),
                  )
                }
              />
              <span className="entry">
                <b>{x.subject}</b>
                <small>
                  {fmt(x.date)} · {x.body.slice(0, 70)}
                </small>
              </span>
            </label>
          ))}
          {!list.length && <small>暂无符合条件的已发邮件。</small>}
        </div>
        <div className="row wrap">
          <button
            className="btn"
            disabled={!selected.length}
            onClick={() => apply(selected)}
          >
            学习已选 {selected.length} 封
          </button>
          <button onClick={() => select([])}>取消选择</button>
          {profile && (
            <button className="end danger" onClick={() => apply([])}>
              清除此身份偏好
            </button>
          )}
        </div>
      </fieldset>
    </details>
  );
}
