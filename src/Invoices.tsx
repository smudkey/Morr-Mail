import {filePrefix} from "./platform"
import { useEffect, useState } from "react";
import { Download, PenLine, ArrowUpRight, ReceiptText } from "lucide-react";
import {
  id,
  day,
  bytes,
  localDrafts,
  FileRef,
  api,
  download,
  fmt,
  Item,
} from "./data";
import { useApp, Empty } from "./ui";
import type { Scope } from "./Actions";

type Line = {
  id: string;
  mid: string;
  index: number;
  subject: string;
  account: string;
  date: number;
  sender: string;
  amount: string;
  currency: string;
  evidence: string;
  invoice: string;
  order: string;
  included: boolean;
  reason: string;
  refund: boolean;
  choice: string;
  rev: number;
};
type Report = { rows: Line[]; totals: Record<string, string> };
function exportSheet(report: Report) {
  const safe = (input: string) => {
    let s = String(input ?? "");
    if (/^[\s]*[=@+\-]/.test(s) && !/^[-+]?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const lines = [
    [
      "日期",
      "发件人",
      "主题",
      "发票号",
      "订单号",
      "币种",
      "金额",
      "核对状态",
      "原信编号",
      "依据",
    ],
    ...report.rows.map((r) => [
      new Date(r.date).toLocaleDateString("zh-CN"),
      r.sender,
      r.subject,
      r.invoice,
      r.order,
      r.currency,
      r.amount,
      r.reason || "已计入",
      r.mid,
      r.evidence,
    ]),
    ...Object.entries(report.totals).map(([currency, value]) => [
      "",
      "",
      "分类合计",
      "",
      "",
      currency,
      value,
      "",
      "",
      "",
    ]),
  ];
  download(
    new Blob(
      ["\uFEFF" + lines.map((row) => row.map(safe).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
    filePrefix+"-报销明细.csv",
  );
}
function InvoiceLine({ row, load }: { row: Line; load: () => Promise<void> }) {
  const { d, run, open } = useApp();
  const [editing, edit] = useState(false),
    [r, set] = useState(row),
    [source, original] = useState<Item>(),
    [busy, lock] = useState(false);
  const field = (k: "invoice" | "order" | "amount", title: string) => (
    <label>
      {title}
      <input
        value={r[k]}
        onChange={(e) => set({ ...r, [k]: e.target.value })}
      />
    </label>
  );
  async function submit(reset = false) {
    lock(true);
    await run(async () => {
      await api(
        "/invoices/" + row.mid + "/" + row.index,
        { ...r, reset },
        "PUT",
      );
      await load();
      edit(false);
    }, "报销明细已更新");
    lock(false);
  }
  return (
    <section className="invoiceRow stack">
      <div className="row">
        <span className="entry">
          <b>{row.subject}</b>
          <small>
            {row.sender} · {fmt(row.date)}
          </small>
        </span>
        <b className={row.included ? "end" : "end warn"}>
          {row.amount ? row.currency + " " + row.amount : "未识别金额"}
        </b>
      </div>
      <div className="row wrap">
        <span className={row.included ? "good" : "warn"}>
          {row.reason || (row.refund ? "已扣除退款" : "已计入")}
        </span>
        {row.invoice && <small>发票号 {row.invoice}</small>}
        {row.order && <small>订单 {row.order}</small>}
        {!!row.rev && <small>已核对</small>}
      </div>
      <p className="evidence">{row.evidence}</p>
      <div className="row wrap">
        <button
          className="blue"
          onClick={() => {
            if (source) original(undefined);
            else run(async () => original(await api("/mail/" + row.mid)));
          }}
        >
          {source ? "收起原信" : "核对原信"}
          <ArrowUpRight />
        </button>
        <button
          className="end"
          onClick={() => {
            set(row);
            edit(!editing);
          }}
        >
          <PenLine />
          {editing ? "取消修改" : "修正明细"}
        </button>
      </div>
      {source && (
        <div className="body">
          {source.body}
          <button className="blue" onClick={() => open("read", source)}>
            打开完整邮件
          </button>
        </div>
      )}
      {editing && (
        <fieldset className="stack" disabled={busy}>
          <div className="row">
            {field("invoice", "发票号")}
            {field("order", "订单号")}
          </div>
          <div className="row">
            <label>
              币种
              <select
                value={r.currency}
                onChange={(e) => set({ ...r, currency: e.target.value })}
              >
                <option value="">选择币种</option>
                {[
                  "CNY",
                  "USD",
                  "EUR",
                  "GBP",
                  "HKD",
                  "JPY",
                  "AUD",
                  "CAD",
                  "SGD",
                  "CHF",
                ].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            {field("amount", "金额（退款填负数）")}
          </div>
          <label>
            入账方式
            <select
              value={r.choice}
              onChange={(e) => set({ ...r, choice: e.target.value })}
            >
              <option value="auto">自动核对</option>
              <option value="include">确认计入</option>
              <option value="exclude">排除此条</option>
            </select>
          </label>
          <div className="row">
            <button className="primary" onClick={() => submit()}>
              保存修正
            </button>
            {!!row.rev && (
              <button onClick={() => submit(true)}>恢复自动提取</button>
            )}
          </div>
        </fieldset>
      )}
    </section>
  );
}

export function Invoices({ filters }: { filters: Scope }) {
  const [report, set] = useState<Report>(),
    [error, fail] = useState(""),
    [only, filter] = useState(false);
  async function load() {
    set(await api("/invoices", filters));
  }
  useEffect(() => {
    load().catch((e) => fail(String(e)));
  }, []);
  if (error) return <p className="warn">{error}</p>;
  if (!report) return <Empty>正在本地核对邮件…</Empty>;
  const count = report.rows.filter((x) => !x.included).length;
  return (
    <>
      <ExpenseFlow filters={filters} reload={load} />
      <section className="stack pack">
        <div className="row wrap">
          <b className="row">
            <ReceiptText />
            报销汇总
          </b>
          <button
            className="btn end"
            disabled={!report.rows.length}
            onClick={() => exportSheet(report)}
          >
            <Download />
            导出 CSV
          </button>
        </div>
        <div className="row wrap amounts">
          {Object.entries(report.totals).map(([code, n]) => (
            <strong key={code}>
              {code} {n}
            </strong>
          ))}
        </div>
        <small>
          计入 {report.rows.length - count} 笔 · 未计入 {count} 笔 ·
          按币种分别加总，退款以负数计。
        </small>
      </section>
      <small>
        按收信时间查找收件箱和归档邮件，排除示例，核对主题、正文及已有文档文字，不识别图片。疑似重复可手动修正。
      </small>
      {report.rows.length > 0 && (
        <label className="row">
          <input
            type="checkbox"
            checked={only}
            onChange={(e) => filter(e.target.checked)}
          />
          仅看未计入明细
        </label>
      )}
      {report.rows
        .filter((x) => !only || !x.included)
        .map((row) => (
          <InvoiceLine key={row.id + ":" + row.rev} row={row} load={load} />
        ))}
      {(!report.rows.length || (only && !count)) && (
        <Empty>
          {only ? "没有未计入的明细" : "该范围没有票据，请调整时间或邮箱。"}
        </Empty>
      )}
    </>
  );
}

function ExpenseFlow({
  filters,
  reload,
}: {
  filters: Scope;
  reload: () => Promise<void>;
}) {
  const { d, run, open, toast } = useApp();
  const [list, set] = useState<Item[]>([]),
    [busy, lock] = useState(false),
    [title, name] = useState("费用报销"),
    [expected, count] = useState("1");
  const [account, pick] = useState(
    filters.account || d.account.find((x) => !x.disabled)?.id || "",
  );
  const [nonce, renew] = useState(id);
  const [view, show] = useState<{ task?: Item; plan: any }>(),
    [selected, select] = useState<number[]>([]);
  useEffect(() => {
    let live = true;
    api("/expenses")
      .then((x) => {
        if (live) set(x);
      })
      .catch(() => toast("暂时无法读取报销进度"));
    return () => {
      live = false;
    };
  }, [d.checkpoint]);
  const task = view?.task,
    plan = view?.plan;
  const stale = !!task && task.proof !== plan.proof;
  const drafts = new Map(d.draft.map((x) => [x.id, x]));
  function status(t: Item) {
    if (!t.draft) return { label: t.ready ? "待拟稿" : "待补材料" };
    const row = drafts.get(t.draft);
    if (!row) return { label: "已发送或已移除", finished: true };
    return row.locked
      ? { label: "已在发件箱", queued: true }
      : { label: "已拟稿" };
  }
  const scope = { ...filters, account };
  async function check(key?: string) {
    const result = await api(
      "/expenses/preview",
      key ? { id: key } : { title, expected: +expected, scope },
    );
    select([]);
    show(result);
  }
  async function action(work: () => Promise<void>) {
    lock(true);
    await run(work);
    lock(false);
  }

  async function collect() {
    if (
      !confirm(
        (task ? "更新现有" : "创建") +
          "资料集，保存 " +
          plan.count +
          " 封原信及 " +
          plan.files.length +
          " 个附件引用？" +
          (task?.draft ? "旧草稿保留，但不能再直接发送。" : ""),
      )
    )
      return;
    await action(async () => {
      const updated = await api("/expenses/collect", {
        scope: plan.scope,
        title: plan.title,
        expected: plan.expected,
        nonce,
        id: task?.id,
        rev: task?.rev,
        proof: plan.proof,
        confirmed: true,
      });
      await check(updated.id);
    });
  }
  async function draft() {
    await action(async () => {
      const result = await api("/expenses/draft", {
        id: task!.id,
        rev: task!.rev,
        proof: plan.proof,
        selected,
        confirmed: true,
      });
      if (result.locked) open("out");
      else
        open(
          "compose",
          (await localDrafts()).find((x) => x.id === result.id) || result,
        );
    });
  }
  return (
    <details className="kit expenseFlow">
      <summary>
        报销任务 · 继续整理或拟稿{list.length ? "（" + list.length + "）" : ""}
      </summary>
      <fieldset className="stack" disabled={busy}>
        {!plan ? (
          <>
            {list.map((x) => {
              const { label, finished, queued } = status(x);
              return (
                <button
                  key={x.id}
                  className="line wrap"
                  disabled={finished}
                  onClick={() =>
                    queued ? open("out") : action(() => check(x.id))
                  }
                >
                  <span className="entry">
                    <b>
                      {x.title} · {x.count}/{x.expected} 封
                    </b>
                    <small>
                      {d.account.find((a) => a.id === x.scope.account)?.address}{" "}
                      · {fmt(x.updated)} · {label}
                    </small>
                  </span>
                  <span className="blue">
                    {finished ? "已结束" : queued ? "查看" : "继续"}
                  </span>
                </button>
              );
            })}
            <label>
              任务名称
              <input
                maxLength={100}
                value={title}
                onChange={(e) => name(e.target.value)}
              />
            </label>
            <label>
              报销邮箱
              <select value={account} onChange={(e) => pick(e.target.value)}>
                {d.account
                  .filter((a) => !a.disabled)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.address}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              预计凭证邮件数
              <input
                type="number"
                min="1"
                max="100"
                value={expected}
                onChange={(e) => count(e.target.value)}
              />
            </label>
            <small>
              按上方时间范围查找。以独立原信计数，一封邮件可能含多笔金额。预览不写入资料库。
            </small>
            <button className="btn" onClick={() => action(() => check())}>
              预览报销任务
            </button>
          </>
        ) : (
          <>
            <div className="row wrap">
              <b>{plan.title}</b>
              <button
                className="blue end"
                onClick={() => {
                  show(undefined);
                  renew(id());
                }}
              >
                返回任务列表
              </button>
            </div>
            <small>
              {d.account.find((x) => x.id === plan.scope.account)?.address} ·{" "}
              {plan.scope.after ? day(plan.scope.after) : "不限起日"} 至{" "}
              {plan.scope.before ? day(plan.scope.before - 1) : "不限止日"}
            </small>

            <b>
              1 · 核对凭证　{plan.count} / {plan.expected} 封
            </b>
            <div>
              {Object.entries(plan.totals)
                .map(([k, v]) => k + " " + v)
                .join(" · ") || "暂无计入金额"}
            </div>
            {!plan.ready && (
              <div className="notice">
                还缺 {plan.missing} 封，{plan.unresolved}{" "}
                笔待核对。可先保存进度，补件后再拟稿。
              </div>
            )}
            {stale && (
              <div className="notice">
                材料或授权已变化，请核对后更新资料集。上次合计：
                {Object.entries(task?.totals || {})
                  .map(([k, v]) => k + " " + v)
                  .join(" · ") || "无"}
              </div>
            )}
            <details>
              <summary>核对或修正明细 · {plan.rows.length} 笔</summary>
              {plan.rows.map((r: Line) => (
                <InvoiceLine
                  row={r}
                  key={r.id + ":" + r.rev}
                  load={async () => {
                    await check(task?.id);
                    await reload();
                  }}
                />
              ))}
            </details>
            <b>
              2 · {task && !stale ? "已整理到资料库" : "整理原信和票据附件"}
            </b>
            {(!task || stale) && (
              <button className="primary" onClick={collect}>
                {task ? "确认更新资料集" : "保存进度并整理"}
              </button>
            )}
            <button
              className="blue"
              onClick={() => action(() => check(task?.id))}
            >
              重新核对材料
            </button>
            <b>3 · 预览报销草稿</b>
            {task && plan.ready && !stale && !task.draft && (
              <>
                <p className="body">{plan.body}</p>
                {plan.files.map((f: FileRef, i: number) => (
                  <label className="row" key={i}>
                    <input
                      type="checkbox"
                      checked={selected.includes(i)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selected, i]
                            : selected.filter((n) => n !== i),
                        )
                      }
                    />
                    {f.name} · {bytes(f.size)} · {f.originSubject}
                  </label>
                ))}
              </>
            )}

            <button
              className="btn"
              disabled={!task || !plan.ready || stale}
              onClick={draft}
            >
              {task?.draft ? "打开已有草稿" : "确认生成草稿"}
            </button>
            <small>只保存草稿，收件人和发送由你另行确认。</small>
          </>
        )}
      </fieldset>
    </details>
  );
}
