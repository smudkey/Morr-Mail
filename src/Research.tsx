import { useEffect, useState } from "react";
import { Item, FileRef, api, fmt } from "./data";
import { useApp, Empty } from "./ui";

type Scope = {
  account: string;
  projects: string[];
  year: number;
  metric: string;
  documents: boolean;
};
type Evidence = { quote: string; hash: string; project?: string };
type Row = Item & {
  files: FileRef[];
  links: Evidence[];
  metrics: Evidence[];
  quarter: number;
};
type Report = {
  scope: Scope;
  rows: Row[];
  proof: string;
  id?: string;
  rev?: number;
  note?: string;
  stale?: boolean;
};

export function Research() {
  const { d, online, run, toast } = useApp();
  const accounts = d.account.filter((x) => !x.disabled);
  const [account, pick] = useState(accounts[0]?.id || "");
  const [projects, write] = useState(""),
    [metric, ask] = useState(""),
    [documents, include] = useState(false);
  const [year, date] = useState(new Date().getFullYear());
  const [history, list] = useState<Item[]>([]),
    [busy, lock] = useState(false);
  const [view, show] = useState<Report>(),
    [note, edit] = useState("");
  const available = (id: string) => accounts.some((x) => x.id === id);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    api("/research")
      .then((res) => {
        if (alive) list(res);
      })
      .catch(() => toast("无法载入已存研究"));
    return () => {
      alive = false;
    };
  }, [online, d.checkpoint, d.epoch]);
  async function act(work: () => Promise<void>) {
    lock(true);
    try {
      await run(work);
    } finally {
      lock(false);
    }
  }
  async function load(query: object, keep = false) {
    const res: Report = await api("/research/preview", query);
    if (keep && view?.id && view.rev !== res.rev)
      throw Error("其他设备已更新研究，请保留填写的结论后重新打开");
    show(res);
    if (!keep) edit(res.note || "");
  }
  async function save() {
    if (
      !view ||
      (view.stale && !confirm("已按最新依据核对，并用当前结论替换上次记录？"))
    )
      return;
    await act(async () => {
      const result = await api("/research/save", {
        ...view.scope,
        id: view.id,
        rev: view.rev,
        note,
        proof: view.proof,
        reviewed: !!view.stale,
      });
      await load({ id: result.id });
      toast("研究已保存");
    });
  }
  if (!online) return <Empty>请连接 NAS 后核对研究来源。</Empty>;
  if (view && available(view.scope.account))
    return (
      <fieldset disabled={busy} className="stack research">
        <div className="row wrap">
          <button
            className="blue"
            onClick={() => {
              if (note === (view.note || "") || confirm("放弃未保存的结论？"))
                show(undefined);
            }}
          >
            返回研究列表
          </button>
          <button
            className="btn end"
            onClick={() =>
              act(() => load(view.id ? { id: view.id } : view.scope, true))
            }
          >
            重新核对来源
          </button>
        </div>
        <div>
          <h3>
            {view.scope.year} 年 · {view.scope.projects.join(" / ")}
          </h3>
          <small>
            {accounts.find((a) => a.id === view.scope.account)?.address} ·{" "}
            {view.rows.length} 封原信 · 按北京时间收信季度分组
          </small>
        </div>
        {view.stale && (
          <div className="notice">
            上次结论已过期 ·
            邮件、文档或授权已变化。下方按当前资料展示，请重新核对。
          </div>
        )}
        {view.rows.length ? (
          <Timeline report={view} key={view.proof} />
        ) : (
          <Empty>暂无匹配邮件，尝试调整年份或项目词。</Empty>
        )}
        {(!!view.rows.length || !!view.note) && (
          <>
            <label>
              {view.stale ? "过期结论 · 待重新核对" : "我的研究结论"}
              <textarea
                rows={3}
                maxLength={2000}
                value={note}
                onChange={(e) => edit(e.target.value)}
                placeholder="记录已核对的结论或待补的证据"
              />
            </label>
            <button
              disabled={!view.rows.length}
              className="primary"
              onClick={save}
            >
              {view.stale
                ? "确认已复核并更新"
                : view.id
                  ? "更新研究"
                  : "保存研究"}
            </button>
          </>
        )}
      </fieldset>
    );
  return (
    <fieldset disabled={busy} className="stack research">
      <div>
        <h3>项目研究</h3>
        <small>
          仅检索所选邮箱的收件箱与归档，不含示例、私人备注。项目词按原文匹配。
        </small>
      </div>
      <div className="researchFields">
        <label>
          研究邮箱
          <select value={account} onChange={(e) => pick(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.address}
              </option>
            ))}
          </select>
        </label>
        <label>
          年份
          <input
            type="number"
            min={1970}
            max={2100}
            value={year || ""}
            onChange={(e) => date(+e.target.value)}
          />
        </label>
        <label>
          项目词
          <input
            placeholder="最多 4 个，用逗号分隔"
            value={projects}
            onChange={(e) => write(e.target.value)}
          />
        </label>
        <label>
          指标词
          <input
            placeholder="可选，如 订单额"
            maxLength={60}
            value={metric}
            onChange={(e) => ask(e.target.value)}
          />
        </label>
      </div>
      <label className="row">
        <input
          type="checkbox"
          checked={documents}
          onChange={(e) => include(e.target.checked)}
        />
        同时检索此前已提取的文档文字
      </label>
      <button
        className="primary"
        disabled={!projects.trim() || !available(account)}
        onClick={() =>
          act(() =>
            load({
              account,
              projects: projects
                .split(/[,，、;；]/)
                .map((s) => s.trim())
                .filter(Boolean),
              year,
              metric,
              documents,
            }),
          )
        }
      >
        查看项目时间线
      </button>
      {!!history.length && <b>已存研究 · 打开时重查原文</b>}
      {history.map((h) => (
        <div key={h.id} className="row wrap">
          {h.scope && available(h.scope.account) ? (
            <button
              className="entry"
              onClick={() => act(() => load({ id: h.id }))}
            >
              <b>
                {h.scope.year} · {h.scope.projects.join(" / ")} {h.scope.metric}
              </b>
              <small>
                {accounts.find((a) => a.id === h.scope.account)?.address} ·{" "}
                {fmt(h.updated)}
              </small>
            </button>
          ) : (
            <span>来源邮箱已停用</span>
          )}
          <button
            className="end danger"
            onClick={() => {
              if (confirm("移除此研究记录及结论？原信保留。"))
                void act(() =>
                  api("/research/remove", { id: h.id, rev: h.rev }),
                );
            }}
          >
            移除研究
          </button>
        </div>
      ))}
    </fieldset>
  );
}

