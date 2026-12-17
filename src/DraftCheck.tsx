import { useState, useEffect } from "react";
import { api, Item, FileRef, bytes } from "./data";
import { useApp } from "./ui";

export function questionsOf(m?: Item) {
  const body = String(m?.body || "").split(
    /\r?\n(?:On .{1,160}wrote:|[-—]+ ?原始邮件|-- \r?\n|From: )/i,
  )[0];
  return Array.from(body.matchAll(/[^。！!？?\n]+[？?]/g))
    .filter((x) => !x[0].trimStart().startsWith(">"))
    .slice(0, 20)
    .map((x) => {
      const pos = x.index!;
      return {
        text: x[0],
        before: body.slice(Math.max(0, pos - 80), pos),
        after: body.slice(pos + x[0].length, pos + x[0].length + 80),
      };
    });
}
export function pendingQuestion(m: Item, i: number) {
  return !m.questions?.includes(i) && !m.skippedQuestions?.[i]?.trim();
}
export function ReplyChecks({
  draft: m,
  source,
  change,
}: {
  draft: Item;
  source: Item;
  change: (p: object) => void;
}) {
  const rows = questionsOf(source);
  const [skip, select] = useState<number>();
  const notes: number[] = m.questions || [];
  if (!rows.length) return null;
  return (
    <details className="kit replyChecks">
      <summary>
        逐项答复 · 尚有 {rows.filter((_, i) => pendingQuestion(m, i)).length}{" "}
        项待核对
      </summary>
      <small>按原信问句整理，标记和略过原因只保存在草稿内。</small>
      {rows.map((x, i) => {
        const reasons = { ...m.skippedQuestions };
        const reason = reasons[i];
        return (
          <section className="checkLine" key={i}>
            <label className="row">
              <input
                type="checkbox"
                checked={notes.includes(i)}
                onChange={(e) => {
                  delete reasons[i];
                  select(undefined);
                  change({
                    questions: e.target.checked
                      ? [...notes, i]
                      : notes.filter((n) => n !== i),
                    skippedQuestions: reasons,
                  });
                }}
              />
              <span>
                {i + 1}. {x.text}
              </span>
            </label>
            <div className="row wrap">
              <details className="evidence">
                <summary>定位原文</summary>
                <small>
                  {source.subject} · {source.address || source.sender}
                </small>
                <p className="body">
                  {x.before}
                  <mark>{x.text}</mark>
                  {x.after}
                </p>
              </details>
              {!notes.includes(i) && (
                <button
                  className="blue end"
                  onClick={() => {
                    if (reason !== undefined || skip === i) {
                      delete reasons[i];
                      change({ skippedQuestions: reasons });
                      select(undefined);
                    } else select(i);
                  }}
                >
                  {reason !== undefined || skip === i ? "取消略过" : "略过"}
                </button>
              )}
            </div>
            {(skip === i || reason !== undefined) && (
              <input
                aria-label={"第" + (i + 1) + "项略过原因"}
                placeholder="填写原因后不再提示"
                maxLength={240}
                value={reason || ""}
                onChange={(e) =>
                  change({
                    skippedQuestions: { ...reasons, [i]: e.target.value },
                  })
                }
              />
            )}
          </section>
        );
      })}
    </details>
  );
}

type Preview = { text: string; html?: string; size?: number; notice?: string };
export function DraftPreview({ m }: { m: Item }) {
  const { online } = useApp();
  const [preview, set] = useState<Preview>(),
    [busy, lock] = useState(false),
    [plain, mode] = useState(false);
  const files: FileRef[] = m.files;
  const input = JSON.stringify({
    to: m.to || "",
    cc: m.cc || "",
    bcc: m.bcc || "",
    subject: m.subject || "",
    signature: m.signature || "",
    body: m.body || "",
    rich: m.rich,
    source: m.source,
    account: m.account,
    senderAlias: m.senderAlias,
    files: files.map(({ hash, name, originId }) => ({ hash, name, originId })),
  });
  useEffect(() => {
    set(undefined);
    mode(false);
  }, [input, online]);
  const [requested, remember] = useState("");
  async function inspect() {
    if (preview) {
      set(undefined);
      return;
    }
    remember(input);
    lock(true);
    try {
      const text =
        (m.body || "") + (m.signature ? "\n\n-- \n" + m.signature : "");
      if (!online) {
        set({
          text,
          notice: "离线时可预览纯文本，联网后可查看排版与编码大小。",
        });
        return;
      }
      set(await api("/drafts/preview", JSON.parse(input)));
    } catch (e) {
      set({ text: m.body, notice: String(e) });
    } finally {
      lock(false);
    }
  }
  return (
    <div className="stack">
      <div className="row wrap">
        <button className="btn" disabled={busy} onClick={inspect}>
          {busy
            ? "核算中…"
            : preview && requested === input
              ? "收起预览"
              : "预览邮件与大小"}
        </button>
        <small>
          附件 {files.length} 个 ·{" "}
          {bytes(files.reduce((n, f) => n + f.size, 0))}
        </small>
      </div>
      {preview && requested === input && (
        <section className="kit stack mailProof">
          <div className="row wrap">
            <b>{m.subject || "无主题"}</b>
            {preview.html && (
              <button className="blue end" onClick={() => mode(!plain)}>
                {plain ? "看排版" : "看纯文本"}
              </button>
            )}
          </div>
          <small>
            收件人：{m.to || "未填写"}
            {m.cc ? " · 抄送：" + m.cc : ""}
          </small>
          {preview.html && !plain ? (
            <iframe sandbox="" title="邮件排版预览" srcDoc={preview.html} />
          ) : (
            <p className="body">{preview.text}</p>
          )}
          {preview.size != null && (
            <small>
              本次 MIME 编码后 {preview.size.toLocaleString()} 字节 ·{" "}
              {bytes(preview.size)}
            </small>
          )}
          {preview.notice && <small className="warn">{preview.notice}</small>}
        </section>
      )}
    </div>
  );
}
