import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  ReceiptText,
  Package,
  ArrowUpRight,
  ChevronDown,
  CheckCircle2,
} from "lucide-react";
import { useApp, Empty } from "./ui";
import { Item, active, fmt, stamp, api, Failure } from "./data";
import { overlaps, rangeLabel } from "./conflicts";

type Fact = {
  key: string;
  id: string;
  rev: number;
  tab: string;
  account: string;
  subject: string;
  sender: string;
  address: string;
  date: number;
  kind: string;
  status: string;
  reference: string;
  period: string;
  amounts: string[];
  numbers: string[];
  time: number;
  timeText: string;
  place: string;
  preview: string;
  attachments: number;
};
const when = (t: number) => (t ? stamp(t).replace("T", " ") : "待填写");
const settled = (x: Fact) =>
  ["已扣款", "退款", "已取消", "已退货或取消"].includes(x.status);
function Evidence({ x }: { x: Fact }) {
  const { d, run, open } = useApp();
  return (
    <button
      className="line wrap traceRow"
      onClick={() =>
        run(async () =>
          open(
            "read",
            d.mail.find((m) => m.id === x.id) || (await api("/mail/" + x.id)),
          ),
        )
      }
    >
      <span className="entry">
        <b>{x.subject}</b>
        <small>
          {when(x.date)} · {x.status}
          {x.attachments > 0 ? " · " + x.attachments + " 个附件" : ""}
        </small>
        <small>{x.preview}</small>
      </span>
      <ArrowUpRight />
    </button>
  );
}

