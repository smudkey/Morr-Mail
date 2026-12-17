import {product} from "./platform"
import { createPortal } from "react-dom";
import { useEffect, useRef } from "react";
import { useApp } from "./ui";
import { Item, stamp } from "./data";

const boxes: Record<string, string> = {
  inbox: "收件箱",
  trash: "垃圾箱",
  archive: "归档",
  sent: "已发送",
  remoteDraft: "远端草稿",
};
export function PrintMail({
  letters,
  close,
  start,
  end,
  notes,
}: {
  letters: Item[];
  close: () => void;
  start: string;
  end: string;
  notes: boolean;
}) {
  const { d } = useApp();
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    panel.current?.showModal();
  }, []);
  return createPortal(
    <dialog className="mailPrint" ref={panel} onCancel={close}>
      <div className="printBar">
        <strong>打印预览 · {letters.length} 封</strong>
        <div className="row wrap">
          <button className="primary" onClick={() => window.print()}>
            打印 / 另存为 PDF
          </button>
          <button className="btn" onClick={close}>
            返回归档
          </button>
        </div>
        <small>
          {start} 至 {end} · 每封另起一页，附件只列名称。
          {notes ? "含私人备注。" : ""}在系统打印窗口选择保存为 PDF。
        </small>
      </div>
      {letters.map((m, i) => (
        <article key={m.raw + i}>
          <small>
            {product}　{i + 1} / {letters.length}　·　
            {d.account.find((a) => a.id === m.account)?.address || m.account}
            　·　{boxes[m.box]}
          </small>
          <h2>{m.subject || "无主题"}</h2>
          <div>
            发件人：{m.sender} {m.address}
          </div>
          <div>收件人：{m.to}</div>
          {m.cc && <div>抄送：{m.cc}</div>}
          <div>
            时间：{stamp(m.date).replace("T", " ")} ·{" "}
            {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </div>
          {m.attachments.length > 0 && (
            <div>附件：{m.attachments.join("、")}</div>
          )}
          <p>{m.body || "（无文字正文）"}</p>
          {notes && (
            <aside>
              {m.star ? "星标 · " : ""}
              {m.seen ? "已读" : "未读"} · {m.tags}
              <p>私人备注：{m.note || "无"}</p>
            </aside>
          )}
          <small>原信 SHA-256：{m.raw}</small>
        </article>
      ))}
    </dialog>,
    document.body,
  );
}
