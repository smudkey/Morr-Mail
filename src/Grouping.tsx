import { useState } from "react";
import { Item, fmt, tagsOf } from "./data";
import { useApp } from "./ui";
import { pref, remember } from "./Studio";

export function Partitions({
  account,
  value,
  set,
}: {
  account: string;
  value: string;
  set: (x: string) => void;
}) {
  const { d, toast } = useApp();
  const key = "sections:" + d.epoch + ":" + account;
  const [name, type] = useState("");
  const [saved, store] = useState<string[]>(() => pref(key, []));
  const tags = Array.from(
    new Set([
      ...saved,
      ...d.mail
        .filter((m) => !account || m.account === account)
        .flatMap((m) => tagsOf(m.tags)),
    ]),
  ).sort();
  function update(next: string[]) {
    store(next);
    remember(key, next);
  }
  return (
    <details className="kit">
      <summary>标签分区{value ? " · " + value : ""}</summary>
      <small>
        用标签分区，可叠加日期和未读条件。分区只保存在本机，移除分区不会移除标签或原信。
      </small>
      <div className="row wrap">
        <input
          type="text"
          list="tagChoices"
          maxLength={60}
          placeholder="输入或选择标签"
          value={name}
          onChange={(e) => type(e.target.value)}
        />
        <datalist id="tagChoices">
          {tags.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <button
          className="btn"
          disabled={!name.trim()}
          onClick={() => {
            const label = name.trim();
            if (/[,，]/.test(label)) return toast("一次选择一个标签");
            update([...new Set([label, ...saved])].slice(0, 20));
            set(label);
            type("");
          }}
        >
          添加分区
        </button>
      </div>
      <div className="row wrap">
        <button className={value ? "" : "chosen"} onClick={() => set("")}>
          全部标签
        </button>
        {saved.map((t) => (
          <button
            key={t}
            className={value === t ? "on btn" : "btn"}
            onClick={() => set(t)}
          >
            {t}
          </button>
        ))}
        {value && (
          <button
            className="blue"
            onClick={() => {
              update(saved.filter((t) => t !== value));
              set("");
            }}
          >
            移除当前分区
          </button>
        )}
      </div>
    </details>
  );
}

export function Groups({ list, mode }: { list: Item[]; mode: string }) {
  const { d, open, stage } = useApp();
  const key = "ungroup:" + d.epoch;
  const [separate, change] = useState<string[]>(() => pref(key, []));
  const protectedIds = new Set(
    [
      ...d.task.filter((t) => !t.done),
      ...d.draft,
      ...d.event.filter((e) => !e.cancelled),
    ].map((t) => t.source),
  );
  const groups = new Map<string, Item[]>();
  const single: Item[] = [],
    important: Item[] = [];
  for (const m of list) {
    if (
      m.star ||
      m.urgency ||
      m.deadlineText ||
      m.requiresReply ||
      m.priority > 0 ||
      protectedIds.has(m.id)
    ) {
      important.push(m);
      continue;
    }
    const group =
      mode === "sender"
        ? m.address
        : mode === "subject"
          ? m.subject.replace(/^(?:(?:re|fw|fwd|回复|转发)[:：]\s*)+/i, "")
          : tagsOf(m.tags)[0];
    if (!group || separate.includes(m.id)) {
      single.push(m);
      continue;
    }
    const id = m.account + ":" + group.trim().toLowerCase();
    groups.set(id, [...(groups.get(id) || []), m]);
  }
  function split(next: string[]) {
    const ids = next.slice(0, 500);
    remember(key, ids);
    change(ids);
  }
  function item(m: Item) {
    return (
      <button key={m.id} className="line wrap" onClick={() => open("read", m)}>
        <span className="entry">
          <b>{m.subject || "无主题"}</b>
          <small>
            {m.sender} · {fmt(m.date)} {m.deadlineText}
          </small>
          <small>{m.body.slice(0, 100)}</small>
        </span>
      </button>
    );
  }
  const bundles = [...groups].filter(([, members]) => {
    if (members.length === 1) single.push(members[0]);
    return members.length > 1;
  });
  return (
    <div className="stack groups">
      <small>
        按当前页归组，不跨邮箱。项目取第一个标签。星标、重要、需回复、带期限或有关联任务的邮件单列。
      </small>
      {separate.length > 0 && (
        <button className="blue" onClick={() => split([])}>
          恢复自动归组
        </button>
      )}
      {important.length > 0 && (
        <section>
          <b className="warn">单独关注 · {important.length} 封</b>
          {important.map(item)}
        </section>
      )}
      {bundles.map(([key, rows]) => {
        const x = rows[0];
        const title =
          mode === "sender"
            ? x.address
            : mode === "subject"
              ? x.subject
              : tagsOf(x.tags)[0];
        return (
          <details className="kit" key={key}>
            <summary>
              {title} · {rows.length} 封 · {rows.filter((x) => !x.seen).length}{" "}
              封未读
            </summary>
            <small>
              {d.account.find((a) => a.id === x.account)?.address} · 原文节选
            </small>
            <div className="row wrap">
              <button
                className="btn"
                onClick={() => split([...rows.map((x) => x.id), ...separate])}
              >
                解组
              </button>
              <button
                className="blue"
                onClick={() => {
                  if (
                    confirm(
                      "将这 " +
                        rows.length +
                        " 封邮件移至 NAS 归档？单独关注的邮件保留。",
                    )
                  )
                    stage(
                      rows.map((before) => ({
                        before,
                        after: { ...before, box: "archive" },
                      })),
                      "已提交归档",
                    );
                }}
              >
                归档此组
              </button>
            </div>
            {rows.map(item)}
          </details>
        );
      })}
      {single.map(item)}
    </div>
  );
}
