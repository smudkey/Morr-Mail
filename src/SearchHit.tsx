import { memo } from "react";
import { Item, FileRef } from "./data";

export const SearchHit = memo(function SearchHit({
  mail: m,
  term,
  source,
}: {
  mail: Item;
  term: string;
  source: string;
}) {
  const phrase = term.toLowerCase();
  const fields = [
    ["主题", m.subject],
    ["发件人", m.sender],
    ["发件地址", m.address],
    ["收件人", m.to],
    ["附件", m.files.map((x: FileRef) => x.name).join(" ")],
    ["标签", m.tags],
    ["分类", m.category],
    ["备注", m.note],
    ["摘要", m.summary],
    ["正文", m.body],
  ];
  const matches = fields.flatMap(([label, raw]) => {
    const text = String(raw || "");
    const offset = text.toLowerCase().indexOf(phrase);
    if (offset < 0) return [];
    const end = offset + term.length;
    return [
      <small key={label} className="hitExcerpt">
        {label} · {offset > 18 ? "…" : ""}
        {text.slice(Math.max(0, offset - 18), offset)}
        <mark>{text.slice(offset, end)}</mark>
        {text.slice(end, end + 50)}
        {text.length > end + 50 ? "…" : ""}
      </small>,
    ];
  });
  return (
    <>
      <small className="hitSource">{source}</small>
      {matches.length ? (
        matches.slice(0, 2)
      ) : (
        <small>索引命中 · 请查看邮件详情</small>
      )}
    </>
  );
});
