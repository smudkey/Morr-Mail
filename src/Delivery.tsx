import { useState } from "react";
import { api, Item, fmt } from "./data";
import { useApp } from "./ui";

type Receipt = { address: string; accepted: boolean; code: number };
function reason(r: Receipt) {
  if (r.accepted) return "已接受";
  if (r.code >= 400 && r.code < 500) return r.code + " · 临时拒收，可稍后重试";
  if (r.code >= 500 && r.code < 600)
    return r.code + " · 永久拒收，请核对地址、内容或发件权限";
  return "未接受，请核实";
}
export function ReceiptList({ row }: { row: Item }) {
  const { d, open } = useApp();
  const entries: Receipt[] = JSON.parse(row.recipients || "[]");
  const draft =
    row.state === "failed" &&
    d.draft.find((x) => x.id === row.draft && !x.locked);
  return (
    <>
      {entries.length > 0 && (
        <details className="receiptRows" open={row.state !== "accepted"}>
          <summary>
            投递明细 · 已接受 {entries.filter((x) => x.accepted).length}/
            {entries.length}
          </summary>
          {entries.map((x) => (
            <div key={x.address} className="row wrap">
              <span>{x.address}</span>
              <small className={x.accepted ? "good" : "warn"}>
                {reason(x)}
              </small>
            </div>
          ))}
        </details>
      )}
      {draft && (
        <button className="btn" onClick={() => open("compose", draft)}>
          修改恢复的草稿
        </button>
      )}
    </>
  );
}

export function VerifyDelivery({ row }: { row: Item }) {
  const { d, online, run, open, toast } = useApp();
  const [busy, lock] = useState(false);
  const a = d.account.find((x) => x.id === row.account);
  const evidence = row.evidence ? JSON.parse(row.evidence) : null;
  return (
    <div className="stack deliveryCheck">
      <div className="idCheck">
        <small>核对 Message-ID</small>
        <code>{row.messageId}</code>
        {row.messageId && (
          <button
            className="blue"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(row.messageId);
                toast("已复制邮件编号");
              } catch {
                prompt("请手动复制邮件编号", row.messageId);
              }
            }}
          >
            复制编号
          </button>
        )}
      </div>
      {evidence && (
        <div className="notice">
          {fmt(evidence.at)} ·{" "}
          {evidence.found
            ? "已匹配同一发件人和编号的已发副本。请确认后关闭，副本无法证明每个地址都收到。"
            : "暂未查到副本。服务商可能延迟保存，请核实后再处理。"}
          {evidence.mail && (
            <button
              className="blue"
              onClick={() =>
                run(async () =>
                  open(
                    "read",
                    d.mail.find((m) => m.id === evidence.mail) ||
                      (await api("/mail/" + evidence.mail)),
                  ),
                )
              }
            >
              查看已发副本
            </button>
          )}
        </div>
      )}
      {!evidence?.found &&
        (a?.mapping?.sent && !a.paused && !a.disabled ? (
          <button
            className="btn"
            disabled={!online || busy}
            onClick={async () => {
              lock(true);
              await run(() => api("/send-intents/" + row.id + "/verify", {}));
              lock(false);
            }}
          >
            {busy ? "正在核对…" : "核对服务商已发送"}
          </button>
        ) : (
          <small>
            在邮箱设置中启用已发送目录并恢复收信，或在服务商处手动核对。
          </small>
        ))}
    </div>
  );
}

type Target = { address: string; replies: { id: string; date: number }[] };
export function Replies({ task }: { task: Item }) {
  const { d, run, open } = useApp();
  const tracked: Target[] = task.tracking || [];
  if (!tracked.length) return null;
  const replied = tracked.filter((x) => x.replies.length);
  return (
    <details className="receiptRows">
      <summary>
        已回复 {replied.length}/{tracked.length} 人 ·{" "}
        {tracked.length - replied.length} 人未回复
      </summary>
      {tracked.map((x) => (
        <div className="row wrap" key={x.address}>
          <span>{x.address}</span>
          {x.replies.length ? (
            x.replies.map((r) => (
              <button
                key={r.id}
                className="blue"
                onClick={() =>
                  run(async () =>
                    open(
                      "read",
                      d.mail.find((m) => m.id === r.id) ||
                        (await api("/mail/" + r.id)),
                    ),
                  )
                }
              >
                {fmt(r.date)} · 查看回复
              </button>
            ))
          ) : (
            <small>等待回复</small>
          )}
        </div>
      ))}
      <small>
        按原信引用和地址匹配，保留每人最近 10
        次回复。自动回复不计入，完成状态由你确认。
      </small>
    </details>
  );
}
