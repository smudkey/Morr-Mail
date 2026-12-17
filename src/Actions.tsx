import { schedule } from "./CommandTime";
import { useEffect, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  History,
  Undo2,
  Download,
  FileText,
  Check,
  RefreshCw,
  Search,
  ReceiptText,
  CalendarDays,
  TriangleAlert,
} from "lucide-react";
import {
  api,
  Item,
  active,
  day,
  shiftDay,
  fmt,
  displayRange,
  fresh,
  download,
} from "./data";
import { useApp, Empty } from "./ui";
import { Invoices } from "./Invoices";

type Intent =
  | "archive"
  | "history"
  | "invoices"
  | "reply"
  | "lookup"
  | "meetings"
  | "waiting";
const periodOptions = [
  "全部时间",
  "今天",
  "昨天",
  "明天",
  "本周",
  "上周",
  "下周",
  "本月",
  "上月",
  "今年",
  "去年",
];
function bounds(period: string, t: number) {
  const today = +new Date(day(t) + "T00:00");
  const dt = new Date(today),
    year = dt.getFullYear(),
    month = dt.getMonth();
  if (period.endsWith("天")) {
    const start = shiftDay(
      today,
      period === "明天" ? 1 : period === "昨天" ? -1 : 0,
    );
    return { after: start, before: shiftDay(start, 1) };
  }
  if (period.endsWith("周")) {
    const start = shiftDay(
      today,
      (-(dt.getDay() + 6) % 7) +
        (period === "上周" ? -7 : period === "下周" ? 7 : 0),
    );
    return { after: start, before: shiftDay(start, 7) };
  }
  if (period.endsWith("月")) {
    const n = month - (period === "上月" ? 1 : 0);
    return { after: +new Date(year, n, 1), before: +new Date(year, n + 1, 1) };
  }
  if (period.endsWith("年")) {
    const y = year - (period === "去年" ? 1 : 0);
    return { after: +new Date(y, 0, 1), before: +new Date(y + 1, 0, 1) };
  }
  return { after: 0, before: 0 };
}
function number(s: string) {
  return /^\d+$/.test(s) ? Number(s) : "零一二三四五六七八九十".indexOf(s);
}
export function parse(text: string, now: number) {
  const raw = text
    .trim()
    .replace(/[。？?！!]+$/, "")
    .replace(/^(请)?(帮我|给我|请帮忙|麻烦)?\s*/, "");
  const period = periodOptions.find((s) => raw.includes(s)) || "全部时间";
  const rest = raw.replace(period, "").trim();
  const base = { text, period };
  if (/归档记录|撤销归档|操作历史/.test(rest))
    return fresh("agent", { ...base, intent: "history" });
  if (
    /归档/.test(rest) &&
    !/^(?:查|找|搜|看)/.test(rest) &&
    /订阅|简报|newsletter/i.test(rest) &&
    !/(不要|取消|别|禁止)/.test(rest)
  )
    return fresh("agent", { ...base, intent: "archive" });
  if (/发票|报销|票据/.test(rest) && /整理|汇总|统计|报销单|核对|算/.test(rest))
    return fresh("agent", { ...base, intent: "invoices" });
  if (/^(回复|答复|回信给|给.+回信)/.test(rest))
    return fresh("agent", {
      ...base,
      intent: "reply",
      sender: rest
        .replace(/^(回复|答复|回信给|给)\s*/, "")
        .replace(/的?(邮件|回信)$/, "")
        .trim(),
    });
  if (
    /会议|日程|安排/.test(rest) &&
    /哪些|有什么|还有|查看|查询|多少|列出|我的|会议列表/.test(rest)
  )
    return fresh("agent", {
      ...base,
      intent: "meetings",
      period: period === "全部时间" ? "今天" : period,
    });
  const later = rest.match(/(\d{1,3}|[一二三四五六七八九十])天后/);
  if (later && /没回|没收到|未回|没答/.test(rest))
    return fresh("agent", {
      ...base,
      intent: "waiting",
      due: shiftDay(now, number(later[1])),
    });
  const suggestion = schedule(raw, now);
  if (suggestion) return suggestion;
  const terms = rest
    .replace(/^(查找|搜索|找出|找|查询|查看)\s*/, "")
    .replace(/^的/, "")
    .trim();
  const ext =
    terms.match(/\b(pdf|docx?|xlsx?|jpe?g|png|csv|zip)\b/i)?.[1] ||
    terms.match(/(pdf|docx?|xlsx?|csv|zip)$/i)?.[1] ||
    "";
  const sender = terms.match(
    /^(?:来自)?(.{1,40}?)(?:发来|发给我|给我|给|发送)?的(.+)$/,
  );
  return fresh("agent", {
    ...base,
    intent: "lookup",
    sender: sender?.[1] || "",
    ext: ext.toLowerCase(),
    keywords: (sender?.[2] || terms)
      .replace(ext, "")
      .replace(/邮件|附件/g, "")
      .trim(),
  });
}

