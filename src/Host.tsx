import { useState } from "react";
import { api, download, Item, displayRange } from "./data";
import { useApp } from "./ui";

export function CalendarFile({ event: e }: { event: Item }) {
  const { run, online } = useApp();
  return (
    <button
      className="btn"
      disabled={!online}
      onClick={() =>
        run(async () =>
          download(
            await api("/events/" + e.id + "/ics", undefined, "GET", true),
            "日程.ics",
          ),
        )
      }
    >
      导出单场 ICS
    </button>
  );
}
export function OrganizeInvite({
  event: e,
  expanded = false,
}: {
  event: Item;
  expanded?: boolean;
}) {
  const { d, online, run, open } = useApp();
  const [account, select] = useState(e.hostAccount || "local"),
    [to, type] = useState(e.guests?.join(", ") || ""),
    [track, tracking] = useState(false),
    [preview, set] = useState<any>(),
    [busy, lock] = useState(false);
  const a = d.account.find((x) => x.id === account);
  const old = d.event.find((x) => x.id === e.id)?.rev !== e.rev;
  const pending = d.deliveries.some(
    (x) => x.rsvp === e.id && ["hold", "sending", "unknown"].includes(x.state),
  );
  async function request(method: string, confirmed = false) {
    if (
      confirmed &&
      !confirm(
        (account === "local" ? "仅本地演练。" : "将通知全部列出的参会人。") +
          "提交后10秒内可撤销，确认继续？",
      )
    )
      return;
    lock(true);
    await run(async () => {
      const result = await api("/events/" + e.id + "/organize", {
        account,
        to,
        method,
        follow: track && method === "REQUEST",
        rev: e.rev,
        preview,
        confirmed,
      });
      if (confirmed) open("out");
      else set(result);
    });
    lock(false);
  }
  return (
    <details className="kit" open={expanded || undefined}>
      <summary>组织会议与日历文件</summary>
      {expanded && (
        <p>
          {e.title} · {displayRange(e)}
        </p>
      )}
      <fieldset className="stack" disabled={!online || busy || old}>
        <small>
          按已保存的日程发送，仅针对本场。未保存的编辑不会写入邀请。
          {old ? "日程已变化，请重新打开。" : ""}
        </small>
        <CalendarFile event={e} />
        {pending ? (
          <button className="btn" onClick={() => open("out")}>
            查看待处理通知
          </button>
        ) : (
          <>
            <label>
              组织者
              <select
                value={account}
                disabled={!!e.hostAccount}
                onChange={(ev) => {
                  select(ev.target.value);
                  set(undefined);
                }}
              >
                {d.account
                  .filter((x) => x.canSend)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.address}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              参会人
              <input
                disabled={!!e.guests?.length}
                placeholder="多个邮箱用逗号分隔"
                value={to}
                onChange={(ev) => {
                  type(ev.target.value);
                  set(undefined);
                }}
              />
            </label>
            {!e.guests?.length && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={track}
                  onChange={(ev) => {
                    tracking(ev.target.checked);
                    set(undefined);
                  }}
                />
                邀请投递成功后跟进参会人回复（24 小时）
              </label>
            )}
            <div className="row wrap">
              <button
                className="btn"
                disabled={!to.trim()}
                onClick={() => request("REQUEST")}
              >
                {e.guests?.length ? "预览变更通知" : "预览邀请"}
              </button>
              {!!e.guests?.length && (
                <button className="danger" onClick={() => request("CANCEL")}>
                  预览取消通知
                </button>
              )}
            </div>

            {preview && (
              <section className="pack stack">
                <b>{displayRange(e)}</b>
                <small>
                  来自 {a?.address} · 发给 {preview.to} · 第{" "}
                  {preview.hostSeq + 1} 版
                </small>
                <p className="body">{preview.body}</p>
                <small>
                  附标准日历文件。
                  {account === "local"
                    ? "仅本地演练，不向外部发送。"
                    : "外部参与者可看到收件人列表。"}
                  {preview.hostMethod === "CANCEL"
                    ? "接受取消通知后，此日程将从日历移除。"
                    : ""}
                </small>
                <button
                  className="primary"
                  onClick={() => request(preview.hostMethod, true)}
                >
                  确认提交会议通知
                </button>
              </section>
            )}
          </>
        )}
      </fieldset>
    </details>
  );
}
