import { useState, useEffect } from "react";
import { delMany } from "./localStore";
import { prefix, bytes } from "./data";
import { mode, Mode, modes, temporary, trim } from "./cache";
import {
  archiveCandidates,
  readReplica,
  pruneArchive,
  restoreSnapshot,
} from "./sync";
import type { Item } from "./data";
import { useApp } from "./ui";

export function CacheSettings() {
  const { d, toast } = useApp();
  const [policy, setPolicy] = useState(mode(prefix));
  const [items, set] = useState<Awaited<ReturnType<typeof temporary>>>([]);
  const [scope, pick] = useState("all"),
    [account, choose] = useState("");
  const [busy, lock] = useState(false);
  const rows = items.filter(
    (x) =>
      (!account || x.account === account) &&
      (scope === "all" ||
        (scope === "archive"
          ? (d.mail.find((m) => m.id === x.mid)?.box || x.box) === "archive"
          : scope === "translate"
            ? x.translation
            : !x.translation)),
  );
  const size = rows.reduce((n, x) => n + x.size, 0);
  async function refresh() {
    try {
      set(await temporary(prefix));
    } catch {
      toast("无法读取本机空间");
    }
  }
  useEffect(() => {
    trim(prefix)
      .then(refresh)
      .catch(() => toast("缓存统计失败"));
  }, []);
  async function switchMode(next: Mode) {
    if (next === policy || busy) return;
    if (
      next === "light" &&
      !confirm("切换轻量模式会清除超过 3 天或超出 8 MB 的旧预览，继续？")
    )
      return;
    lock(true);
    try {
      localStorage.setItem(prefix + "cacheMode", next);
      setPolicy(next);
      await trim(prefix);
      await refresh();
    } catch {
      toast("未能整理预览缓存");
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit">
      <summary>本机缓存 · {modes[policy].name}模式</summary>
      <fieldset className="stack" disabled={busy}>
        <div className="row wrap">
          {(["light", "standard"] as Mode[]).map((k) => (
            <button
              key={k}
              className={k === policy ? "primary" : "btn"}
              onClick={() => switchMode(k)}
            >
              {modes[k].name} · {modes[k].mb} MB
            </button>
          ))}
        </div>
        <small>
          按需缓存 PDF 预览页。保留 {modes[policy].days}{" "}
          天，超出预算优先清除旧预览。固定附件、资料包、草稿、未传完的文件和私人备注不参与清理。
        </small>
        <label>
          清理范围
          <select
            value={scope}
            onChange={(e) => {
              pick(e.target.value);
              if (e.target.value === "translate") choose("");
            }}
          >
            <option value="all">预览和译文</option>
            <option value="archive">归档邮件的预览</option>
            <option value="pages">全部预览</option>
            <option value="translate">仅译文</option>
          </select>
        </label>
        {scope !== "translate" && (
          <label>
            按邮箱筛选预览
            <select value={account} onChange={(e) => choose(e.target.value)}>
              <option value="">全部邮箱</option>
              {d.account.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.address}
                </option>
              ))}
            </select>
          </label>
        )}
        <ArchiveCache />
        <b>
          可清理 {rows.length} 项 · {bytes(size)}
        </b>
        <details>
          <summary>查看影响清单</summary>
          <div className="pickFiles">
            {rows.map((x) => (
              <small key={x.key}>
                {x.name} · {bytes(x.size)}
              </small>
            ))}
          </div>
        </details>
        <button
          className="btn"
          disabled={!rows.length}
          onClick={async () => {
            if (
              !confirm(
                "清理所选 " +
                  rows.length +
                  " 项（约 " +
                  bytes(size) +
                  "）？" +
                  (rows.some((x) => x.translation)
                    ? "重新翻译需再次调用模型。"
                    : "预览可重新加载。"),
              )
            )
              return;
            lock(true);
            try {
              await delMany(rows.map((x) => x.key));
              await refresh();
              toast("已清理所选缓存");
            } catch {
              toast("清理失败");
            } finally {
              lock(false);
            }
          }}
        >
          清理所选缓存
        </button>
      </fieldset>
    </details>
  );
}

function ArchiveCache() {
  const { d, online, queue, publish, toast } = useApp();
  const [rows, list] = useState<Item[]>(),
    [account, pick] = useState(""),
    [busy, lock] = useState(false);
  const omitted = Object.keys(d.omitted || {}).length;
  async function act(mode: string) {
    lock(true);
    try {
      if (mode === "preview")
        list(await archiveCandidates(await readReplica(), account));
      if (
        mode === "remove" &&
        rows &&
        confirm(
          "仅移除本机快照中的 " + rows.length + " 封归档邮件？NAS 原信保留。",
        )
      ) {
        publish(await pruneArchive(account, rows, d.epoch));
        list(undefined);
        toast("已整理本机快照");
      }
      if (mode === "restore") {
        publish(await restoreSnapshot());
        list(undefined);
        toast("已重新载入近期快照");
      }
    } catch (e) {
      list(undefined);
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit">
      <summary>归档邮件快照 · 已移除 {omitted} 封</summary>
      <fieldset className="stack" disabled={busy}>
        <small>
          只清理近期快照里的归档邮件。保留带标签、备注、星标或关联事项的原信，固定档案、资料包和草稿独立保留。NAS
          原信仍可在线搜索。
        </small>
        <select
          aria-label="归档快照邮箱"
          value={account}
          onChange={(e) => {
            pick(e.target.value);
            list(undefined);
          }}
        >
          <option value="">全部邮箱</option>
          {d.account.map((a) => (
            <option key={a.id} value={a.id}>
              {a.address}
            </option>
          ))}
        </select>
        <button className="btn" onClick={() => act("preview")}>
          预览可移除邮件
        </button>
        {rows && (
          <>
            <b>
              可移除 {rows.length} 封 · 约{" "}
              {bytes(rows.length ? new Blob([JSON.stringify(rows)]).size : 0)}
            </b>
            <div className="pickFiles">
              {rows.map((x) => (
                <small key={x.id}>{x.subject}</small>
              ))}
            </div>
            {!!queue.length && <small>请先同步本机修改</small>}
            <button
              className="btn"
              disabled={!rows.length || !!queue.length}
              onClick={() => act("remove")}
            >
              仅清理本机归档快照
            </button>
          </>
        )}
        {!!omitted && (
          <button
            className="blue"
            disabled={!online}
            onClick={() => act("restore")}
          >
            恢复近期快照
          </button>
        )}
      </fieldset>
    </details>
  );
}
