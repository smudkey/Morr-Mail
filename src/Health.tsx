import { useState } from "react";
import {
  Data,
  Item,
  api,
  fmt,
  actions,
  modelLabel,
  hasAssistant,
} from "./data";
import { useApp } from "./ui";

export function connection(d: Data, online: boolean) {
  if (!online) return navigator.onLine ? "NAS 暂不可达" : "设备离线";
  const accounts = d.account.filter(
    (a) => a.id !== "local" && !a.paused && !a.disabled,
  );
  const clouds = d.model.filter((m) => m.id.startsWith("cloudModel"));
  const used = (m: Item) =>
    d.account.some(
      (a) =>
        !a.disabled &&
        (Object.values(a.routes || {}).includes(m.id) ||
          Object.keys(actions).some((k) => a.backups?.[k]?.slot === m.id)),
    );
  if (
    clouds.some((cloud) => cloud.health?.issue === "network" && used(cloud)) ||
    accounts.some((a) => a.receiveError === "network")
  )
    return "外部连接异常";
  if (
    accounts.some(
      (a) => a.receiveError || a.reauth || a.status?.includes("同步异常"),
    )
  )
    return "邮箱异常";
  if (d.model.some((m) => used(m) && m.health?.issue)) return "模型异常";
  if (d.model.some((m) => used(m) && m.used >= m.limit)) return "模型受限";
  return "";
}

export function Health() {
  const { d, online, run, open, refresh } = useApp();
  const [busy, lock] = useState("");
  const state = connection(d, online);
  async function probe(m: Item) {
    lock(m.id);
    const ok = await run(
      () => api("/models/" + m.id + "/recheck", { rev: m.rev }),
      "连接正常，请回到原信手动发起任务",
    );
    if (!ok) await refresh();
    lock("");
  }
  return (
    <>
      {online && state && (
        <div className="notice">
          {state} ·{" "}
          {state === "外部连接异常"
            ? "NAS 可用，请检查邮箱或云端服务网络。"
            : ""}
          已同步邮件、手动写信和日程仍可使用。
        </div>
      )}
      {d.model.length > 0 && (
        <section className="kit stack">
          <b>
            {hasAssistant(d, online) ? "模型任务" : "信息工作台"} · 连接状态
          </b>
          {d.model.map((m) => {
            const uses = d.account
              .filter((a) => !a.disabled)
              .flatMap((a) =>
                Object.keys(actions)
                  .filter(
                    (k) =>
                      a.routes?.[k] === m.id || a.backups?.[k]?.slot === m.id,
                  )
                  .map(
                    (k) =>
                      a.address +
                      " · " +
                      actions[k] +
                      (a.backups?.[k]?.slot === m.id ? "（备选）" : ""),
                  ),
              );
            return (
              <div key={m.id}>
                <div className="row wrap">
                  <b>{modelLabel(m)}</b>
                  <button
                    className="blue end"
                    disabled={!online || !!busy}
                    onClick={() => probe(m)}
                  >
                    {busy === m.id ? "正在复测…" : "复测连接"}
                  </button>
                </div>
                <small>
                  {!online
                    ? "待联网"
                    : m.health?.issue
                      ? m.health.detail
                      : m.limit === 0
                        ? "已暂停"
                        : m.used >= m.limit
                          ? "今日已达上限"
                          : "上次验证通过"}{" "}
                  · {fmt(m.health?.checked || m.verifiedAt)}
                </small>
                <small>{uses.join("、") || "未分配任务"}</small>
                {!!m.health?.retry && m.limit > 0 && (
                  <small>计划复测 {fmt(m.health.retry)}</small>
                )}
              </div>
            );
          })}
          <small>
            复测仅使用合成文字。恢复后请回到原信手动重试，系统不会自动切换服务或发送邮件。
          </small>
          <button className="blue" onClick={() => open("settings")}>
            管理连接与授权
          </button>
        </section>
      )}
    </>
  );
}
