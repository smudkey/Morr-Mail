import type { Item } from "./data";
const checks: [string, RegExp][] = [
  [
    "金额",
    /(?:[¥￥$€]|CNY|USD|RMB)\s*\d{1,15}(?:,\d{3}){0,5}(?:\.\d{1,4})?|\d{1,15}(?:,\d{3}){0,5}(?:\.\d{1,4})?\s*(?:万元|美元|欧元|元)/gi,
  ],
  [
    "日期",
    /(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g,
  ],
  ["时刻", /(?:上午|下午|晚上|中午)?\s*\d{1,2}(?:[:：]\d\d|点半?)/g],
];
export function compareFacts(draft: Item, m?: Item, labelNew = "草稿") {
  if (!m) return [];
  const source = m.subject + "\n" + m.body;
  const text =
    draft.subject + "\n" + draft.body.split(/\n(?:> |—— |On .+ wrote:)/)[0];
  const rows: string[] = [];
  for (const [label, re] of checks) {
    const values = (s: string) => [
      ...new Set(
        (s.match(re) || []).map((x) => x.trim().replaceAll("：", ":")),
      ),
    ];
    const old = values(source),
      added = values(text).filter((x) => !old.includes(x));
    if (old.length && added.length)
      rows.push(
        label +
          " · 原信 " +
          old.slice(0, 6).join("、") +
          "；" +
          labelNew +
          "新增 " +
          added.slice(0, 6).join("、"),
      );
  }
  return rows;
}

export function extractedFacts(m: Item) {
  const text = (m.subject + "\n" + m.body.slice(0, 20000)).split(
    /\r?\n(?:On .{1,160}wrote:|[-—]+ ?原始邮件|-- \r?\n|>)/i,
  )[0];
  const patterns: [string, RegExp][] = [
    ...checks,
    [
      "编号",
      /(?:订单(?:号|编号)|运单号|合同编号|发票(?:号|代码)|保单号|预约号|预订号|编号|order\s*(?:id|no\.?)|reference)\s*[:：#]?\s*[\w-]{3,48}/gi,
    ],
  ];
  return patterns.flatMap(([label, pattern]) =>
    [...new Set(text.match(pattern) || [])]
      .slice(0, 10)
      .map((value) => ({ label, value: value.trim() })),
  );
}
