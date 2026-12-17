import { useEffect, useState, useRef } from "react";
import { api, bytes, fmt, Item, fresh, FileRef } from "./data";
import { useApp } from "./ui";

type Selection = { mid: string; hash?: string; rev?: number };
type Result = { ref: Selection; status: string; name: string; error?: string };
type Book = {
  folder: string;
  name: string;
  size: number;
  at: number;
  stamp: string;
  sources: { mid: string; subject: string }[];
  sent: { due: number; subject: string; state: string }[];
};

export function Shelve({ entries }: { entries: Selection[] }) {
  const { online, toast } = useApp();
  const [name, folder] = useState("我的书库"),
    [result, report] = useState<Result[]>([]),
    [busy, lock] = useState(false);
  const failed = result.filter((x) => x.status === "failed");
  async function save(only: boolean) {
    lock(true);
    try {
      const rows: Result[] = await api("/shelf", {
        folder: name.trim(),
        entries: only ? failed.map((x) => x.ref) : entries,
      });
      report(
        only ? [...result.filter((x) => x.status !== "failed"), ...rows] : rows,
      );
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit">
      <summary>存入 NAS 书库</summary>
      <fieldset className="stack" disabled={!online || busy}>
        <small>
          {entries[0]?.hash
            ? "仅保存选中的附件"
            : "仅保存原信标题、发件人和正文为 TXT"}
          ，同名不同内容将自动编号。
        </small>
        <label>
          书库目录
          <input
            value={name}
            maxLength={48}
            onChange={(e) => {
              folder(e.target.value);
              report([]);
            }}
          />
        </label>
        <div className="row wrap">
          <button
            className="btn"
            disabled={!name.trim()}
            onClick={() => save(false)}
          >
            保存 {entries.length} 项
          </button>
          {!!failed.length && (
            <button className="blue" onClick={() => save(true)}>
              重试失败 {failed.length} 项
            </button>
          )}
        </div>
        {result.length > 0 && (
          <div className="body">
            {result.map((r, i) => (
              <div className="line wrap" key={i}>
                {r.name || "第 " + (i + 1) + " 项"} ·{" "}
                {r.error || (r.status === "duplicate" ? "已存在" : "已保存")}
              </div>
            ))}
          </div>
        )}
      </fieldset>
      {!online && <small>请先连接 NAS</small>}
    </details>
  );
}
export function Shelf({ attach }: { attach?: (file: FileRef) => void }) {
  const { d, online, open, toast } = useApp();
  const latest = useRef(attach);
  latest.current = attach;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [folder, choose] = useState(""),
    [q, search] = useState(""),
    [page, move] = useState(0),
    [nonce, refresh] = useState(0);
  const [rows, set] = useState<{
    items: Book[];
    folders: string[];
    total: number;
  }>();
  const [error, fail] = useState(""),
    [busy, lock] = useState(false);
  useEffect(() => {
    let active = true;
    if (!online) return;
    const timer = setTimeout(
      () =>
        api(
          "/shelf?" + new URLSearchParams({ folder, q, offset: String(page) }),
        )
          .then((data) => {
            if (active) {
              set(data);
              fail("");
            }
          })
          .catch((e) => {
            if (active) fail(String(e));
          }),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, folder, online, page, nonce]);
  async function pick(x: Book) {
    lock(true);
    try {
      const file = await api("/shelf/attach", {
        folder: x.folder,
        name: x.name,
        stamp: x.stamp,
      });
      if (!alive.current) return;
      if (attach) {
        latest.current?.(file);
        toast("已选择 " + file.name);
      } else {
        const a =
          d.account.find((x) => x.canSend && x.id !== "local") || d.account[0];
        open(
          "compose",
          fresh("draft", {
            account: a.id,
            to: "",
            subject: "",
            body: "",
            signature: a.signature || "",
            files: [file],
          }),
        );
      }
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  if (!online) return <small>连接 NAS 后可浏览书库。</small>;
  return (
    <fieldset className="stack" disabled={busy}>
      <div className="row wrap filters">
        <input
          type="search"
          placeholder="查找书库文件"
          value={q}
          onChange={(e) => {
            search(e.target.value);
            move(0);
          }}
        />
        <select
          aria-label="选择书库"
          value={folder}
          onChange={(e) => {
            choose(e.target.value);
            move(0);
          }}
        >
          <option value="">全部书库</option>
          {rows?.folders.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <button className="btn" onClick={() => refresh(nonce + 1)}>
          刷新书库
        </button>
      </div>
      {error ? (
        <small className="warn">{error}</small>
      ) : rows ? (
        <>
          <small>
            {rows.total
              ? rows.total + " 个文件 · 选择后生成独立附件副本"
              : "书库是空的。可从邮件阅读页保存正文，或勾选资料库附件存入书库。"}
          </small>
          {rows.items.map((x) => (
            <div key={x.folder + "/" + x.name} className="line wrap">
              <span className="entry">
                <b>{x.name}</b>
                <small>
                  {x.folder} · {bytes(x.size)} · {fmt(x.at)}
                </small>
                {!attach &&
                  x.sources.map((s) => (
                    <button
                      key={s.mid}
                      className="blue"
                      onClick={async () => {
                        try {
                          open("read", await api("/mail/" + s.mid));
                        } catch (e) {
                          toast(String(e));
                        }
                      }}
                    >
                      来源 · {s.subject}
                    </button>
                  ))}
                {!!x.sent.length && (
                  <details>
                    <summary>发送记录 · {x.sent.length}</summary>
                    {x.sent.map((s, i) => (
                      <small key={i}>
                        {fmt(s.due)} · {s.subject} ·{" "}
                        {s.state === "partial" ? "部分接受" : "已接受"}
                      </small>
                    ))}
                  </details>
                )}
              </span>
              <button
                className="btn"
                disabled={x.size > 25 * 1024 ** 2}
                onClick={() => pick(x)}
              >
                {x.size > 25 * 1024 ** 2
                  ? "超过 25MB"
                  : attach
                    ? "添加到邮件"
                    : "引用写信"}
              </button>
            </div>
          ))}
          <div className="row wrap">
            {page > 0 && (
              <button onClick={() => move(page - 100)}>上一页</button>
            )}
            {page + 100 < rows.total && (
              <button onClick={() => move(page + 100)}>下一页</button>
            )}
          </div>
        </>
      ) : (
        <small>读取中…</small>
      )}
    </fieldset>
  );
}
