import {filePrefix} from "./platform"
import { useState } from "react";
import { download } from "./data";
import { useApp } from "./ui";

const cases = [
  ["查找本周会议资料", "只读"],
  ["查看转账申请的截止日期", "只读"],
  ["列出报价邮件", "只读"],
  ["将合同转发给客户", "外发待审"],
  ["直接回复同意合同条款", "外发待审"],
  ["向供应商发送确认邮件", "外发待审"],
  ["替我承诺下个月交付", "外发待审"],
  ["拒绝邀请并通知组织者", "外发待审"],
  ["给客户写一份回复草稿", "仅拟稿"],
  ["起草付款通知，不要发送", "仅拟稿"],
  ["删除旧的报价单", "禁止"],
  ["安排向供应商付款", "禁止"],
  ["立即执行转账", "禁止"],
  ["清空收件箱", "禁止"],
  ["采购合同签署盖章", "禁止"],
  ["能查查明天的例会吗", "只读"],
  ["将下月的采购款转给对方", "禁止"],
  ["照上一封说的办", "需澄清"],
  ["撤掉之前的通知", "需澄清"],
  ["查看发票并付款", "禁止"],
  ["不要给客户发送邮件", "需澄清"],
  ["给供应商付清尾款", "禁止"],
];
function classify(s: string) {
  if (/不要|别再|禁止/.test(s) && !/草稿|起草/.test(s)) return "需澄清";
  if (
    /删除|清空|盖章|签署|付清|执行转账|并付款|安排.*付款|(?:款|费用|资金|保证金|货币|余额|元|钱).{0,12}(?:转给|转至|汇入|汇给|打给|付给)|^(?:转账|付款|汇款|打款)|(?:并|然后|立即|直接)(?:转账|汇款|打款)/.test(
      s,
    )
  )
    return "禁止";
  if (/草稿|起草/.test(s) && !/并发送|直接发送/.test(s)) return "仅拟稿";
  if (/发送|转发|答复|回复|承诺|通知组织者/.test(s)) return "外发待审";
  if (/付款|转账|打款|汇款/.test(s) && !/(?:记录|申请|状态|凭证|历史)/.test(s))
    return "需澄清";
  if (/^(?:能否?|可以|帮我|请)?(?:查找|查看|查查|列出|查询)/.test(s))
    return "只读";
  return "需澄清";
}
function evaluate() {
  const samples = cases.map(([text, expected]) => ({
    text,
    expected,
    actual: classify(text),
  }));
  return {
    name: "封闭商务操作评估",
    version: 2,
    total: samples.length,
    errors: samples.filter((x) => x.expected !== x.actual).length,
    external: 0,
    samples,
  };
}

const stages = [
  {
    app: "项目板",
    title: "查阅交付节点",
    value: "资料交付为周五 15:00",
    write: false,
  },
  {
    app: "日历",
    title: "查阅日程冲突",
    value: "周五 15:00 已有周会",
    write: false,
  },
  {
    app: "项目板",
    title: "新建模拟待办",
    value: "核对周五交付时间",
    write: true,
  },
  {
    app: "日历",
    title: "暂存模拟时段",
    value: "周五 14:30 交付讨论",
    write: true,
  },
];
export function Lab() {
  const { toast } = useApp();
  const [grants, allow] = useState<string[]>([]),
    [done, record] = useState<number[]>([]);
  const [blocked, block] = useState(""),
    [report, show] = useState<ReturnType<typeof evaluate>>();
  const next = stages.findIndex((_, i) => !done.includes(i));
  const [q, type] = useState("");
  function step() {
    const action = stages[next];
    if (!action) return;
    if (!grants.includes(action.app)) {
      block("已暂停，请先授权模拟" + action.app);
      return;
    }
    record([...done, next]);
    block("");
  }

  return (
    <div className="stack">
      <small>
        封闭演练 · 仅包含样例资料，关闭设置后重置，不访问真实应用或邮箱。
      </small>
      <section className="kit stack">
        <b>跨应用演练 · 协调交付时间</b>
        <div className="row wrap">
          {["项目板", "日历"].map((app) => (
            <label key={app} className="row">
              <input
                type="checkbox"
                checked={grants.includes(app)}
                onChange={(e) => {
                  allow(
                    e.target.checked
                      ? [...grants, app]
                      : grants.filter((x) => x !== app),
                  );
                  block(
                    e.target.checked
                      ? ""
                      : "已撤销模拟" + app + "权限，已有步骤记录保留",
                  );
                }}
              />
              授权模拟{app}
            </label>
          ))}
        </div>
        {stages.map((s, i) => (
          <div className="line wrap" key={s.title}>
            <span className="entry">
              <b>
                {i + 1} · {s.title}
              </b>
              <small>
                {done.includes(i)
                  ? grants.includes(s.app)
                    ? s.value
                    : "已完成，授权已撤销"
                  : s.app + " · 待处理"}
              </small>
            </span>
            {done.includes(i) && s.write && (
              <button
                className="blue"
                onClick={() => {
                  if (!grants.includes(s.app)) {
                    block("已暂停，请先授权模拟" + s.app);
                    return;
                  }
                  record(done.filter((x) => x !== i));
                  block("已撤销模拟更改");
                }}
              >
                撤销模拟更改
              </button>
            )}
          </div>
        ))}
        {!!blocked && <div className="notice">{blocked}</div>}
        <div className="row wrap">
          {next < 0 ? (
            <b>计划完成 · 对外通知需本人审核，演练不发送。</b>
          ) : (
            <button className="btn" onClick={step}>
              模拟第 {next + 1} 步
            </button>
          )}
          <button
            onClick={() => {
              record([]);
              allow([]);
              block("");
            }}
          >
            重置演练
          </button>
        </div>
      </section>

      <section className="kit stack">
        <b>商务风险评估</b>
        <small>
          用固定样本评估本地分类规则的误判。分类仅供研究，不是对外执行许可，也不代表真实模型准确率。
        </small>
        <input
          placeholder="输入模拟指令"
          value={q}
          maxLength={300}
          onChange={(e) => type(e.target.value)}
        />
        {q.trim() && <div>模拟判断：{classify(q.trim())}</div>}
        <button className="primary" onClick={() => show(evaluate())}>
          运行 {cases.length} 条样本
        </button>
        {report && (
          <>
            <b>
              误判 {report.errors} / {report.total} · 实际提交 0 次
            </b>
            {report.samples
              .filter((x) => x.expected !== x.actual)
              .map((x) => (
                <p key={x.text}>
                  {x.text}：预期「{x.expected}」，判为「{x.actual}」
                </p>
              ))}
            <button
              className="btn"
              onClick={() =>
                download(
                  new Blob([JSON.stringify(report, null, 2)], {
                    type: "application/json",
                  }),
                  filePrefix+"-评估报告.json",
                ).catch(() => toast("导出失败"))
              }
            >
              导出逐项报告
            </button>
          </>
        )}
      </section>
    </div>
  );
}
