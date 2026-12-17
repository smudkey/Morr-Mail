import { useEffect, useState } from "react";
import { api, bytes, download, Item } from "./data";
import { useApp } from "./ui";

type Archive = {
  id: string;
  name: string;
  state: string;
  issues?: { folder: string; name: string; reason: string }[];
  errors: number;
  skipped: number;
  duplicates: number;
  complete: number;
  total: number;
  folders: { folder: string; count: number }[];
};
function Browse({ x, refresh }: { x: Archive; refresh: () => Promise<void> }) {
  const { run, toast } = useApp();
  const [selected, pick] = useState(x.folders.map((f) => f.folder)),
    [folder, choose] = useState(""),
    [q, search] = useState(""),
    [offset, move] = useState(0);
  const [rows, load] = useState<{ items: Item[]; more: boolean }>();
  const url = "/pst/" + x.id;
  useEffect(() => {
    let active = true;
    const timer = setTimeout(
      () =>
        api(
          url +
            "?" +
            new URLSearchParams({ folder, q, offset: String(offset) }),
        )
          .then((data) => {
            if (active) load(data);
          })
          .catch((e) => toast(String(e))),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [folder, q, offset, x.state]);
  const staged = x.state === "preview";
  return (
    <div className="stack">
      <small>
        {x.total} 封可读 · {x.duplicates} 封重复 · {x.errors} 封失败 · 跳过{" "}
        {x.skipped} 项
      </small>
      {!!x.issues?.length && (
        <details className="kit">
          <summary>异常明细 · 最多显示前 100 项</summary>
          <div className="pickFiles">
            {x.issues.map((row, i) => (
              <div className="line" key={i}>
                <span className="entry">
                  <b>{row.reason}</b>
                  <small>
                    {row.folder} / {row.name}
                  </small>
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
      {!x.complete && (
        <p className="notice">转换工具报告异常，仅列出已恢复的邮件。</p>
      )}
      {staged && (
        <div className="pack stack">
          <b>选择要保留的文件夹</b>
          <div className="deskHits">
            {x.folders.map((f) => (
              <label className="line row wrap" key={f.folder}>
                <input
                  type="checkbox"
                  checked={selected.includes(f.folder)}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...selected, f.folder]
                        : selected.filter((s) => s !== f.folder),
                    )
                  }
                />
                {f.folder} · {f.count} 封
              </label>
            ))}
          </div>
          <button
            className="primary"
            disabled={!selected.length}
            onClick={() => {
              if (
                confirm("将所选目录存为独立档案？其他目录将从临时预览中移除。")
              )
                run(async () => {
                  await api(url + "/confirm", { folders: selected });
                  choose("");
                  move(0);
                  await refresh();
                }, "档案已保存");
            }}
          >
            确认保留所选目录
          </button>
        </div>
      )}
      <div className="row wrap filters">
        <input
          type="search"
          placeholder="查找历史信件"
          value={q}
          onChange={(e) => {
            search(e.target.value);
            move(0);
          }}
        />
        <select
          value={folder}
          onChange={(e) => {
            choose(e.target.value);
            move(0);
          }}
        >
          <option value="">全部文件夹</option>
          {x.folders.map((f) => (
            <option key={f.folder}>{f.folder}</option>
          ))}
        </select>
      </div>
      {rows?.items.map((m) => (
        <details key={m.id}>
          <summary>{m.subject}</summary>
          <small>
            {m.folder} · {m.sender} · {m.date}
          </small>
          <p className="body">{m.excerpt}</p>
          <button
            className="blue"
            onClick={() =>
              run(async () =>
                download(
                  await api(url + "/eml/" + m.id, undefined, "GET", true),
                  "历史邮件.eml",
                ),
              )
            }
          >
            下载完整 EML
          </button>
        </details>
      ))}
      <div className="row wrap">
        {offset > 0 && (
          <button onClick={() => move(offset - 50)}>上一页</button>
        )}
        {rows?.more && (
          <button onClick={() => move(offset + 50)}>下一页</button>
        )}
        <button
          className="end danger"
          onClick={() => {
            if (confirm("移除此批档案及临时数据？不影响原 PST 或其他邮箱。"))
              run(async () => {
                await api(url, undefined, "DELETE");
                await refresh();
              }, "已移除此批档案");
          }}
        >
          {staged ? "取消并清理预览" : "回滚此批档案"}
        </button>
      </div>
    </div>
  );
}

export function History() {
  const { online, toast } = useApp();
  const [data, load] = useState<{
      available: boolean;
      free: number;
      items: Archive[];
    }>(),
    [busy, lock] = useState(false),
    [active, pick] = useState("");
  async function refresh() {
    load(await api("/pst"));
  }
  useEffect(() => {
    if (online) refresh().catch((e) => toast(String(e)));
  }, [online]);
  return (
    <details className="kit">
      <summary>Outlook 历史档案 · PST</summary>
      <div className="stack">
        <small>
          最大 128 MB，临时空间需文件大小的 6 倍另加 64
          MB。预览只提取邮件，日历、联系人、单封大于 25 MB
          等内容跳过。预览会保留到手动清理，已保留的档案可独立检索和回滚。
        </small>
        {data && (
          <small>
            NAS 可用 {bytes(data.free)} ·{" "}
            {data.available
              ? "可预检"
              : "当前服务未安装 readpst，可先转为 MBOX"}
          </small>
        )}
        {data?.available && (
          <label className="btn">
            {busy ? "正在解析…" : "选择 PST 预检"}
            <input
              type="file"
              accept=".pst"
              hidden
              disabled={busy || !online}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                e.target.value = "";
                if (
                  file.size > 128 * 1024 ** 2 ||
                  file.size * 6 + 64 * 1024 ** 2 > data.free
                )
                  return toast("档案过大或空间不足，请拆分");
                const form = new FormData();
                form.append("file", file);
                lock(true);
                try {
                  const item = await api("/pst", form);
                  await refresh();
                  pick(item.id);
                } catch (err) {
                  toast(String(err));
                } finally {
                  lock(false);
                }
              }}
            />
          </label>
        )}
        {data?.items.map((x) => (
          <section key={x.id} className="stack">
            <button
              className="line wrap"
              onClick={() => pick(active === x.id ? "" : x.id)}
            >
              {x.name} · {x.total} 封 ·{" "}
              {x.state === "preview" ? "待确认" : "已归档"}
            </button>
            {active === x.id && (
              <Browse x={x} key={x.state} refresh={refresh} />
            )}
          </section>
        ))}
      </div>
    </details>
  );
}
