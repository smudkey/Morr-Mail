import { useState, useMemo } from "react";
import { api, fmt, day, shiftDay, fresh, Item } from "./data";
import { useApp, Empty } from "./ui";

function isBill(m: Item) {
  return /账单|还款|续费|扣款|应缴|缴费|账期|billing|renewal|payment (?:received|due)/i.test(
    m.tags + " " + m.subject + " " + m.preview,
  );
}
export function SenderOptions({ source: x }: { source: Item }) {
  const { d, online, save, open, toast } = useApp();
  const [options, show] = useState<{
    sourceId: string;
    url?: string;
    address?: string;
    subject?: string;
    body?: string;
  }>();
  const choices: Item[] = x.mails;
  const [picked, pick] = useState("");
  const source =
    choices.find((m) => m.id === picked) ||
    choices.find((m) => m.mailingList && !isBill(m)) ||
    choices.find((m) => !isBill(m)) ||
    choices[0];
  const mute = d.rule.find(
    (r) =>
      r.effect === "mute" &&
      r.exactSender &&
      r.account === x.account &&
      r.sender.toLowerCase() === x.address.toLowerCase() &&
      !r.phrase,
  );
  async function check() {
    try {
      const headers: [string, string][] = await api(
        "/mail/" + source.id + "/headers",
      );
      const links = headers
        .filter(([k]) => k.toLowerCase() === "list-unsubscribe")
        .flatMap(([, v]) =>
          Array.from(v.matchAll(/<([^<>\s]+)>/g), (m) => m[1]),
        );
      const methods: {
        url?: string;
        address?: string;
        subject?: string;
        body?: string;
      } = {};
      for (const value of links) {
        try {
          const u = new URL(value);
          if (
            u.protocol === "https:" &&
            !u.username &&
            !u.password &&
            !methods.url
          )
            methods.url = u.href;
          if (
            u.protocol === "mailto:" &&
            !methods.address &&
            /^[\w.+-]+@[\w.-]+\.[A-Za-z]+$/.test(u.pathname)
          ) {
            methods.address = u.pathname;
            methods.subject = (u.searchParams.get("subject") || "Unsubscribe")
              .replace(/[\r\n]/g, " ")
              .slice(0, 200);
            methods.body = (u.searchParams.get("body") || "Unsubscribe").slice(
              0,
              500,
            );
          }
        } catch {}
      }
      show({ ...methods, sourceId: source.id });
    } catch {
      toast("无法核对原信邮件头");
    }
  }
  return (
    <div className="stack">
      <label>
        退订依据
        <select
          aria-label="退订依据"
          value={source.id}
          onChange={(e) => {
            pick(e.target.value);
            show(undefined);
          }}
        >
          {choices.map((m) => (
            <option key={m.id} value={m.id}>
              {fmt(m.date)} · {m.subject}
            </option>
          ))}
        </select>
      </label>
      <div className="row wrap">
        <button
          className="btn"
          disabled={!online || !x.address}
          onClick={() => {
            if (
              !mute?.enabled &&
              !confirm(
                "仅将此邮箱收到的该地址后续普通来信降为低优先级？不会向对方发送请求。",
              )
            )
              return;
            save(
              mute
                ? { ...mute, enabled: !mute.enabled }
                : fresh("rule", {
                    account: x.account,
                    sender: x.address,
                    title: "静音：" + x.name,
                    phrase: "",
                    exactSender: true,
                    effect: "mute",
                    enabled: true,
                  }),
              mute?.enabled ? "已恢复后续来信提示" : "已静音该来源",
            );
          }}
        >
          {mute?.enabled ? "解除静音" : "静音新信"}
        </button>
        <button className="blue" disabled={!online} onClick={check}>
          查看退订方式
        </button>
      </div>
      {options && options.sourceId === source.id && (
        <div className="notice">
          {options.url && (
            <button
              className="blue"
              onClick={() => {
                if (
                  confirm(
                    "将打开 " +
                      new URL(options.url!).hostname +
                      " 的外部退订链接，访问可能立即取消订阅。继续？",
                  )
                )
                  window.open(options.url, "_blank", "noopener,noreferrer");
              }}
            >
              前往 {new URL(options.url).hostname} 退订 ↗
            </button>
          )}
          {options.address && (
            <button
              onClick={() =>
                open(
                  "compose",
                  fresh("draft", {
                    account: x.account,
                    to: options.address,
                    subject: options.subject,
                    body: options.body,
                    files: [],
                  }),
                )
              }
            >
              起草退订邮件 · {options.address}
            </button>
          )}
          {!options.url &&
            !options.address &&
            "所选邮件未提供可用的标准退订地址，可换一封核对或先静音。"}
        </div>
      )}
    </div>
  );
}
function excerpt(m: Item) {
  return m.preview
    .split(
      /\r?\n(?:-- |退订|取消订阅|unsubscribe|manage preferences|如果您不想)/i,
    )[0]
    .replace(/^.{0,32}(?:查看网页版|view in browser)\s*/i, "")
    .trim();
}
function similar(a: Item, b: Item) {
  if (
    a.account !== b.account ||
    a.address.toLowerCase() !== b.address.toLowerCase()
  )
    return false;
  const normalize = (s: string) =>
    s.toLowerCase().replace(/https?:\/\/\S+|\s+/g, "");
  const x = normalize(excerpt(a)),
    y = normalize(excerpt(b));
  if (!x || !y) return false;
  if (x === y) return a.subject === b.subject || x.length >= 60;
  if (x.length < 60 || y.length < 60) return false;
  const parts = (s: string) =>
    new Set(Array.from({ length: s.length - 3 }, (_, i) => s.slice(i, i + 4)));
  const l = parts(x),
    r = parts(y);
  let hits = 0;
  for (const value of l) if (r.has(value)) hits++;
  return hits / (l.size + r.size - hits) >= 0.85;
}
export function Digest({
  rows,
  showBills,
}: {
  rows: Item[];
  showBills: () => void;
}) {
  const { d, now, online, open, save, run, toast } = useApp();
  const [view, pick] = useState("所有文章"),
    [limit, more] = useState(12);
  const today = +new Date(day(now) + "T00:00");
  const messages = useMemo(
    () => rows.flatMap((r) => r.mails).sort((a, b) => b.date - a.date),
    [rows],
  );
  const bill = isBill;
  const bills = messages.filter(bill);
  const articles = useMemo(() => {
    const result: Item[][] = [];
    const bySender = new Map<string, Item[][]>();
    for (const m of messages) {
      if (bill(m)) continue;
      if (
        (view === "已收藏" && !m.star) ||
        (view === "稍后读" && !(m.snooze > now))
      )
        continue;
      if (
        (view === "今日精选" || view === "本周精选") &&
        (m.date > now ||
          m.date <
            (view === "今日精选"
              ? today
              : shiftDay(today, -((new Date(today).getDay() + 6) % 7))))
      )
        continue;
      const key = m.account + ":" + m.address.toLowerCase();
      const pool = bySender.get(key) || [];
      const duplicate = pool.find((group) => similar(group[0], m));
      if (duplicate) duplicate.push(m);
      else {
        const group = [m];
        result.push(group);
        pool.push(group);
        bySender.set(key, pool);
      }
    }
    if (view.includes("精选"))
      result.sort(
        ([a], [b]) =>
          Number(!!b.star) - Number(!!a.star) ||
          Number(!!a.seen) - Number(!!b.seen) ||
          b.date - a.date,
      );
    return result;
  }, [messages, view, today, Math.floor(now / 60000)]);
  async function change(m: Item, patch: object) {
    try {
      const source =
        d.mail.find((x) => x.id === m.id) || (await api("/mail/" + m.id));
      if (source.rev !== m.rev) return toast("邮件已更新，请刷新后重试");
      await save({ ...source, ...patch }, undefined, source);
    } catch {
      toast("请联网后重试");
    }
  }
  const read = (m: Item) =>
    run(async () =>
      open(
        "read",
        d.mail.find((x) => x.id === m.id) || (await api("/mail/" + m.id)),
      ),
    );
  return (
    <div className="stack">
      <div className="tabs wrap">
        {[
          "所有文章",
          "今日精选",
          "本周精选",
          "已收藏",
          "稍后读",
          "管理来源",
        ].map((s) => (
          <button
            key={s}
            className={s === view ? "on" : ""}
            onClick={() => {
              pick(s);
              more(12);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      {bills.length > 0 && (
        <button className="notice" onClick={showBills}>
          另有 {bills.length} 封账单或扣款通知，前往核对 ›
        </button>
      )}
      <small>
        {online ? "最多 150 个来源，每个来源最近 20 封" : "仅本机快照"} ·
        精选优先收藏和未读，近似正文仅合并展示。
      </small>
      {view === "管理来源"
        ? rows.map((x) => (
            <details key={x.account + x.address} className="kit">
              <summary>
                {x.name} · 近 30 天 {x.last30} 封 · 已读 {x.seen30} 封
              </summary>
              <small>
                {x.address} →{" "}
                {d.account.find((a) => a.id === x.account)?.address}
              </small>
              <SenderOptions source={x} />
            </details>
          ))
        : articles.slice(0, limit).map((group) => {
            const m = group[0];
            return (
              <article className="lifeCard" key={m.id}>
                <small>
                  {m.sender} · {fmt(m.date)}
                </small>
                <button className="entry" onClick={() => read(m)}>
                  <b>{m.subject}</b>
                </button>
                <p className="digestText">{excerpt(m).slice(0, 250)}</p>
                <div className="row wrap">
                  <button
                    className="blue"
                    onClick={() => change(m, { star: !m.star })}
                  >
                    {m.star ? "取消收藏" : "收藏"}
                  </button>
                  <button
                    className="blue"
                    onClick={() =>
                      change(m, { snooze: m.snooze > now ? 0 : now + 3600000 })
                    }
                  >
                    {m.snooze > now ? "取消稍后" : "稍后 1 小时"}
                  </button>
                  <button className="btn end" onClick={() => read(m)}>
                    阅读原文
                  </button>
                </div>
                {group.length > 1 && (
                  <details>
                    <summary>相似来信 · {group.length} 封</summary>
                    {group.map((x) => (
                      <button
                        key={x.id}
                        className="line wrap"
                        onClick={() => read(x)}
                      >
                        {fmt(x.date)} · {x.subject}
                      </button>
                    ))}
                  </details>
                )}
              </article>
            );
          })}
      {view !== "管理来源" && articles.length > limit && (
        <button onClick={() => more(limit + 12)}>更多文章</button>
      )}
      {(!rows.length || (view !== "管理来源" && !articles.length)) && (
        <Empty>暂无符合条件的订阅</Empty>
      )}
    </div>
  );
}
