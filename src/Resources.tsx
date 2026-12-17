import { useEffect, useState } from "react";
import { useApp } from "./ui";
import { api, Item } from "./data";

type Snapshot = {
  plan: Item;
  usage: { cpu: number; memory: number; hour: number };
  reason: string;
};
export function Resources() {
  const { online, toast, run } = useApp();
  const [value, set] = useState<Snapshot>(),
    [draft, edit] = useState<Item>(),
    [busy, lock] = useState(false);
  const [expanded, show] = useState(false);
  useEffect(() => {
    if (!online || !expanded) return;
    let live = true;
    api("/resources")
      .then((r) => {
        if (live) {
          set(r);
          edit((m) => m || r.plan);
        }
      })
      .catch(() => {
        if (live) toast("未能加载资源设置");
      });
    return () => {
      live = false;
    };
  }, [online, expanded]);
  function entry(key: string, label: string, min: number, max: number) {
    return (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          value={draft?.[key] ?? ""}
          onChange={(e) =>
            edit({
              ...draft!,
              [key]: e.target.value === "" ? "" : Number(e.target.value),
            })
          }
        />
      </label>
    );
  }
  async function save() {
    lock(true);
    await run(async () => {
      const r = await api("/resources", draft, "PUT");
      set(r);
      edit(r.plan);
    }, "资源设置已保存，下轮同步生效");
    lock(false);
  }
  return (
    <details className="kit" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>NAS 资源与历史回填</summary>
      {!online ? (
        <small>请在连接 NAS 后设置</small>
      ) : value && draft ? (
        <fieldset className="stack" disabled={busy}>
          <b>
            CPU {value.usage.cpu}% · 内存 {value.usage.memory}%
          </b>
          <small>
            {value.reason || "当前允许历史回填"} ·
            新邮件优先，已下载的原件保留。
          </small>
          <label className="row">
            <input
              type="checkbox"
              checked={draft.pause}
              onChange={(e) => edit({ ...draft, pause: e.target.checked })}
            />
            暂停历史回填
          </label>
          <div className="resourceFields">
            {entry("cpu", "CPU 暂停阈值（%）", 10, 100)}
            {entry("memory", "内存暂停阈值（%）", 10, 100)}
            {entry("start", "开始时间（整点）", 0, 23)}
            {entry("end", "结束时间（整点）", 0, 23)}
            {entry("batch", "每目录每轮（封）", 1, 100)}
            {entry("uploadMB", "单个附件上传（MB）", 1, 25)}
          </div>
          <small>
            按北京时间设置，0–23 点，可跨午夜，同一时刻表示全天。阈值
            10–100%，100 表示不限制。在每轮收信前采样，适用于全部邮箱。历史每批
            1–100 封；附件上传上限 1–25 MB。
          </small>
          <div className="row wrap">
            <button className="primary" onClick={save}>
              保存资源设置
            </button>
            <button
              className="btn"
              onClick={() =>
                run(async () => {
                  const r = await api("/resources");
                  set(r);
                  edit(r.plan);
                })
              }
            >
              重新加载
            </button>
          </div>
        </fieldset>
      ) : (
        <small>读取中…</small>
      )}
    </details>
  );
}
