import { useState } from "react";
import { ListChecks, Sparkles } from "lucide-react";
import { Data, Item, api, modelConsent, routeFor, fresh } from "./data";
import { useApp } from "./ui";

function replyTo(d: Data, m: Item) {
  const own = new Set(
    d.account
      .flatMap((a) => [a.address, a.alias, a.replyAddress])
      .filter(Boolean)
      .map((s) => s.toLowerCase()),
  );
  const list: string[] = m.replyTo?.length ? m.replyTo : [m.address];
  return [
    ...new Set(
      list
        .filter(Boolean)
        .map((s) => s.toLowerCase())
        .filter((x) => !own.has(x)),
    ),
  ].join(", ");
}

export function ReviewButton({
  list,
  local,
  selected = false,
}: {
  list: Item[];
  local: Item[];
  selected?: boolean;
}) {
  const { d, online, open, queue } = useApp();
  const drafts = new Set([...d.draft, ...local].map((x) => x.source));
  const available = list.filter(
    (m) =>
      ["inbox", "archive"].includes(m.box) &&
      !drafts.has(m.id) &&
      d.account.some((a) => a.id === m.account && !a.disabled && a.canSend) &&
      replyTo(d, m) &&
      !queue.some((op) => op.id === m.id),
  );
  if (!online || !list.length) return null;
  if (selected && (list.length > 10 || list.length !== available.length))
    return (
      <small>
        集中审稿限 1–10 封可回复、已同步且无草稿的收件箱或归档邮件。
      </small>
    );
  if (!available.length) return null;
  const rows = available
    .slice(0, 10)
    .map((m) => ({ m, to: replyTo(d, m), checked: true, text: "", error: "" }));
  return (
    <button
      className="btn"
      onClick={() =>
        open("batchReplies", fresh("batchReplies", { rows, cursor: d.cursor }))
      }
    >
      <ListChecks />
      集中审稿 · {rows.length}
    </button>
  );
}
type Row = {
  m: Item;
  to: string;
  checked: boolean;
  text: string;
  error: string;
};
export function ReplyQueue({ obj }: { obj: Item }) {
  const { d, online, run, close, toast, refresh, queue } = useApp();
  const [rows, set] = useState<Row[]>(obj.rows);
  const [busy, lock] = useState("");
  const change = (row: Row, patch: Partial<Row>) =>
    set((prev) =>
      prev.map((x) => (x.m.id === row.m.id ? { ...x, ...patch } : x)),
    );
  const chosen = rows.filter((x) => x.checked);
  const stale = (m: Item) =>
    d.draft.some((x) => x.source === m.id) ||
    d.mail.some((x) => x.id === m.id && x.rev !== m.rev) ||
    queue.some((op) => op.id === m.id);
  const jobs = chosen.flatMap((row) => {
    const m = row.m,
      account = d.account.find((x) => x.id === m.account),
      route = routeFor(d, m.account, "reply");
    if (!account || !route || row.text.trim() || stale(m)) return [];
    return [
      { row, account, consent: modelConsent(d, account, "reply", route) },
    ];
  });
  async function generate() {
    if (
      !confirm(
        "仅将以下邮件的标题与正文交给对应模型拟回复，不含附件。已有内容保留。\n" +
          jobs
            .map((j) => j.row.m.subject + " → " + j.consent.destination)
            .join("\n"),
      )
    )
      return;
    try {
      for (const { row, account, consent } of jobs) {
        const m = row.m;
        lock("正在拟稿 · " + m.subject);
        try {
          const result = await api("/agent", {
            id: m.id,
            rev: m.rev,
            action: "reply",
            identity: account.address,
            ...consent.fields,
            policyRev: account.policyRev || 0,
            attachments: [],
          });
          change(row, { text: result.text, error: "" });
        } catch (e) {
          change(row, { error: String(e) });
        }
      }
      await refresh();
    } finally {
      lock("");
    }
  }
  async function save() {
    if (chosen.some((x) => stale(x.m) || !x.text.trim()))
      return toast("请填写正文或取消勾选有问题的邮件");
    lock("正在保存");
    const ok = await run(
      () =>
        api("/drafts/replies", {
          cursor: obj.cursor,
          items: chosen.map(({ m, text, to }) => ({
            source: m.id,
            rev: m.rev,
            body: text,
            to,
          })),
        }),
      "已保存 " + chosen.length + " 封草稿",
    );
    lock("");
    if (ok) {
      const left = rows.filter((x) => !x.checked);
      if (left.length) set(left);
      else close();
    }
  }

  return (
    <fieldset
      className="stack replyQueue"
      disabled={!!busy}
      data-unsaved={!!busy || rows.some((x) => x.text.trim())}
    >
      <p>逐封核对原信和回复对象。只保存勾选的草稿，不会发送。</p>
      {online && jobs.length > 0 && (
        <button className="btn" onClick={generate}>
          <Sparkles />为 {jobs.length} 封空白回复拟稿
        </button>
      )}
      {rows.map((x) => (
        <section className="kit stack" key={x.m.id}>
          <label className="row">
            <input
              type="checkbox"
              checked={x.checked}
              onChange={(e) => change(x, { checked: e.target.checked })}
            />
            <b>{x.m.subject}</b>
          </label>
          <small>
            {d.account.find((a) => a.id === x.m.account)?.address} → {x.to}
          </small>
          <details>
            <summary>核对原信 · {x.m.sender}</summary>
            <p className="body">{x.m.body}</p>
          </details>
          {x.error && <p className="warn">{x.error}</p>}
          {stale(x.m) && (
            <p className="warn">此邮件有更新或已存在草稿，请先取消勾选。</p>
          )}
          <textarea
            rows={4}
            aria-label={"回复 " + x.m.sender}
            placeholder="输入回复正文"
            value={x.text}
            onChange={(e) => change(x, { text: e.target.value })}
          />
        </section>
      ))}
      <button
        className="primary"
        disabled={!online || !chosen.length}
        onClick={save}
      >
        {busy || "保存勾选的 " + chosen.length + " 封草稿"}
      </button>
    </fieldset>
  );
}