export function Agent({ obj }: { obj: Item }) {
  const { d, now, online, open } = useApp();
  const [period, choose] = useState(obj.period),
    [account, filter] = useState("");
  const intent: Intent = obj.intent;
  const range = bounds(period, now);
  const options = { account, ...range };
  const events = active(d).filter(
    (e) =>
      e.end > Math.max(range.after, period === "今天" ? now : 0) &&
      (!range.before || e.start < range.before),
  );
  return (
    <div className="stack agent">
      <div className="row wrap">
        <b>{obj.text}</b>
        {intent === "archive" && (
          <button
            className="blue end"
            onClick={() => open("agent", parse("归档记录", now))}
          >
            <History />
            归档记录
          </button>
        )}
      </div>
      {intent !== "history" && (
        <div className="row">
          <select
            aria-label="时间范围"
            value={period}
            onChange={(e) => choose(e.target.value)}
          >
            {periodOptions.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          {intent !== "meetings" && (
            <select
              aria-label="邮箱范围"
              value={account}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">全部邮箱</option>
              {d.account.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.address}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {intent === "waiting" ? (
        <Waiting due={obj.due} filters={options} />
      ) : intent === "meetings" ? (
        events.length ? (
          events.map((e) => (
            <button
              className="line"
              key={e.id}
              onClick={() => open("event", e)}
            >
              <CalendarDays />
              <span>
                <b>{e.title}</b>
                <small>
                  {displayRange(e)} · {e.place}
                </small>
              </span>
            </button>
          ))
        ) : (
          <Empty>这段时间没有待参加的会议</Empty>
        )
      ) : !online && intent !== "lookup" && intent !== "reply" ? (
        <Empty>请连接 NAS 后重试。已缓存的邮件可从「邮件」页离线查找。</Empty>
      ) : (
        <section className="stack" key={period + account}>
          {intent === "invoices" ? (
            <Invoices filters={options} />
          ) : intent === "history" ? (
            <PlansHistory plan={obj.plan} />
          ) : intent === "archive" ? (
            <ArchivePlan filters={options} />
          ) : (
            <Lookup obj={obj} filters={options} />
          )}
        </section>
      )}
    </div>
  );
}
export type Scope = { account: string; after: number; before: number };
type Entry = {
  id: string;
  sender: string;
  address: string;
  subject: string;
  account: string;
  date: number;
  evidence?: string;
  reason?: string;
  outcome?: string;
};
function Target({ m }: { m: Entry }) {
  return (
    <span className="entry">
      <b>{m.subject}</b>
      <small>
        {m.sender} · {fmt(m.date)}
      </small>
      {(m.outcome || m.evidence || m.reason) && (
        <small>{m.outcome || m.evidence || m.reason}</small>
      )}
    </span>
  );
}

function Waiting({ due, filters }: { due: number; filters: Scope }) {
  const { d, open } = useApp();
  const sent = d.mail.filter(
    (m) =>
      m.box === "sent" &&
      (!filters.account || m.account === filters.account) &&
      (!filters.after || m.date >= filters.after) &&
      (!filters.before || m.date < filters.before),
  );
  return (
    <>
      <p>
        选择已发邮件，预览 {fmt(due)} 的跟进提醒。收到回复后需手动核对完成状态。
      </p>
      {sent.length ? (
        sent.map((m) => (
          <button
            className="line"
            key={m.id}
            onClick={() =>
              open(
                "task",
                fresh("task", {
                  title: "等回复：" + m.subject,
                  lane: "waiting",
                  due,
                  done: false,
                  source: m.id,
                }),
              )
            }
          >
            <span className="entry">
              <b>{m.subject}</b>
              <small>
                {m.to} · {fmt(m.date)}
              </small>
            </span>
            <ArrowUpRight />
          </button>
        ))
      ) : (
        <Empty>已载入的邮件中没有符合条件的已发邮件</Empty>
      )}
    </>
  );
}
function Lookup({ obj, filters }: { obj: Item; filters: Scope }) {
  const { run, open, compose, d, online } = useApp();
  const [search, edit] = useState({
    sender: obj.sender || "",
    senderAddress: "",
    keywords: obj.keywords || "",
    ext: obj.ext || "",
  });
  const [result, set] = useState<{
      items: Entry[];
      more: boolean;
      people: { name: string; address: string }[];
      morePeople: boolean;
    }>(),
    [error, fail] = useState("");
  useEffect(() => {
    let alive = true;
    set(undefined);
    fail("");
    if (!online) {
      const ext = search.ext.trim().toLowerCase().replace(/^\./, ""),
        sender = search.sender.trim().toLowerCase();
      const keywords: string[] = search.keywords
        .toLowerCase()
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const hits = d.mail.filter(
        (m) =>
          ["inbox", "archive"].includes(m.box) &&
          (!filters.account || m.account === filters.account) &&
          m.date >= filters.after &&
          (!filters.before || m.date < filters.before) &&
          (!search.senderAddress ||
            m.address.toLowerCase() === search.senderAddress.toLowerCase()) &&
          (m.sender + " " + m.address).toLowerCase().includes(sender) &&
          (!ext ||
            m.files.some((f: { name: string }) =>
              f.name.toLowerCase().endsWith("." + ext),
            )) &&
          keywords.every((t) =>
            [
              m.subject,
              m.body,
              m.address,
              m.sender,
              m.note,
              m.summary,
              ...m.files.map((f: { name: string }) => f.name),
            ]
              .join(" ")
              .toLowerCase()
              .includes(t),
          ),
      );
      const people = [
        ...new Map(
          hits.map((m) => [
            m.address.toLowerCase(),
            { name: m.sender, address: m.address },
          ]),
        ).values(),
      ];
      set({
        items: hits.slice(0, 100).map((m) => ({
          id: m.id,
          account: m.account,
          subject: m.subject,
          sender: m.sender,
          date: m.date,
          address: m.address,
          evidence: m.body.slice(0, 90),
        })),
        more: hits.length > 100,
        people:
          sender && !search.senderAddress && people.length > 1
            ? people.slice(0, 30)
            : [],
        morePeople: people.length > 30,
      });
      return;
    }
    const timer = setTimeout(
      () =>
        api("/agent/lookup", { ...filters, ...search })
          .then((r) => {
            if (alive) set(r);
          })
          .catch((e) => {
            if (alive) fail(String(e));
          }),
      180,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, online, d.cursor]);
  return (
    <>
      <div className="row wrap">
        <label>
          发件人
          <input
            type="search"
            value={search.sender}
            onChange={(e) =>
              edit({ ...search, sender: e.target.value, senderAddress: "" })
            }
          />
        </label>
        <label>
          关键词
          <input
            type="search"
            value={search.keywords}
            onChange={(e) => edit({ ...search, keywords: e.target.value })}
          />
        </label>
        <label>
          附件类型
          <input
            type="search"
            value={search.ext}
            placeholder="不限"
            onChange={(e) => edit({ ...search, ext: e.target.value })}
          />
        </label>
      </div>
      <small>
        {obj.intent === "reply"
          ? "选择原信，核对地址后编辑回复。不会自动发送。"
          : "查找收件箱和归档邮件，保留原始位置。"}
      </small>
      {!online && (
        <small>
          本机查询 · {d.mail.length}{" "}
          封快照内按时间、地址、关键词及附件类型筛选，联网后会补搜 NAS。
        </small>
      )}
      {search.senderAddress && (
        <button
          className="blue"
          onClick={() => edit({ ...search, senderAddress: "" })}
        >
          已选 {search.senderAddress} · 重新选择
        </button>
      )}
      {error ? (
        <p className="warn">{error}</p>
      ) : !result ? (
        <Empty>正在查找…</Empty>
      ) : result.people?.length ? (
        <div className="kit stack">
          <b>匹配到多个发件地址，请先选择</b>
          {result.morePeople && (
            <small>仅显示最近 30 个地址，请缩小范围。</small>
          )}
          {result.people.map((person) => (
            <button
              key={person.address}
              className="line wrap"
              onClick={() => edit({ ...search, senderAddress: person.address })}
            >
              <b>{person.name}</b>
              {person.address}
            </button>
          ))}
        </div>
      ) : !result.items.length ? (
        <Empty>没有匹配邮件，请调整筛选条件。</Empty>
      ) : (
        <>
          <small>
            {result.more
              ? "仅展示最近 100 封，请缩小范围"
              : "找到 " + result.items.length + " 封"}
          </small>
          {result.items.map((m) => (
            <div key={m.id} className="line">
              <div className="entry">
                <Target m={m} />
                <small>
                  {m.address} →{" "}
                  {d.account.find((x) => x.id === m.account)?.address}
                </small>
              </div>
              <button
                className="blue end"
                onClick={() =>
                  run(async () =>
                    open(
                      "read",
                      d.mail.find((x) => x.id === m.id) ||
                        (await api("/mail/" + m.id)),
                    ),
                  )
                }
              >
                原信
                <ArrowUpRight />
              </button>
              {obj.intent === "reply" && (
                <button
                  className="btn"
                  onClick={() =>
                    run(async () =>
                      compose(
                        d.mail.find((x) => x.id === m.id) ||
                          (await api("/mail/" + m.id)),
                      ),
                    )
                  }
                >
                  写回复
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </>
  );
}
type Plan = {
  id: string;
  digest: string;
  matched: number;
  expires: number;
  targets: Entry[];
  excluded: Entry[];
  more: boolean;
};
type Execution = {
  id: string;
  items: Entry[];
  undone: boolean;
  at: number;
  until?: number;
  manual?: boolean;
};
function Receipt({ initial }: { initial: Execution }) {
  const { run, now, queue } = useApp();
  const [result, set] = useState(initial);
  const skipped = result.items.filter((x) => x.outcome === "已变化，跳过");
  const pending = queue.some((op) => result.items.some((x) => x.id === op.id));
  const expired = !!result.until && result.until <= now;
  return (
    <section className="stack pack">
      <div className="row wrap">
        <b>
          {result.undone
            ? "已处理撤销"
            : "已归档 " + result.items.length + " 封"}
        </b>
        <small>{fmt(result.at)}</small>
        {!result.undone && !expired && (
          <button
            disabled={pending}
            className="end btn"
            onClick={() => {
              if (
                confirm(
                  "将未变动的邮件恢复到归档前的目录？之后修改过的邮件会跳过。",
                )
              )
                run(
                  async () =>
                    set(await api("/agent/plans/" + result.id + "/undo", {})),
                  "撤销已处理",
                );
            }}
          >
            <Undo2 />
            撤销归档
          </button>
        )}
      </div>
      <small>
        {result.manual ? "手动归档" : "订阅邮件 · 确认归档"} ·{" "}
        {result.items.length} 封
        {!result.undone &&
          result.until &&
          (expired ? " · 已过撤销期限" : " · 可撤销至 " + fmt(result.until))}
      </small>
      {!result.undone && pending && (
        <small>相关邮件有待同步修改，请先处理同步队列。</small>
      )}
      {skipped.length > 0 && (
        <details open className="notice">
          <summary>发生冲突，已跳过 {skipped.length} 封</summary>
          {skipped.map((m) => (
            <div key={m.id} className="line">
              <Target m={m} />
            </div>
          ))}
        </details>
      )}
      <details open={result.undone}>
        <summary>
          {result.undone
            ? "已恢复 " + (result.items.length - skipped.length) + " 封"
            : "处理明细"}
        </summary>
        {result.items
          .filter((x) => !skipped.includes(x))
          .map((m) => (
            <div key={m.id} className="line">
              <Target m={m} />
            </div>
          ))}
      </details>
    </section>
  );
}
function PlansHistory({ plan }: { plan?: string }) {
  const [history, load] = useState<Execution[]>(),
    [error, fail] = useState("");
  useEffect(() => {
    api("/agent/history" + (plan ? "?plan=" + encodeURIComponent(plan) : ""))
      .then(load)
      .catch((e) => fail(String(e)));
  }, [plan]);
  return error ? (
    <p>{error}</p>
  ) : history?.length ? (
    <>
      {history.map((r) => (
        <Receipt key={r.id} initial={r} />
      ))}
    </>
  ) : (
    <Empty>{history ? "还没有归档记录" : "加载中…"}</Empty>
  );
}
function ArchivePlan({ filters }: { filters: Scope }) {
  const { close, run, now, queue } = useApp();
  const [plan, preview] = useState<Plan>(),
    [selected, pick] = useState<string[]>([]),
    [result, save] = useState<Execution>(),
    [error, fail] = useState(""),
    [round, retry] = useState(0),
    [busy, lock] = useState(false);
  useEffect(() => {
    let alive = true;
    preview(undefined);
    fail("");
    api("/agent/plans", { ...filters, action: "archive_subscriptions" })
      .then((p: Plan) => {
        if (alive) {
          preview(p);
          pick(p.targets.map((m) => m.id));
        }
      })
      .catch((e) => {
        if (alive) fail(String(e));
      });
    return () => {
      alive = false;
    };
  }, [round]);
  async function apply() {
    if (!plan || busy) return;
    lock(true);
    await run(async () => {
      try {
        save(
          await api("/agent/plans/" + plan.id + "/confirm", {
            approve: true,
            digest: plan.digest,
            selected,
          }),
        );
      } catch (e) {
        fail(String(e));
        throw e;
      }
    });
    lock(false);
  }

  if (result)
    return (
      <>
        <Receipt initial={result} />
        <button
          className="btn"
          onClick={() => {
            save(undefined);
            retry(round + 1);
          }}
        >
          继续预览剩余邮件
        </button>
      </>
    );
  if (!plan && !error) return <Empty>正在检查订阅邮件…</Empty>;
  return (
    <>
      {error && <p className="warn">{error}</p>}
      {plan && (
        <>
          <div className="pack stack">
            <b>
              匹配 {plan.matched} 封 · 本批选中 {selected.length} 封
            </b>
            <small>
              仅移动 NAS 副本，原邮箱不变。预览有效期 5 分钟，每批最多 200 封。
              {plan.more ? "还有后续批次。" : ""}
            </small>
          </div>
          {plan.excluded.length > 0 && (
            <details>
              <summary>
                排除原因 · {plan.excluded.length} 封
                {plan.excluded.length === 200 ? "（仅列前 200 封）" : ""}
              </summary>
              {plan.excluded.map((m) => (
                <div key={m.id} className="line">
                  <Target m={m} />
                </div>
              ))}
            </details>
          )}
          <div className="batchItems">
            {plan.targets.map((m) => (
              <label key={m.id} className="line row">
                <input
                  type="checkbox"
                  checked={selected.includes(m.id)}
                  disabled={busy}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...selected, m.id]
                        : selected.filter((id) => id !== m.id),
                    )
                  }
                />
                <Target m={m} />
              </label>
            ))}
          </div>
          {queue.length > 0 && (
            <small className="warn">请先同步本机修改，再重新预览。</small>
          )}
          {now >= plan.expires && <small className="warn">预览已过期。</small>}
        </>
      )}
      <div className="row wrap">
        <button
          className="btn"
          onClick={() => retry(round + 1)}
          disabled={busy}
        >
          <RefreshCw />
          重新预览
        </button>
        <button
          onClick={() => {
            if (plan)
              api("/agent/plans/" + plan.id + "/cancel", {}).catch(() => {});
            close();
          }}
          disabled={busy}
        >
          取消
        </button>
        <button
          className="primary end"
          disabled={
            !plan ||
            !selected.length ||
            !!error ||
            busy ||
            now >= plan.expires ||
            !!queue.length
          }
          onClick={apply}
        >
          <Archive />
          确认归档 {selected.length} 封
        </button>
      </div>
    </>
  );
}
