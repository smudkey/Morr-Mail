import { filePrefix } from "./platform";
import { useEffect, useState } from "react";
import {
  api,
  Item,
  bytes,
  download,
  fmt,
  stamp,
  fresh,
  put,
  native,
  prefix,
  localDrafts,
  reminders,
  active,
} from "./data";
import { useApp, Empty } from "./ui";
import { levels, rankLabel } from "./Priority";
import { quality, resetQuality } from "./quality";
import { Scenes } from "./Scenes";
import { Voice } from "./Voice";
import { ShortcutSettings } from "./Shortcuts";
import { pref, remember } from "./Studio";
import { Plus, Trash2, Undo2, ArrowUpRight, Download } from "lucide-react";

const effects: Record<string, string> = {
  digest: "项目周报",
  invoice: "保存发票到资料集",
  translation: "本地模型自动翻译",
  star: "自动加星",
  priority: "优先处理",
  mute: "降为低优先级",
  archive: "归档至 NAS",
  watch: "等待指定来信（一次）",
  desktop: "回电脑处理",
};
export function Rules() {
  const { d, run, save, toast, online, open } = useApp();
  const [command, type] = useState(""),
    [reports, read] = useState<Item[]>([]),
    [suggestions, suggest] = useState<any[]>([]),
    [muted, mute] = useState(() => pref<string[]>("ignoredRules", []));
  const blank = () =>
    fresh("rule", {
      title: "",
      sender: "",
      phrase: "",
      effect: "star",
      account: "",
      enabled: true,
    });
  const [r, set] = useState(blank),
    [preview, show] = useState<any>(),
    [log, history] = useState<Item[]>([]);
  const [shown, display] = useState<{ id: string; text: string }>();
  const authorize = (rule: Item) => {
    const a = d.account.find((x) => x.id === rule.account);
    const model = d.model.find((x) => x.id === "localModel");
    if (
      !a ||
      a.routes?.translate !== "localModel" ||
      !model ||
      !rule.sender.trim()
    ) {
      toast("请选择邮箱、填写完整发件地址，并先为该邮箱授权本地翻译");
      return;
    }
    if (
      !confirm(
        "允许 " +
          a.address +
          " 将以后来自 " +
          rule.sender +
          " 且符合此规则的新邮件标题和正文（合计前 16000 字）自动提交给 " +
          model.url +
          " 的 " +
          model.model +
          " 翻译？不含附件及私人备注。计入每日额度。",
      )
    )
      return;
    return {
      ...rule,
      enabled: true,
      exactSender: true,
      confirmedTranslation: true,
      modelRev: model.rev,
      policyRev: a.policyRev || 0,
    };
  };
  const edit = (patch: object) => {
    set({ ...r, ...patch });
    show(null);
  };
  useEffect(() => {
    let alive = true;
    if (online)
      Promise.all([
        api("/rules/history"),
        api("/rules/reports"),
        api("/rules/suggestions"),
      ])
        .then(([log, reports, ideas]) => {
          if (alive) {
            history(log);
            read(reports);
            suggest(ideas);
          }
        })
        .catch(() => toast("无法加载规则记录"));
    return () => {
      alive = false;
    };
  }, [d.asof]);
  return (
    <div className="stack">
      <small>
        来信规则仅处理新邮件，周报按周期汇总。历史预览不改变邮件。归档和降级会跳过重要来信。
      </small>
      <section className="kit stack">
        <b>用一句话创建规则</b>
        <input
          placeholder="每周五汇总项目沟通"
          value={command}
          onChange={(e) => type(e.target.value)}
        />
        <div className="row wrap">
          <button
            className="btn"
            disabled={!command.trim() || !online}
            onClick={() =>
              run(async () => {
                const parsed = await api("/rules/parse", { text: command });
                set({ ...blank(), ...parsed });
                show(null);
              }, "已填入规则，请核对范围并预览")
            }
          >
            生成条件
          </button>
          {[
            "关注包含退款的邮件",
            "归档来自小王的邮件",
            "每周五汇总项目沟通",
          ].map((t) => (
            <button key={t} className="blue" onClick={() => type(t)}>
              {t}
            </button>
          ))}
        </div>
      </section>
      {suggestions
        .filter((s) => !muted.includes(s.account + ":" + s.sender))
        .map((s) => (
          <details className="kit" key={s.account + ":" + s.sender}>
            <summary>
              建议规则 · 近 30 天手动归档了 {s.sender} 的 {s.count} 封来信
            </summary>
            <small>
              {d.account.find((x) => x.id === s.account)?.address} ·
              仅作建议，尚未启用
            </small>
            {s.samples.map((x: Item) => (
              <p key={x.id}>{x.subject}</p>
            ))}
            <div className="row wrap">
              <button
                className="btn"
                onClick={() => {
                  show(null);
                  set({
                    ...blank(),
                    sender: s.sender,
                    title: "自动归档 " + s.sender,
                    account: s.account,
                    effect: "archive",
                  });
                }}
              >
                填入条件
              </button>
              <button
                onClick={() => {
                  const values = [...muted, s.account + ":" + s.sender];
                  remember("ignoredRules", values);
                  mute(values);
                }}
              >
                不再建议
              </button>
            </div>
          </details>
        ))}
      {reports.length > 0 && (
        <details className="kit">
          <summary>项目周报 · {reports.length} 份</summary>
          {reports.map((x) => (
            <details className="kit" key={x.id}>
              <summary>
                {x.title} · {fmt(x.end)} · {x.total} 封
              </summary>
              <small>
                {fmt(x.start)} 至 {fmt(x.end)}，按收信时间倒序，最多 100
                条原文摘录
              </small>
              {x.sources.map((s: Item) => (
                <button
                  className="line wrap"
                  key={s.id}
                  onClick={() =>
                    run(async () => open("read", await api("/mail/" + s.id)))
                  }
                >
                  <span className="entry">
                    <b>
                      {s.urgent ? "需留意 · " : ""}
                      {s.subject}
                    </b>
                    <small>
                      {fmt(s.date)} · {s.sender}
                    </small>
                    {s.excerpt}
                  </span>
                </button>
              ))}
            </details>
          ))}
        </details>
      )}
      {d.rule?.map((rule) => (
        <div key={rule.id} className="row wrap">
          <label className="row">
            <input
              type="checkbox"
              checked={rule.enabled}
              onChange={(e) => {
                const next =
                  e.target.checked && rule.effect === "translation"
                    ? authorize(rule)
                    : { ...rule, enabled: e.target.checked };
                if (next) save(next);
              }}
            />
            {rule.title}
          </label>
          <small>
            {rule.effect === "priority"
              ? "优先级 · " + rankLabel(rule.level ?? 2)
              : effects[rule.effect]}{" "}
            {rule.exactSender ? " · 精确地址 " + rule.sender : ""}
            {rule.enabled && rule.nextRun ? " · 下次 " + fmt(rule.nextRun) : ""}
            {rule.expires ? " · 截止 " + fmt(rule.expires) : ""}
          </small>
          <button
            onClick={() => {
              set(rule);
              show(null);
            }}
            className="blue end"
          >
            编辑
          </button>
          <button
            onClick={() => {
              if (confirm("移除此规则？")) save({ ...rule, delete: true });
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      <section className="stack pack">
        <label>
          规则名称
          <input
            placeholder="例如：供应商报价"
            value={r.title}
            onChange={(e) => edit({ title: e.target.value })}
          />
        </label>
        <label>
          应用邮箱
          <select
            value={r.account}
            onChange={(e) => edit({ account: e.target.value })}
          >
            <option value="">全部邮箱</option>
            {d.account.map((a) => (
              <option key={a.id} value={a.id}>
                {a.address}
              </option>
            ))}
          </select>
        </label>
        <label>
          {r.exactSender ? "发件地址（精确匹配）" : "发件人包含"}
          <input
            placeholder="邮箱地址或姓名"
            value={r.sender}
            onChange={(e) => edit({ sender: e.target.value })}
          />
        </label>
        <label>
          主题或正文包含
          <input
            placeholder="至少填写一个条件"
            value={r.phrase}
            onChange={(e) => edit({ phrase: e.target.value })}
          />
        </label>
        <select
          value={r.effect}
          aria-label="规则动作"
          onChange={(e) =>
            edit({
              effect: e.target.value,
              exactSender: e.target.value === "translation" || !!r.exactSender,
            })
          }
        >
          {Object.entries(effects).map(([v, s]) => (
            <option key={v} value={v}>
              {s}
            </option>
          ))}
        </select>
        {r.effect === "translation" && (
          <div className="notice">
            请先授权本地模型翻译。只匹配单个邮箱和完整发件地址，失败后请在原信中手动处理。
          </div>
        )}
        {r.effect === "invoice" && (
          <small>
            仅处理有票据线索的新信，保存原信与 PDF、OFD、XML、JPG 和 PNG
            附件引用，不自动报销。
          </small>
        )}
        {r.effect === "priority" && (
          <label>
            优先级
            <select
              value={r.level ?? 2}
              onChange={(e) => edit({ level: +e.target.value })}
            >
              {levels.map((n, i) => (
                <option key={i} value={i - 1}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
        {r.effect === "digest" && (
          <label>
            按上海时间 17:00 生成，预览最近七天的收件箱和归档
            <select
              value={r.weekday ?? 4}
              onChange={(e) => edit({ weekday: +e.target.value })}
            >
              {Array.from("一二三四五六日").map((n, i) => (
                <option value={i} key={i}>
                  每周{n}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          有效期至（可选）
          <input
            type="datetime-local"
            value={r.expires ? stamp(r.expires) : ""}
            onChange={(e) =>
              edit({ expires: e.target.value ? +new Date(e.target.value) : 0 })
            }
          />
        </label>
        {preview && (
          <details open>
            <summary>匹配 {preview.total} 封 · 预览前 50 封</summary>
            <div className="body">
              {preview.items.map((x: Item) => (
                <p key={x.id}>
                  {x.subject} · {x.skip ? "跳过：" + x.skip : effects[r.effect]}
                </p>
              ))}
            </div>
          </details>
        )}
        <div className="row wrap">
          <button
            className="btn"
            onClick={() =>
              run(async () => show(await api("/rules/preview", r)))
            }
          >
            预览历史
          </button>
          <button
            className="primary"
            disabled={!preview || !r.title.trim()}
            onClick={async () => {
              const next =
                r.effect === "translation"
                  ? authorize(r)
                  : confirm("按预览条件启用规则？")
                    ? { ...r, enabled: true }
                    : undefined;
              if (next && (await save(next, "规则已保存"))) {
                show(null);
                set(blank());
              }
            }}
          >
            保存并启用
          </button>
          <button
            onClick={() => {
              show(null);
              set(blank());
            }}
          >
            重置
          </button>
        </div>
      </section>
      {!!log.length && (
        <details>
          <summary>最近规则执行记录</summary>
          {log.map((x) => (
            <div className="line wrap" key={x.id}>
              {x.rule} · {x.subject}
              {x.task ? " · 已建跟进" : ""}
              {x.field === "priority" ? " · " + rankLabel(x.value) : ""}
              {x.status && <small>{x.status}</small>}
              {x.status === "翻译完成" && !x.undone && (
                <button
                  className="blue"
                  onClick={() =>
                    run(async () =>
                      display({
                        id: x.id,
                        text: (await api("/rules/translation/" + x.id)).text,
                      }),
                    )
                  }
                >
                  查看译文
                </button>
              )}
              {x.status === "翻译完成" && shown?.id === x.id && !x.undone && (
                <p className="body">{shown.text}</p>
              )}
              <button
                className="blue"
                onClick={() =>
                  run(async () => open("read", await api("/mail/" + x.source)))
                }
              >
                原信
              </button>
              {!x.undone ? (
                <button
                  className="end blue"
                  onClick={() =>
                    run(() => api("/rules/undo/" + x.id, {}), "已撤销")
                  }
                >
                  <Undo2 />
                  撤销
                </button>
              ) : (
                <small>已撤销</small>
              )}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

export function Personal() {
  const { d, save, toast } = useApp();
  const [a, edit] = useState(d.account.find((x) => !x.disabled)!);
  const [density, dense] = useState(pref("density", "normal"));
  const [delay, read] = useState(pref("readDelay", 2000));
  const [order, sort] = useState(pref("byTime", false));
  const [quiet, silence] = useState(pref("quiet", false));
  return (
    <div className="stack">
      <label>
        收件列表密度
        <select
          value={density}
          onChange={(e) => {
            remember("density", e.target.value);
            dense(e.target.value);
          }}
        >
          <option value="normal">标准</option>
          <option value="compact">紧凑</option>
          <option value="roomy">宽松</option>
        </select>
      </label>
      <label>
        阅读后标记
        <select
          value={delay}
          onChange={(e) => {
            remember("readDelay", +e.target.value);
            read(+e.target.value);
          }}
        >
          {[-1, -2, 0, 2000, 5000].map((t) => (
            <option key={t} value={t}>
              {t === -2
                ? "离开原信时"
                : t < 0
                  ? "仅手动"
                  : t === 0
                    ? "立即"
                    : t / 1000 + " 秒后"}
            </option>
          ))}
        </select>
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={order}
          onChange={(e) => {
            remember("byTime", e.target.checked);
            sort(e.target.checked);
          }}
        />
        工作台默认按时间排序
      </label>
      <label className="row">
        <input
          type="checkbox"
          checked={quiet}
          onChange={(e) => {
            remember("quiet", e.target.checked);
            silence(e.target.checked);
            window.dispatchEvent(new Event("nas-reminders"));
            if (native)
              reminders(active(d)).catch(() =>
                toast("未更新提醒，请检查系统通知权限"),
              );
          }}
        />
        夜间免打扰（22:00–08:00，本机通知）
      </label>
      <Scenes />
      <ShortcutSettings />
      <h3>发件身份</h3>
      <select
        value={a.id}
        onChange={(e) => edit(d.account.find((x) => x.id === e.target.value)!)}
      >
        {d.account
          .filter((x) => !x.disabled)
          .map((x) => (
            <option value={x.id} key={x.id}>
              {x.address}
            </option>
          ))}
      </select>
      <label>
        新邀请的默认提醒{a.id === "local" ? "（含个人日程）" : ""}
        <select
          value={a.reminderOffset ?? 15}
          onChange={(e) => edit({ ...a, reminderOffset: +e.target.value })}
        >
          {[-1, 0, 1, 5, 10, 15, 30, 60, 1440].map((n) => (
            <option key={n} value={n}>
              {n < 0 ? "不提醒" : n === 0 ? "开始时" : "提前 " + n + " 分钟"}
            </option>
          ))}
        </select>
      </label>
      {Object.entries({
        accountGroup: "邮箱分组（如工作、生活）",
        displayName: "显示名称",
        alias: "服务商已授权的发件别名",
        replyAddress: "指定回复地址 Reply-To",
        signature: "默认签名",
        color: "账号颜色",
      }).map(([k, label]) => (
        <label key={k}>
          {label}
          <input
            type={k === "color" ? "color" : "text"}
            value={a[k] || (k === "color" ? "#395eff" : "")}
            onChange={(e) => edit({ ...a, [k]: e.target.value })}
          />
        </label>
      ))}
      <button className="primary" onClick={() => save(a, "发件身份已更新")}>
        保存发件身份
      </button>
      <Voice
        key={a.id + ":" + (d.account.find((x) => x.id === a.id)?.alias || "")}
        account={d.account.find((x) => x.id === a.id) || a}
        updated={(next) =>
          edit({
            ...a,
            rev: next.rev,
            styles: next.styles,
            policyRev: next.policyRev,
          })
        }
      />
    </div>
  );
}
export function Devices() {
  const { d, run, online } = useApp();
  const [devices, list] = useState<any>(),
    [ops, stats] = useState<any>();
  useEffect(() => {
    if (!online) return;
    api("/devices")
      .then(list)
      .catch(() => {});
    api("/ops")
      .then((x) => stats({ ...x, client: quality() }))
      .catch(() => {});
  }, [d.asof]);
  return (
    <>
      <h3>已配对设备</h3>
      {devices?.items.length ? (
        devices.items.map((x: Item) => (
          <div className="line wrap" key={x.id}>
            <span>
              {x.name}
              {x.id === devices.current ? " · 当前设备" : ""}
              <small>上次连接 {fmt(x.seen)}</small>
            </span>
            <button
              className="danger end"
              onClick={() => {
                if (
                  confirm(
                    "撤销此设备后，它将不能继续同步。已下载的离线副本仍需在设备清除。",
                  )
                )
                  run(() => api("/devices/" + x.id, undefined, "DELETE"));
              }}
            >
              撤销
            </button>
          </div>
        ))
      ) : (
        <small>暂无远程设备。本机直接访问不需要配对。</small>
      )}
      {ops && (
        <details className="kit">
          <summary>服务诊断与空间</summary>
          <p>
            数据库 v{ops.schema} · 已索引 {ops.index} / {ops.messages} 封 ·{" "}
            {ops.files} 个去重对象
          </p>
          <p>
            原信与附件 {bytes(ops.size)} · 磁盘可用 {bytes(ops.free)}
          </p>
          <b>本机体验 · 最近 500 条</b>
          <small>
            按设备类型与浏览器报告的网络分组，单位毫秒。网页提醒为预定时刻到调用通知的延迟；原生仅统计排程耗时，无法确认系统实际展示时间。
          </small>
          {ops.client.map((x: any) => (
            <div className="line wrap" key={x.label}>
              {x.label}
              <small>
                P50 {x.p50} · P95 {x.p95} · {x.n} 次 · {x.failed} 次异常
              </small>
            </div>
          ))}
          <button
            className="blue"
            onClick={() => {
              resetQuality();
              stats({ ...ops, client: [] });
            }}
          >
            清空本机统计
          </button>
          <small>最近 2000 次 API 响应耗时（毫秒，不含客户端网络）</small>
          {ops.stats.map((x: any) => (
            <div key={x.name} className="line wrap">
              {x.name}
              <small>
                P50 {x.p50} · P95 {x.p95} · {x.n} 次 · {x.failed} 次异常
              </small>
            </div>
          ))}
          <button
            className="btn"
            onClick={() =>
              download(
                new Blob([JSON.stringify(ops, null, 2)]),
                filePrefix + "-诊断.json",
              )
            }
          >
            <Download />
            导出诊断
          </button>
        </details>
      )}
    </>
  );
}
