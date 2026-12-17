import { MailboxActions } from "./MailboxActions";
import { DisableMailbox } from "./DisableMailbox";
import { Direct } from "./Direct";
import { useEffect, useState } from "react";
import { api, fmt, Item, localDrafts } from "./data";
import { useApp } from "./ui";
import { ChevronDown, RefreshCw, Pause, Play } from "lucide-react";

const roles: Record<string, string> = {
  inbox: "收件箱",
  sent: "已发送",
  archive: "归档",
  trash: "垃圾箱",
  remoteDraft: "远端草稿",
};
export function AccountStatus({ a, edit }: { a: Item; edit: () => void }) {
  const { d, run, go } = useApp();
  const [mapped, change] = useState<Record<string, string>>(
    a.mapping || { inbox: "INBOX" },
  );
  const [working, set] = useState(false);
  const [count, local] = useState(0);
  useEffect(() => {
    localDrafts().then((all) =>
      local(all.filter((x) => x.account === a.id).length),
    );
  }, [d.asof]);
  useEffect(
    () => change(a.mapping || { inbox: "INBOX" }),
    [JSON.stringify(a.mapping)],
  );
  if (a.id === "local")
    return (
      <div>
        <b>本地邮箱</b> · {a.address}
        <small>仅用于本地试用和 EML 导入，不对外投递。</small>
        <details>
          <summary>本地邮箱索引</summary>
          <AccountHealth a={a} />
        </details>
      </div>
    );
  const drafts = d.draft.filter((x) => x.account === a.id);
  const mapping = Object.fromEntries(
    Object.entries(mapped).filter(([, v]) => v),
  );
  const folders: Item[] = a.catalog || [];
  async function request(action: string) {
    set(true);
    await run(
      () =>
        api("/accounts/" + a.id + (action === "sync" ? "/sync" : "/manage"), {
          action,
          rev: a.rev,
          mapping,
          enabled: !a.push,
        }),
      "操作已提交",
    );
    set(false);
  }
  return (
    <details className="accountPanel">
      <summary>
        <span>
          <b>{a.address}</b>
          <small>
            {a.status}
            {!a.canSend && !a.disabled && !a.reauth ? " · 只能收信" : ""}
          </small>
        </span>
        <ChevronDown />
      </summary>
      <fieldset disabled={working} className="stack">
        <small>
          上次成功：{a.lastSuccess ? fmt(a.lastSuccess) : "暂无记录"} ·
          本机未同步 {count} 份 · NAS 草稿及待发 {drafts.length} 份
        </small>
        <div className="row wrap">
          <button className="btn" onClick={edit}>
            {a.signedOut
              ? "重新登录"
              : a.oauth || a.disabled
                ? "重新授权"
                : "修改接入"}
          </button>
          {!a.disabled && !a.reauth && (
            <>
              <button
                className="btn"
                onClick={() => request(a.paused ? "resume" : "pause")}
              >
                {a.paused ? <Play /> : <Pause />}
                {a.paused ? "恢复收信" : "暂停收信"}
              </button>
              {!a.paused && (
                <button className="btn" onClick={() => request("sync")}>
                  <RefreshCw />
                  同步
                </button>
              )}
            </>
          )}
        </div>
        <MailboxActions a={a} />
        {!a.signedOut && <AccountHealth a={a} />}
        {!a.disabled && !a.reauth && (
          <div className="kit stack">
            <label className="row">
              <input
                type="checkbox"
                checked={!!a.push}
                onChange={() => request("push")}
              />
              实时收信 · IMAP IDLE
            </label>
            <small>
              {a.paused
                ? "收信已暂停"
                : a.streamStatus?.label || "每 3 分钟轮询"}
              {a.streamStatus?.retry
                ? " · 预计 " + fmt(a.streamStatus.retry) + " 后重试"
                : ""}
            </small>
            <small>
              开启后由 NAS
              额外维持一个只读收件箱连接。其他目录及监听中断时仍会轮询。
            </small>
          </div>
        )}
        <Direct a={a} />
        {!a.disabled && folders.length > 0 && (
          <>
            <b>同步目录</b>
            {Object.keys(roles).map((k) => {
              const s = a.stats?.[k];
              const missing =
                mapped[k] && !folders.some((f) => f.wire === mapped[k]);
              const matches = folders.filter((f) => f.role === k);
              return (
                <div key={k}>
                  <label className="row folderChoice">
                    {roles[k]}
                    <select
                      disabled={k === "inbox"}
                      value={mapped[k] || ""}
                      onChange={(e) =>
                        change({ ...mapped, [k]: e.target.value })
                      }
                    >
                      {k !== "inbox" && <option value="">不同步</option>}
                      {missing && (
                        <option value={mapped[k]} disabled>
                          {mapped[k]} · 当前未列出
                        </option>
                      )}
                      {folders.map((f) => (
                        <option
                          key={f.wire}
                          value={f.wire}
                          disabled={
                            mapped[k] !== f.wire &&
                            Object.values(mapped).includes(f.wire)
                          }
                        >
                          {f.label}
                          {folders.filter((x) => x.label === f.label).length > 1
                            ? " · " + f.wire
                            : ""}
                          {f.role === k ? " · 推荐" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {missing ? (
                    <small className="warn">
                      上次映射的目录未列出，请刷新目录或重新选择。
                    </small>
                  ) : !mapped[k] && !matches.length ? (
                    <small>未找到推荐目录，可手动指定或保留不同步。</small>
                  ) : matches.length > 1 ? (
                    <small>有多个推荐目录，请核对完整路径。</small>
                  ) : null}
                  {s?.rebuilt && (
                    <small>服务商目录已重建，按邮件内容核对原有副本。</small>
                  )}
                  {s?.waiting && <small>{s.waiting} · 新信正常检查</small>}
                  {s && (
                    <small>
                      {s.error ||
                        "共 " +
                          s.total +
                          " 封 · 本轮 " +
                          s.fetched +
                          " · 待拉取 " +
                          s.remaining +
                          " · 失败 " +
                          s.failed}
                    </small>
                  )}
                </div>
              );
            })}
            <button className="primary" onClick={() => request("mapping")}>
              保存目录设置
            </button>
          </>
        )}
        <div className="row wrap">
          <button onClick={() => go("邮件", " ")}>前往邮件选择导出</button>
        </div>
        {!a.disabled && (
          <details>
            <summary>高级管理 · 停用邮箱与资料留存</summary>
            <DisableMailbox a={a} />
          </details>
        )}
      </fieldset>
    </details>
  );
}

function AccountHealth({ a }: { a: Item }) {
  const { online, run, toast } = useApp();
  const [busy, lock] = useState(false),
    [result, display] = useState<{
      total: number;
      indexed: number;
      remaining: number;
      failed: number;
      errors: number;
      at: number;
    }>();
  async function check(smtp: boolean, repair = false) {
    lock(true);
    await run(async () => {
      const path = "/accounts/" + a.id;
      if (smtp) {
        const r = await api(path + "/smtp", { rev: a.rev });
        toast(r.smtpStatus);
      } else {
        if (repair) {
          const r = await api(path + "/reindex", {});
          toast("已补齐 " + r.repaired + " 封邮件的索引");
        }
        display(await api(path + "/health"));
      }
    });
    lock(false);
  }
  return (
    <div className="kit stack">
      {a.id !== "local" && (
        <>
          <div>
            <b>收信</b> ·{" "}
            {a.disabled ? "已停用" : a.paused ? "已暂停" : a.status}
            {a.checked && <small>最近同步尝试 {fmt(a.checked)}</small>}
          </div>
          <div>
            <b>发件</b> ·{" "}
            {a.disabled
              ? "已停用"
              : a.reauth
                ? "需要重新授权"
                : a.canSend
                  ? "可发送"
                  : "已暂停"}
            {!a.disabled && !a.reauth && a.smtpChecked && (
              <small>
                {fmt(a.smtpChecked)} · {a.smtpStatus}
              </small>
            )}
          </div>
          {(a.reauth || a.receiveError === "auth" || !a.canSend) &&
            !a.disabled && (
              <small className="warn">
                {a.oauth
                  ? "请检查服务商的 IMAP 与 SMTP 权限，必要时重新授权。"
                  : "请检查邮箱服务是否已开启，授权码更新后用「修改接入」重新保存。"}
              </small>
            )}
        </>
      )}
      <div className="row wrap">
        <button
          className="btn"
          disabled={!online || busy}
          onClick={() => check(false)}
        >
          核对索引与积压
        </button>
        {a.id !== "local" && !a.disabled && !a.reauth && !a.directOwner && (
          <button
            className="btn"
            disabled={!online || busy}
            onClick={() => check(true)}
          >
            验证发件连接
          </button>
        )}
      </div>
      {busy && <small>检查中…</small>}
      {result && (
        <div>
          <b>
            NAS 已索引 {result.indexed} / {result.total} 封
          </b>
          <small>
            待索引 {result.total - result.indexed} 封 · 上次统计待拉取{" "}
            {result.remaining} 封，含失败 {result.failed} 封 · 异常目录{" "}
            {result.errors} 个
          </small>
          <small>核对于 {fmt(result.at)} · 仅统计已同步到 NAS 的邮件</small>
          {result.total > result.indexed && (
            <button
              className="btn"
              disabled={!online || busy}
              onClick={() => check(false, true)}
            >
              补齐缺失索引（每批 100 封）
            </button>
          )}
        </div>
      )}
    </div>
  );
}
