import { useEffect, useState } from "react";
import { api } from "./data";
import { useApp } from "./ui";

type Ref = { mid: string; hash: string };
type Entry = Ref & {
  id: string;
  name: string;
  state: string;
  detail: string;
  pages: number;
};
type Status = { rows: Entry[]; pending: number; pause: string };

export function Documents({ selected }: { selected: Ref[] }) {
  const { toast, refresh } = useApp();
  const [data, show] = useState<Status>(),
    [visible, toggle] = useState(false),
    [busy, lock] = useState(false),
    [round, retry] = useState(0);
  useEffect(() => {
    if (!visible || busy) return;
    let live = true,
      timer: number,
      waiting = false;
    async function load() {
      try {
        const next: Status = await api("/documents");
        if (!live) return;
        show(next);
        if (next.pending) {
          waiting = true;
          timer = window.setTimeout(load, next.pause ? 10000 : 1800);
        } else if (waiting) void refresh();
      } catch {
        if (live) toast("无法读取文档队列，请刷新");
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [visible, busy, round]);
  async function act(refs: Ref[], ids?: string[]) {
    lock(true);
    try {
      if (ids) await api("/documents/cancel", { ids });
      else {
        const result = await api("/documents", { files: refs });
        toast("已排队 " + result.added + " 个，跳过 " + result.skipped + " 个");
      }
      await refresh();
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  const pending = data?.rows.filter((x) => x.state === "pending") || [];
  return (
    <details className="kit" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        文档后台索引{visible && data ? " · 待处理 " + data.pending + " 个" : ""}
      </summary>
      <fieldset disabled={busy} className="stack">
        <small>
          勾选文件后，在 NAS 上提取 PDF、Office
          和文本文件已有的文字，跳过图片和不支持的格式。每份最多 15 万字，PDF
          最多前 60 页。沿用历史回填时段和资源限制。
        </small>
        <div className="row wrap">
          <button
            className="btn"
            disabled={!selected.length}
            onClick={() => act(selected)}
          >
            加入队列 · {selected.length} 个
          </button>
          <button className="blue" onClick={() => retry(round + 1)}>
            刷新进度
          </button>
          {!!pending.length && (
            <button
              className="danger"
              onClick={() => {
                if (
                  confirm(
                    "取消当前 " + pending.length + " 项未完成的索引任务？",
                  )
                )
                  void act(
                    [],
                    pending.map((x) => x.id),
                  );
              }}
            >
              取消全部待处理
            </button>
          )}
        </div>
        {data?.pause && <div className="notice">{data.pause}</div>}
        <div className="pickFiles">
          {data?.rows.length ? (
            data.rows.map((x) => (
              <div key={x.id} className="line wrap">
                <span className="entry">
                  <b>{x.name}</b>
                  <small>
                    {x.detail || "等待处理"}
                    {x.pages > 0 && x.name.toLowerCase().endsWith(".pdf")
                      ? " · " + x.pages + " 页"
                      : ""}
                  </small>
                </span>
                {x.state === "failed" && (
                  <button
                    className="blue"
                    onClick={() => act([{ mid: x.mid, hash: x.hash }])}
                  >
                    重试
                  </button>
                )}
                {x.state === "pending" && (
                  <button className="blue" onClick={() => act([], [x.id])}>
                    取消此项
                  </button>
                )}
              </div>
            ))
          ) : (
            <small>{data ? "还没有文档任务" : "正在读取队列…"}</small>
          )}
        </div>
        <small>保留最近 100 条处理结果。索引不会修改原件。</small>
      </fieldset>
    </details>
  );
}