function Timeline({ report }: { report: Report }) {
  const { run, open } = useApp();
  const [project, filter] = useState(""),
    [person, select] = useState("");
  const matches = report.rows.filter(
    (m) => !project || m.links.some((x) => x.project === project),
  );
  const people = new Map(matches.map((m) => [m.address, m.sender]));
  const rows = matches.filter((m) => !person || m.address === person);
  function original(m: Row) {
    void run(async () => open("read", await api("/mail/" + m.id)));
  }
  function file(m: Row, f: FileRef) {
    open("attachment", { ...m, file: f });
  }
  return (
    <>
      <div className="researchFields">
        <label>
          关联项目
          <select
            value={project}
            onChange={(e) => {
              filter(e.target.value);
              select("");
            }}
          >
            <option value="">全部项目</option>
            {report.scope.projects.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          联系人
          <select value={person} onChange={(e) => select(e.target.value)}>
            <option value="">全部发件人 · {people.size}</option>
            {[...people].map(([address, name]) => (
              <option key={address} value={address}>
                {name} · {address}
              </option>
            ))}
          </select>
        </label>
      </div>
      {report.scope.metric && (
        <div className="stack">
          <b>季度对照 · {report.scope.metric}</b>
          <small>
            按邮件日期列出每处原文。统计周期、单位或含税范围可能不同，无法判断可比性，变化趋势未知。
          </small>
          <div className="researchGrid">
            {[1, 2, 3, 4].map((q) => {
              const entries = rows
                .filter((m) => m.quarter === q)
                .flatMap((m) => m.metrics.map((x) => ({ m, x })));
              return (
                <section className="kit" key={q}>
                  <b>第 {q} 季度</b>
                  {entries.length ? (
                    entries.map(({ m, x }, i) => {
                      const f = m.files.find((f) => f.hash === x.hash);
                      return (
                        <button
                          key={i}
                          className="entry"
                          onClick={() => (f ? file(m, f) : original(m))}
                        >
                          <span>{x.quote}</span>
                          <small className="blue">
                            {m.links.map((x) => x.project).join(" / ")} ·{" "}
                            {f?.name || m.subject}
                          </small>
                        </button>
                      );
                    })
                  ) : (
                    <p>未知 · 无匹配原文</p>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
      <b>时间线 · {rows.length} 封</b>
      {rows.map((m) => (
        <section className="kit" key={m.id}>
          <button className="entry" onClick={() => original(m)}>
            <b className="blue">{m.subject}</b>
            <small>
              {fmt(m.date)} · {m.sender} · {m.address}
            </small>
          </button>
          {m.links.map((link) => (
            <p key={link.project}>
              <mark>{link.project}</mark>　{link.quote}{" "}
              <small>{m.files.find((f) => f.hash === link.hash)?.name}</small>
            </p>
          ))}
          <div className="row wrap">
            {m.files.map((f, i) => (
              <button className="btn" key={i} onClick={() => file(m, f)}>
                {f.name}
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