function Track({ rows, update }: { rows: Fact[]; update: () => void }) {
  const x = rows[0];
  const { d, now, online, run, open, toast, refresh } = useApp();
  const travel = x.tab === "行程",
    bill = x.tab === "账单";
  const track = d.tracker?.find((t) => t.id === x.key);
  const linked = (travel ? d.event : d.task).find((t) => t.id === track?.link);
  const existing = linked && !linked.cancelled && !linked.done;
  const finished = track?.state === "closed";
  const changed = !!track && track.source !== x.id;
  const prior = rows.slice(1).find((r) => r.time);
  const proposed =
    (!changed && linked ? (travel ? linked.start : linked.due) : 0) ||
    x.time ||
    (!travel ? prior?.time : 0) ||
    0;
  const revision = [d.epoch, x.id, x.rev, track?.rev, linked?.rev].join(":");
  const [baseline, freeze] = useState("");
  const stale = baseline !== revision;
  const [editing, edit] = useState(false),
    [busy, lock] = useState(false);
  const [title, name] = useState(""),
    [date, setDate] = useState(""),
    [end, until] = useState(""),
    [place, locate] = useState(""),
    [offset, warn] = useState(30);
  const start = +new Date(date),
    stop = +new Date(end);
  const conflict =
    travel && start && stop
      ? active(d).filter((m) =>
          overlaps(m, {
            id: linked?.id || "",
            rev: 0,
            kind: "event",
            start,
            end: stop,
          }),
        )
      : [];
  const num = rows.map((r) => r.reference).find(Boolean);
  const money = rows.find((r) => r.amounts.length)?.amounts || [];
  const Icon = travel ? CalendarDays : bill ? ReceiptText : Package;
  const label = travel ? "日程" : "跟进";
  const closeLabel = bill ? "核销账单" : travel ? "结束行程" : "停止追踪";
  function begin() {
    freeze(revision);
    name((changed ? x.subject : linked?.title || x.subject).slice(0, 200));
    setDate(proposed ? stamp(proposed) : "");
    const duration = linked ? linked.end - linked.start : 3600000;
    until(travel && proposed ? stamp(proposed + duration) : "");
    locate(
      !changed && linked ? linked.place || "" : x.place || linked?.place || "",
    );
    warn(linked?.offset ?? 30);
    edit(true);
  }
  async function act(action: string) {
    if (action === "track" && stale) return toast("资料已更新，请重新载入安排");
    if (
      action === "track" &&
      (!start || !title.trim() || (travel && !(stop > start)))
    )
      return toast("请核对标题和起止时间");
    if (
      action === "close" &&
      !confirm(
        closeLabel +
          "？" +
          (existing
            ? "关联" + label + "也会" + (travel ? "取消" : "标为完成") + "。"
            : "") +
          "保留所有原信与历史。",
      )
    )
      return;
    const data = {
      action,
      tab: x.tab,
      key: x.key,
      rev: x.rev,
      version: track?.rev || 0,
      linkRev: linked?.rev || 0,
      time: start,
      end: stop,
      title,
      place,
      offset,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    lock(true);
    const ok = await run(async () => {
      const send = (extra = {}) => api("/life/" + x.id, { ...data, ...extra });
      try {
        await send();
      } catch (e) {
        if (
          e instanceof Failure &&
          e.status === 409 &&
          e.message.startsWith("时间重叠：")
        ) {
          if (!confirm(e.message + "\n确认仍按此时间保存？")) return;
          await send({ allowConflict: true });
        } else throw e;
      }
      edit(false);
      toast(
        action === "track"
          ? label + "已保存"
          : action === "close"
            ? "已结束，保留原始资料"
            : "已重新开启，请按需设置提醒",
      );
    });
    if (!ok) {
      update();
      await refresh();
    }
    lock(false);
  }
  const status = finished ? (bill ? "已核销" : "已结束") : x.status;
  return (
    <article className="lifeCard">
      <div className="row">
        <Icon />
        <small>
          {x.kind}
          {x.period ? " · " + x.period : ""}
          {num ? " · " + num : ""}
        </small>
        <span
          className={
            "lifeState end " + (finished || settled(x) ? "resolved" : "")
          }
        >
          {status}
        </span>
      </div>
      <h3>{x.subject}</h3>
      <small>
        {x.sender} · {d.account.find((a) => a.id === x.account)?.address}
      </small>
      {money.length > 0 && <b className="lifeAmount">{money.join(" · ")}</b>}
      {x.time > 0 && (
        <div>
          {when(x.time)}
          {x.place ? " · " + x.place : ""}
        </div>
      )}
      {x.tab === "订单" && (
        <small>
          {[...new Set(rows.flatMap((r) => r.numbers))]
            .filter((n) => n !== num)
            .join(" · ")}
        </small>
      )}
      {changed && (
        <div className="notice">
          {finished
            ? "结束后又收到通知，未恢复提醒。"
            : "有新通知，请核对后更新" + label + "。"}
          {prior && x.time > 0 && prior.time !== x.time
            ? "原时间：" + when(prior.time)
            : ""}
        </div>
      )}
      {linked && (
        <button
          className="blue"
          onClick={() => open(travel ? "event" : "task", linked)}
          disabled={travel && linked.cancelled}
        >
          {existing
            ? "当前" + label + " · " + when(travel ? linked.start : linked.due)
            : label + "已结束"}
          <ArrowUpRight />
        </button>
      )}
      <details>
        <summary>来源与变化 · {rows.length} 封</summary>
        {rows.map((r) => (
          <Evidence key={r.id} x={r} />
        ))}
        {track?.history?.map((h: Item, i: number) => (
          <small key={i}>
            {fmt(h.at)} ·{" "}
            {h.action === "close"
              ? "已结束"
              : h.action === "reopen"
                ? "已恢复"
                : "已设为 " + when(h.time)}{" "}
            · {h.status}
          </small>
        ))}
      </details>
      <fieldset disabled={busy || !online} className="stack">
        {editing ? (
          <div className="stack lifeForm">
            <label>
              标题
              <input value={title} onChange={(e) => name(e.target.value)} />
            </label>
            <label>
              {travel ? "开始时间" : bill ? "缴费截止时间" : "到期或跟进时间"}
              <input
                type="datetime-local"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            {travel && (
              <>
                <label>
                  结束时间
                  <input
                    type="datetime-local"
                    value={end}
                    onChange={(e) => until(e.target.value)}
                  />
                </label>
                <label>
                  地点
                  <input
                    value={place}
                    onChange={(e) => locate(e.target.value)}
                  />
                </label>
                <label>
                  提醒
                  <select
                    value={offset}
                    onChange={(e) => warn(+e.target.value)}
                  >
                    {[
                      ...new Set([
                        -1,
                        0,
                        15,
                        30,
                        60,
                        120,
                        1440,
                        linked?.offset ?? 30,
                      ]),
                    ].map((n) => (
                      <option key={n} value={n}>
                        {n < 0
                          ? "关闭"
                          : n === 0
                            ? "开始时"
                            : "提前 " + n + " 分钟"}
                      </option>
                    ))}
                  </select>
                </label>
                {conflict.map((m) => (
                  <small className="warn" key={m.id}>
                    时间冲突 · {m.title} {rangeLabel(m.start, m.end, true)}
                  </small>
                ))}
              </>
            )}
            <small>
              原信线索：{x.timeText || "未明确"}。
              {travel ? "默认预留一小时，" : "跟进将显示在时间轴和提醒中心，"}
              请按设备时区核对。{start < now ? "时间已过。" : ""}
            </small>
            <div className="row wrap">
              {stale && (
                <div role="alert" className="notice">
                  原信或关联安排已更新。重新载入会替换上方未保存的修改。
                  <button className="blue" onClick={begin}>
                    重新载入安排
                  </button>
                </div>
              )}
              <button
                disabled={stale}
                className="primary"
                onClick={() => act("track")}
              >
                保存{label}
              </button>
              <button onClick={() => edit(false)}>取消</button>
            </div>
          </div>
        ) : (
          <div className="row wrap">
            {finished ? (
              <button className="btn" onClick={() => act("reopen")}>
                恢复追踪
              </button>
            ) : (
              <>
                <button className="btn" onClick={begin}>
                  {existing ? "更新" : "设置"}
                  {label}
                </button>
                <button className="blue end" onClick={() => act("close")}>
                  <CheckCircle2 />
                  {closeLabel}
                </button>
              </>
            )}
          </div>
        )}
      </fieldset>
    </article>
  );
}

export function LifePanel({
  tab,
  account,
  q,
  focus,
  clear,
}: {
  focus: string;
  clear: () => void;
  tab: string;
  account: string;
  q: string;
}) {
  const { d, online } = useApp();
  const [data, set] = useState<Fact[]>(),
    [failed, error] = useState(false),
    [round, retry] = useState(0),
    [filter, pick] = useState("全部"),
    [limit, more] = useState(15);
  useEffect(() => {
    let alive = true;
    error(false);
    if (online)
      api("/life?" + new URLSearchParams({ tab, account }))
        .then((x) => {
          if (alive) set(x);
        })
        .catch(() => {
          if (alive) {
            error(true);
            set(undefined);
          }
        });
    return () => {
      alive = false;
    };
  }, [tab, account, d.checkpoint, d.epoch, online, round]);
  const local = !online || !data;
  const groups = useMemo(() => {
    const pool = new Map<string, Fact[]>();
    const source: Fact[] = !local
      ? data!
      : d.mail
          .filter(
            (m) =>
              ["inbox", "archive"].includes(m.box) &&
              (!account || m.account === account),
          )
          .sort((a, b) => b.date - a.date || b.arrival - a.arrival)
          .flatMap((m) => (m.life || []).filter((x: Fact) => x.tab === tab));
    for (const x of source) {
      const list = pool.get(x.key) || [];
      list.push(x);
      pool.set(x.key, list);
    }
    const term = q.trim().toLowerCase();
    return [...pool.values()].filter((list) =>
      list.some((x) =>
        [
          x.sender,
          x.address,
          x.subject,
          x.preview,
          x.reference,
          x.period,
          ...x.numbers,
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
      ),
    );
  }, [q, data, d.mail, local, account, tab]);
  const rows = groups.filter((g) => {
    if (focus && focus !== g[0].key) return false;
    const t = d.tracker?.find((t) => t.id === g[0].key);
    if (filter === "已结束") return t?.state === "closed";
    if (filter === "待核对")
      return (
        t?.state !== "closed" &&
        (!t ||
          t.source !== g[0].id ||
          t.state === "open" ||
          !(tab === "行程" ? d.event : d.task).some(
            (m) => m.id === t.link && !m.cancelled && !m.done,
          ))
      );
    return true;
  });
  return (
    <section className="stack lifePanel">
      <div className="row wrap">
        <b>
          {tab}记录 · {rows.length}
        </b>
        {["全部", "待核对", "已结束"].map((x) => (
          <button
            key={x}
            className={x === filter ? "chosen" : ""}
            onClick={() => {
              clear();
              pick(x);
              more(15);
            }}
          >
            {x}
          </button>
        ))}
      </div>
      <small>
        {local ? "本机快照 · " + fmt(d.asof) : "近期 2000 封收件和归档"} ·
        同一邮箱与发件人的明确编号{tab === "账单" ? "或账期" : ""}
        归组。时间按北京时间提取，以原信为准。
      </small>
      {focus && (
        <button className="blue" onClick={clear}>
          查看此邮箱全部{tab}
        </button>
      )}
      {failed && (
        <button className="blue" onClick={() => retry(round + 1)}>
          未能获取完整列表，重试
        </button>
      )}
      {rows.slice(0, limit).map((list) => (
        <Track key={list[0].key} rows={list} update={() => retry(round + 1)} />
      ))}
      {rows.length > limit && (
        <button className="btn" onClick={() => more(limit + 15)}>
          查看更多
        </button>
      )}
      {!rows.length && <Empty>暂无匹配的{tab}记录</Empty>}
    </section>
  );
}
