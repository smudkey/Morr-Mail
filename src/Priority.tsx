import { Item, fresh, fmt } from "./data";
import { useApp } from "./ui";

export const levels = ["低", "普通", "重要", "优先", "紧急"];
export const rankLabel = (n: number) => levels[(n ?? 0) + 1];
export function Priority({ mail: m }: { mail: Item }) {
  const { d, online, save } = useApp();
  const rule = d.rule.find(
    (r) =>
      r.account === m.account &&
      r.exactSender &&
      r.sender.toLowerCase() === m.address.toLowerCase() &&
      !r.phrase &&
      r.effect === "priority" &&
      !r.expires,
  );
  const level = m.priority ?? 0;
  const prior = m.priorityTrail?.[0];
  function remember() {
    const account = d.account.find((x) => x.id === m.account)?.address;
    if (
      !confirm(
        "将 " +
          account +
          " 以后收到的 " +
          m.address +
          " 来信设为「" +
          rankLabel(level) +
          "」？历史邮件保持原样。" +
          (level < 0 ? "账单、限期和需回复等重要来信会跳过降级。" : ""),
      )
    )
      return;
    save(
      {
        ...(rule || fresh("rule")),
        title: "地址偏好：" + m.address,
        account: m.account,
        level,
        enabled: true,
        sender: m.address,
        phrase: "",
        exactSender: true,
        effect: "priority",
      },
      "已保存此邮箱的地址偏好",
    );
  }
  return (
    <details className="kit priority">
      <summary>
        优先级 · {rankLabel(level)}
        {m.localChange ? " · 本机修改" : prior ? " · " + prior.reason : ""}
      </summary>
      <div className="stack">
        <small>
          原信线索：{m.reason || "普通来信"}
          {m.deadlineText ? " · " + m.deadlineText : ""}
          {m.star ? " · 已加星" : ""}。星标、紧急和截止线索单独保留。
        </small>
        <div className="row wrap">
          <b>仅此封</b>
          {levels.map((name, i) => (
            <button
              key={i}
              className={level === i - 1 ? "chosen" : "btn"}
              aria-pressed={level === i - 1}
              onClick={() => save({ ...m, priority: i - 1 }, "已调整此封邮件")}
            >
              {name}
            </button>
          ))}
        </div>
        {m.address && m.box !== "sent" && (
          <>
            <small>
              当前邮箱 · {m.address}
              {rule
                ? " · 后续来信：" +
                  rankLabel(rule.level ?? 2) +
                  (rule.enabled ? "" : "（已停用）")
                : ""}
            </small>
            <div className="row wrap">
              <button disabled={!online} className="blue" onClick={remember}>
                以后同地址也设为{rankLabel(level)}
              </button>
              {rule && (
                <button
                  className="btn"
                  disabled={!online}
                  onClick={() =>
                    save(
                      { ...rule, enabled: !rule.enabled },
                      rule.enabled ? "已停用，历史调整保留" : "已启用",
                    )
                  }
                >
                  {rule.enabled ? "停用偏好" : "启用偏好"}
                </button>
              )}
            </div>
          </>
        )}
        {prior && (
          <details>
            <summary>调整记录 · {m.priorityTrail.length} 次</summary>
            {m.priorityTrail.map((r: Item, i: number) => (
              <div className="line wrap" key={i}>
                <span className="entry">
                  <b>
                    {rankLabel(r.old)} → {rankLabel(r.value)}
                  </b>
                  <small>
                    {fmt(r.at)} · {r.reason}
                  </small>
                </span>
                {i === 0 && !m.localChange && level === r.value && (
                  <button
                    className="blue"
                    onClick={() =>
                      save({ ...m, priority: r.old }, "已恢复此封优先级")
                    }
                  >
                    恢复上次级别
                  </button>
                )}
              </div>
            ))}
          </details>
        )}
      </div>
    </details>
  );
}
