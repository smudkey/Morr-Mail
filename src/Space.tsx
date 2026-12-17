import { useState, useEffect } from "react";
import { useApp } from "./ui";
import { api, fmt, bytes, Item } from "./data";
type SizeRow = {
  hash: string;
  name: string;
  size: number;
  count: number;
  trash: number;
  keep: string[];
};
function Impact({ x }: { x: SizeRow }) {
  const { d, run, open } = useApp();
  const [start, page] = useState(0),
    [result, show] = useState<{ items: Item[]; more: boolean }>(),
    [failed, error] = useState(false);
  useEffect(() => {
    let alive = true;
    show(undefined);
    error(false);
    api("/library/impact/" + x.hash + "?offset=" + start)
      .then((r) => {
        if (alive) show(r);
      })
      .catch(() => {
        if (alive) error(true);
      });
    return () => {
      alive = false;
    };
  }, [start, x.hash, d.checkpoint]);
  return (
    <section className="kit stack">
      <b>
        {x.name} · {x.hash.slice(0, 12)}
      </b>
      <div>
        按引用 {bytes(x.size * x.count)} · 实际附件 {bytes(x.size)} · 垃圾箱内{" "}
        {x.trash} 处
      </div>
      <small>
        {x.keep.length
          ? "预计保留：" + x.keep.join("、")
          : "若清除全部垃圾箱引用，预计可释放 " + bytes(x.size)}
      </small>
      {failed && <small>暂时无法读取影响清单</small>}
      {result?.items.map((r) => (
        <button
          key={r.id}
          className="line wrap"
          onClick={() =>
            run(async () => open("read", await api("/mail/" + r.id)))
          }
        >
          <span className="entry">
            <b>{r.subject}</b>
            <small>
              {fmt(r.date)} ·{" "}
              {d.account.find((a) => a.id === r.account)?.address} ·{" "}
              {r.box === "trash" ? "垃圾箱" : "保留"}
            </small>
          </span>
        </button>
      ))}
      <div className="row">
        {start > 0 && <button onClick={() => page(start - 50)}>上一页</button>}
        {result?.more && (
          <button onClick={() => page(start + 50)}>下一页</button>
        )}
      </div>
    </section>
  );
}
export function Space({ report: s }: { report: Record<string, any> }) {
  const [mode, pick] = useState("repeated"),
    [focus, select] = useState("");
  const items: SizeRow[] = s[mode] || [];
  return (
    <details className="kit spaceImpact">
      <summary>查看引用与清理影响</summary>
      <b>垃圾箱附件预计可释放 {bytes(s.reclaimable)}</b>
      <small>
        按全部邮箱的附件内容去重。假设移除垃圾箱内所有引用，扣除仍有其他用途的原件。仅估算附件数据，不含邮件正文、索引、备份及本机副本。
      </small>
      <div className="tabs wrap">
        {Object.entries({
          repeated: "重复附件",
          trash: "垃圾箱附件",
          largest: "最大附件",
        }).map(([v, n]) => (
          <button
            key={v}
            className={mode === v ? "on" : ""}
            onClick={() => {
              pick(v);
              select("");
            }}
          >
            {n}
          </button>
        ))}
      </div>
      <small>按大小列前 {mode === "largest" ? 20 : 50} 项 · 点击核对原信</small>
      {!items.length && <p>暂无相关附件</p>}
      {items.map((x) => (
        <div key={x.hash}>
          <button
            className="line wrap"
            onClick={() => select(x.hash === focus ? "" : x.hash)}
          >
            <span className="entry">
              <b>{x.name}</b>
              <small>
                {bytes(x.size)} · {x.count} 处引用
              </small>
            </span>
          </button>
          {x.hash === focus && <Impact x={x} />}
        </div>
      ))}
    </details>
  );
}
