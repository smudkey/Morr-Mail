import { Evidence, Findings } from "./Evidence";
import { Digest } from "./Digest";
import { Contacts } from "./Contacts";
import { LifePanel } from "./Life";
import { useState, useEffect, useMemo } from "react";
import {
  modelConsent,
  routeFor,
  api,
  fmt,
  Item,
  fresh,
  download,
} from "./data";
import { useApp, Empty } from "./ui";

export function Information({ obj }: { obj?: Item }) {
  const { d, run, open, save, online, toast } = useApp();
  const [tab, set] = useState<string>(obj?.tab || "订阅"),
    [focus, focusOn] = useState<string>(obj?.focus || ""),
    [q, search] = useState(""),
    [account, filter] = useState<string>(obj?.account || ""),
    [rows, load] = useState<any[]>([]),
    [busy, lock] = useState(false);
  type Turn = { question: string; answer: string };
  const [turns, history] = useState<Turn[]>([]),
    [timeline, order] = useState<any[]>([]),
    [changes, differ] = useState<string[]>([]);
  const [findings, show] = useState<Findings>({});
  const [selected, pick] = useState<Item[]>([]),
    [question, ask] = useState("哪些事情需要我处理？"),
    [answer, respond] = useState(""),
    [evidence, cite] = useState<any[]>([]);
  useEffect(() => {
    let alive = true;
    if (!online) return;
    const timer = setTimeout(
      () =>
        api("/center?" + new URLSearchParams({ tab, q, account }))
          .then((x) => {
            if (alive) load(x);
          })
          .catch((e) => toast(String(e))),
      180,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [tab, q, account, d.asof, online]);
  const cached = useMemo(() => {
    const grouped = new Map<string, any>();
    for (const m of d.mail) {
      if (
        !["inbox", "archive"].includes(m.box) ||
        (account && m.account !== account) ||
        (tab !== "全部" && tab !== "联系人" && !m.category?.includes(tab)) ||
        ![m.sender, m.address, m.subject, m.body]
          .join(" ")
          .toLowerCase()
          .includes(q.toLowerCase())
      )
        continue;
      const key = m.account + ":" + m.address.toLowerCase();
      const x = grouped.get(key) || {
        account: m.account,
        address: m.address,
        name: m.sender,
        last30: 0,
        seen30: 0,
        mails: [],
        count: 0,
        unread: 0,
      };
      x.count++;
      if (!m.seen) x.unread++;
      if (Date.now() - m.date <= 30 * 86400000) {
        x.last30++;
        if (m.seen) x.seen30++;
      }
      if (x.mails.length < 20)
        x.mails.push({
          ...m,
          tags: m.category,
          preview: m.body.slice(0, 800),
          fileCount: m.files.length,
        });
      grouped.set(key, x);
    }
    return [...grouped.values()];
  }, [d.mail, tab, q, account]);
  const sources = online ? rows : cached;
  const life = ["行程", "账单", "订单"].includes(tab);
  const a = d.account.find((x) => x.id === selected[0]?.account);
  const cfg = a && routeFor(d, a.id, "summary");
  const allowed = cfg;
  const canAsk = online && rows.some((x) => routeFor(d, x.account, "summary"));
  useEffect(() => {
    respond("");
    cite([]);
    history([]);
    order([]);
    differ([]);
  }, [selected, cfg?.id, cfg?.rev, a?.policyRev]);
  async function analyze() {
    if (!a || !cfg || !allowed) {
      toast("请先为此账号授权摘要模型");
      return;
    }
    if (
      !confirm(
        "将问题及所选 " +
          selected.length +
          " 封邮件的标题与正文节选发送至 " +
          modelConsent(d, a, "summary", cfg).destination +
          "？不含附件或备注。" +
          (turns.length
            ? "同时发送最近 " +
              Math.min(3, turns.length) +
              " 轮问答节选，作为追问背景。"
            : ""),
      )
    )
      return;
    lock(true);
    await run(async () => {
      const result = await api("/agent", {
        action: "summary",
        structured: true,
        question,
        prior: turns.slice(-3).map((t) => ({
          question: t.question,
          answer: t.answer.slice(0, 1000),
        })),
        sources: selected.slice(1).map((x) => ({ id: x.id, rev: x.rev })),
        id: selected[0].id,
        rev: selected[0].rev,
        ...modelConsent(d, a, "summary", cfg).fields,
        policyRev: a.policyRev || 0,
      });
      history((old) => [...old, { question, answer: result.text }].slice(-10));
      show(result);
      order(result.timeline || []);
      differ(result.changed || []);
      respond(result.text);
      cite(result.evidence || []);
    });
    lock(false);
  }
  return (
    <div className="stack">
      <div className="tabs wrap">
        {["订阅", "行程", "账单", "订单", "票据", "联系人", "全部"].map((t) => (
          <button
            key={t}
            className={t === tab ? "on" : ""}
            onClick={() => {
              if (t === tab) return;
              focusOn("");
              set(t);
              load([]);
              pick([]);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="row wrap filters">
        <input
          type="search"
          value={q}
          placeholder="查找联系人、主题、正文"
          onChange={(e) => {
            focusOn("");
            search(e.target.value);
          }}
        />
        <select
          value={account}
          onChange={(e) => {
            focusOn("");
            filter(e.target.value);
            load([]);
            pick([]);
          }}
        >
          <option value="">全部邮箱</option>
          {d.account.map((x) => (
            <option key={x.id} value={x.id}>
              {x.address}
            </option>
          ))}
        </select>
      </div>
      {life && (
        <LifePanel
          key={tab + account}
          tab={tab}
          account={account}
          q={q}
          focus={focus}
          clear={() => focusOn("")}
        />
      )}
      {tab === "订阅" && (
        <Digest
          rows={sources}
          showBills={() => {
            set("账单");
            load([]);
            pick([]);
            search("");
          }}
        />
      )}
      {tab === "联系人" && <Contacts account={account} q={q} />}
      {!online && !life && tab !== "订阅" && tab !== "联系人" && (
        <small>本机快照 · 仅检索已载入的邮件</small>
      )}
      {online && cfg && selected.length > 0 && (
        <fieldset className="stack pack" disabled={busy}>
          <b>
            已选择 {selected.length} 封 · {a?.address}
          </b>
          {selected.map((x, i) => (
            <div className="row" key={x.id}>
              <button
                className="blue"
                onClick={() =>
                  run(async () => open("read", await api("/mail/" + x.id)))
                }
              >
                [{i + 1}] {x.subject}
              </button>
              <button
                className="end"
                onClick={() => pick(selected.filter((s) => s.id !== x.id))}
              >
                移除
              </button>
            </div>
          ))}
          {turns.length > 0 && (
            <details className="kit">
              <summary>本次问答 · {turns.length} 轮</summary>
              {turns.map((t, i) => (
                <div key={i}>
                  <b>{t.question}</b>
                  <p className="body">{t.answer}</p>
                </div>
              ))}
              <button
                className="blue"
                onClick={() => {
                  history([]);
                  respond("");
                  order([]);
                  cite([]);
                  differ([]);
                }}
              >
                清空问答
              </button>
            </details>
          )}
          <input
            placeholder={turns.length ? "继续追问" : "输入问题"}
            maxLength={300}
            value={question}
            onChange={(e) => ask(e.target.value)}
          />
          <div className="row wrap">
            <button
              className="primary"
              disabled={
                selected.length < 2 || !online || !allowed || !question.trim()
              }
              onClick={analyze}
            >
              {turns.length ? "继续追问" : "跨邮件问答"}
            </button>
            <button
              onClick={() =>
                download(
                  new Blob([
                    (turns.length
                      ? turns
                          .map((t) => t.question + "\n" + t.answer)
                          .join("\n\n")
                      : question) +
                      "\n" +
                      selected
                        .map(
                          (x, i) =>
                            "[" +
                            (i + 1) +
                            "] " +
                            x.subject +
                            " · " +
                            x.address +
                            " · " +
                            fmt(x.date) +
                            " · " +
                            x.id,
                        )
                        .join("\n"),
                  ]),
                  "来源与摘要.txt",
                )
              }
            >
              导出与来源对照
            </button>
          </div>
          {answer && (
            <>
              <b>{turns.at(-1)?.question}</b>
              {findings.claims?.length ? (
                <Evidence result={findings} documents={selected} />
              ) : (
                <p className="body">{answer}</p>
              )}
              {!!changes.length && (
                <small className="warn">
                  {changes.join("、")}线索存在差异，请核对是否属于同一事项。
                </small>
              )}
              {timeline.map((x) => (
                <small key={x.index}>
                  [{x.index}] {fmt(x.date)} ·{" "}
                  {[...x.dates, ...x.amounts].join("、") ||
                    "未提取到日期或金额"}
                </small>
              ))}
              <small>
                {evidence.length
                  ? "以下引文已与原文逐字匹配，结论仍需核对。"
                  : "未找到可逐字匹配的引文，请核对上方原信。"}
              </small>
              {evidence.map((v, i) => (
                <button
                  className="blue"
                  key={i}
                  onClick={() =>
                    run(async () => open("read", await api("/mail/" + v.id)))
                  }
                >
                  [{v.index}]「{v.quote}」
                </button>
              ))}
            </>
          )}
        </fieldset>
      )}
      {((!life && tab !== "订阅" && tab !== "联系人") || canAsk) && (
        <>
          <small>
            按本地分类和发件人聚合，最多列出 150 个来源，每个来源显示最近 20
            封。
            {canAsk && "勾选同一账号 2–8 封邮件可提问，答案需对照原信。"}
          </small>

          {sources.map((x) => (
            <details className="kit" key={x.account + ":" + x.address}>
              <summary>
                {x.name} · {x.count} 封 · {x.unread} 未读
              </summary>
              <div className="row wrap">
                <small>
                  {x.address} ·{" "}
                  {d.account.find((a) => a.id === x.account)?.address}
                </small>
                <button
                  className="blue"
                  onClick={() =>
                    open(
                      "compose",
                      fresh("draft", {
                        to: x.address,
                        account: x.mails[0].account,
                        subject: "",
                        body: "",
                        files: [],
                      }),
                    )
                  }
                >
                  联系
                </button>
                <button
                  onClick={() => {
                    if (
                      confirm("将此发件人的新邮件降为低优先级？重要邮件除外。")
                    )
                      save(
                        fresh("rule", {
                          title: "静音：" + x.name,
                          sender: x.address,
                          phrase: "",
                          account: x.mails[0].account,
                          effect: "mute",
                          enabled: true,
                        }),
                        "已添加规则",
                      );
                  }}
                >
                  静音
                </button>
              </div>
              {x.mails.map((m: Item) => (
                <div className="line" key={m.id}>
                  {online && routeFor(d, m.account, "summary") && (
                    <input
                      type="checkbox"
                      checked={selected.some((s) => s.id === m.id)}
                      disabled={busy}
                      onChange={(e) => {
                        if (
                          e.target.checked &&
                          ((a && a.id !== m.account) || selected.length >= 8)
                        )
                          return toast("只能选择同账号的 2 至 8 封邮件");
                        pick(
                          e.target.checked
                            ? [...selected, m]
                            : selected.filter((s) => s.id !== m.id),
                        );
                      }}
                    />
                  )}
                  <button
                    className="entry"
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
                    <b>{m.subject}</b>
                    <small>
                      {fmt(m.date)} · {m.tags} · {m.fileCount} 个附件
                    </small>
                    <p>{m.preview}</p>
                  </button>
                </div>
              ))}
            </details>
          ))}
          {!sources.length && <Empty>该分类暂无来源</Empty>}
        </>
      )}
    </div>
  );
}
