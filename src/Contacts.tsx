import { useState, useMemo } from "react";
import { Item, fresh, tagsOf, fmt, FileRef } from "./data";
import { useApp, Empty } from "./ui";

type Person = {
  id: string;
  account: string;
  name: string;
  addresses: string[];
  profile?: Item;
  messages: Item[];
};
function index(people: Item[], mail: Item[]) {
  const groups = new Map<string, Person>();
  const directory = new Map<string, Person>();
  for (const p of people) {
    const g = {
      id: p.id,
      account: p.account,
      profile: p,
      name: "",
      addresses: p.addresses,
      messages: [],
    };
    groups.set(p.id, g);
    for (const addr of p.addresses) directory.set(p.account + ":" + addr, g);
  }
  for (const m of mail) {
    if (!["inbox", "archive", "sent"].includes(m.box)) continue;
    const sent = m.box === "sent";
    for (const address of sent
      ? [...(m.toList || []), ...(m.ccList || [])]
      : [m.address]) {
      if (!address) continue;
      const addr = address.toLowerCase(),
        id = m.account + ":" + addr;
      const g: Person = directory.get(id) ||
        groups.get(id) || {
          id,
          account: m.account,
          name: "",
          addresses: [addr],
          messages: [],
        };
      if (!sent && !g.name) g.name = m.sender;
      if (g.messages.at(-1)?.id !== m.id) g.messages.push(m);
      groups.set(g.id, g);
    }
  }
  return [...groups.values()].sort(
    (a, b) => (b.messages[0]?.date || 0) - (a.messages[0]?.date || 0),
  );
}

export function Contacts({ account, q }: { account: string; q: string }) {
  const { d } = useApp();
  const [size, more] = useState(15);
  const all = useMemo(
    () => index(d.profile || [], d.mail),
    [d.mail, d.profile],
  );
  const people = all.filter(
    (p) =>
      (!account || account === p.account) &&
      [
        p.name,
        ...p.addresses,
        p.profile?.company,
        p.profile?.project,
        ...p.messages.flatMap((m) => [m.subject, m.tags]),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  return (
    <div className="stack">
      <small>
        按邮箱和地址区分 · 近期 {d.mail.length}{" "}
        封的收发记录。合并仅影响档案展示。
      </small>
      {people.slice(0, size).map((p) => (
        <Profile key={p.id + ":" + p.profile?.rev} person={p} all={all} />
      ))}
      {people.length > size && (
        <button className="blue" onClick={() => more(size + 15)}>
          查看更多
        </button>
      )}
      {!people.length && <Empty>暂无匹配联系人</Empty>}
    </div>
  );
}

function Profile({ person: p, all }: { person: Person; all: Person[] }) {
  const { d, online, open, save } = useApp();
  const [company, org] = useState<string>(p.profile?.company || ""),
    [project, edit] = useState<string>(p.profile?.project || ""),
    [other, pick] = useState("");
  const account = d.account.find((x) => x.id === p.account);
  const ids = new Set(p.messages.map((x) => x.id));
  const tasks = d.task.filter((t) => ids.has(t.source) && !t.done);
  const projects = [...new Set(p.messages.flatMap((m) => tagsOf(m.tags)))];
  const decisions = d.minutes.filter((note) =>
    d.event.some((e) => e.id === note.eventId && ids.has(e.source)),
  );
  const files = p.messages.flatMap((m) =>
    m.files.map((file: FileRef) => ({ m, file })),
  );
  const suggestions = all.filter(
    (x) => x.account === p.account && x.id !== p.id && !x.profile,
  );
  function sync(addresses: string[]) {
    const doc = p.profile || fresh("profile", { account: p.account });
    save({ ...doc, company, project, addresses }, "档案已更新");
  }
  return (
    <details className="kit contactFile">
      <summary>
        {p.name || p.addresses[0]} ·{" "}
        {p.profile?.company || p.addresses[0].split("@")[1]} ·{" "}
        {p.messages.length} 封
      </summary>
      <small>所属邮箱 · {account?.address}</small>
      {p.addresses.map((address) => (
        <div key={address} className="line wrap">
          <button
            className="blue"
            onClick={() =>
              open(
                "compose",
                fresh("draft", {
                  account: p.account,
                  to: address,
                  body: "",
                  subject: "",
                  files: [],
                  signature: account?.signature || "",
                }),
              )
            }
          >
            {address}
          </button>
          {p.addresses.length > 1 && (
            <button
              disabled={!online}
              className="end"
              onClick={() => sync(p.addresses.filter((x) => x !== address))}
            >
              拆分此地址
            </button>
          )}
        </div>
      ))}
      {!!projects.length && <small>关联标签 · {projects.join("、")}</small>}
      <fieldset className="stack" disabled={!online}>
        <label>
          公司
          <input
            maxLength={120}
            value={company}
            onChange={(e) => org(e.target.value)}
          />
        </label>
        <label>
          项目
          <input
            maxLength={120}
            value={project}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        <button className="btn" onClick={() => sync(p.addresses)}>
          保存档案
        </button>
        {!!suggestions.length && (
          <div className="row">
            <select
              aria-label="合并地址"
              value={other}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">选择同邮箱的其他地址</option>
              {suggestions.map((x) => (
                <option key={x.id} value={x.addresses[0]}>
                  {x.addresses[0]}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={!other}
              onClick={() => {
                if (confirm("合并 " + other + " 的往来记录？可随时拆分。"))
                  sync([...p.addresses, other]);
              }}
            >
              合并
            </button>
          </div>
        )}
      </fieldset>
      <h4>未决事项 · {tasks.length}</h4>
      {tasks.map((t) => (
        <button key={t.id} className="line" onClick={() => open("task", t)}>
          {t.title} · {fmt(t.due)}
        </button>
      ))}
      {decisions.map((n) => (
        <button
          className="line"
          key={n.id}
          onClick={() =>
            open(
              "brief",
              d.event.find((e) => e.id === n.eventId),
            )
          }
        >
          会议决定 · {n.title} · {n.body.slice(0, 120)}
        </button>
      ))}
      <details>
        <summary>相关附件 · {files.length}</summary>
        {files.map(({ m, file }, i) => (
          <button
            key={i}
            className="line"
            onClick={() => open("attachment", { ...m, file })}
          >
            {file.name} · {m.subject}
          </button>
        ))}
      </details>
      {p.messages.map((m) => (
        <button
          key={m.id}
          className="line wrap"
          onClick={() => open("read", m)}
        >
          <span className="entry">
            <b>{m.subject}</b>
            <small>
              {m.box === "sent" ? "寄出" : "收到"} · {fmt(m.date)}
            </small>
          </span>
        </button>
      ))}
    </details>
  );
}
