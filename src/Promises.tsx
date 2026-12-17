import { useEffect, useState } from "react";
import { useApp } from "./ui";
import { api, Item, fmt, fresh, shiftDay } from "./data";
import { appointment } from "./Slots";

function proposal(m: Item) {
  const raw = m.body.slice(0, 8000).split(/\n(?:>|-- |On .* wrote:)/)[0];
  const lines: string[] = raw.split(/[。；\n]/).filter((x: string) => x.trim());
  const phrase =
    lines.find((s) => /转交|改由|改为|延期|改期/.test(s)) ||
    lines.find((s) => /承诺|负责|提交|交付|发送|提供|确认|反馈/.test(s)) ||
    lines[0] ||
    m.subject;
  const owner = phrase.match(
    /(?:改由|转交给?|交由|负责人\s*[:：]|由)\s*([\p{L}·]{1,15}?)(?=负责|提交|交付|于|在|跟进|处理|[，,。\s]|$)/u,
  )?.[1];
  const ours = m.sent || m.box === "sent";
  const self = /我方|我们|本人|我将|我会/.test(phrase);
  const other = /请你|贵方|贵司|请您|你们/.test(phrase);
  const person =
    owner ||
    (self
      ? ours
        ? "我"
        : m.sender
      : other
        ? ours
          ? m.toList?.[0] || "对方"
          : "我"
        : "");
  const due = appointment({
    ...m,
    subject: "",
    body: phrase.split(/改为|改至|延至|改期至/).pop(),
  }).start;
  const title = phrase.match(
    /(?:交付|提供|提交|发送|寄出|完成|反馈|确认|交接)\s*[^，,。；\n]{1,80}/,
  )?.[0];
  return { person, due, title, phrase };
}
export function promiseTask(m: Item) {
  const p = proposal(m);
  return fresh("task", {
    source: m.id,
    promiseRef: m.id,
    lane: "promise",
    title: p.title || m.subject,
    due: p.due,
    person: p.person,
    done: false,
    repeatDays: 0,
  });
}
function Proof({ id, label }: { id: string; label: string }) {
  const { d, online } = useApp();
  const [loaded, set] = useState<Item>();
  const m = d.mail.find((m) => m.id === id) || loaded;
  useEffect(() => {
    let live = true;
    if (online && !m && id)
      api("/mail/" + id)
        .then((x) => {
          if (live) set(x);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [online, id]);
  return (
    <section>
      <b>{label}</b>
      {m ? (
        <>
          <small>
            {fmt(m.date)} · {m.sender} · {m.subject}
          </small>
          <div>{proposal(m).phrase}</div>
          <details>
            <summary>查看原文</summary>
            <p className="body">{m.body}</p>
          </details>
        </>
      ) : (
        <small>当前未取得原信</small>
      )}
    </section>
  );
}

export function PromiseReview({
  m,
  update,
}: {
  m: Item;
  update: (x: Item) => void;
}) {
  const { d, online } = useApp();
  const saved = d.task.find((x) => x.id === m.id);
  const pending = saved?.promisePending;
  const [remote, set] = useState<Item>();
  const latest =
    pending &&
    (d.mail.find((x) => x.id === pending) ||
      (remote?.id === pending ? remote : undefined));
  useEffect(() => {
    let live = true;
    if (pending && !latest && online)
      api("/mail/" + pending)
        .then((x) => {
          if (live) set(x);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [pending, online]);
  const p = latest && proposal(latest);
  const applied = pending === m.promiseRef;
  return (
    <div className="kit stack">
      <b>双方承诺 · 请按原文核对</b>
      <div className="proofPair">
        <Proof
          key={saved?.promiseRef || m.promiseRef}
          id={saved?.promiseRef || m.promiseRef}
          label="原依据"
        />
        {pending && <Proof key={pending} id={pending} label="新回复" />}
      </div>
      {p && (
        <div className="notice stack">
          <b>可能的变更</b>
          <div>
            负责人：{saved?.person || "未指定"} → {p.person || "未识别"}
          </div>
          <div>
            截止：{saved?.due ? fmt(saved.due) : "未指定"} →{" "}
            {p.due ? fmt(p.due) : "未识别"}
          </div>
          <div>
            交付：{saved?.title} → {p.title || "未识别"}
          </div>
          {applied ? (
            <small>新依据已选，保存后生效。</small>
          ) : (
            <>
              <button
                className="blue"
                onClick={() =>
                  update({
                    ...m,
                    promiseRef: pending,
                    person: p.person || m.person,
                    due: p.due || m.due,
                    title: p.title || m.title,
                    remindAfter: 0,
                  })
                }
              >
                采用已识别变更
              </button>
              <button onClick={() => update({ ...m, promiseRef: pending })}>
                记录新依据，保留原安排
              </button>
            </>
          )}
        </div>
      )}
      <small>按设备时区解析明确日期和时间，未识别的内容请手动填写。</small>
      <label>
        提醒中心重复周期
        <select
          value={m.repeatDays || 0}
          onChange={(e) =>
            update({ ...m, repeatDays: +e.target.value, remindAfter: 0 })
          }
        >
          {[0, 1, 3, 7].map((n) => (
            <option key={n} value={n}>
              {n ? "每 " + n + " 天" : "持续显示"}
            </option>
          ))}
        </select>
      </label>
      {m.remindAfter > 0 && <small>下次提醒 · {fmt(m.remindAfter)}</small>}
      <label className="row">
        <input
          type="checkbox"
          checked={!!m.done}
          onChange={(e) =>
            update({ ...m, done: e.target.checked, remindAfter: 0 })
          }
        />
        已在线下完成
      </label>
      {saved?.promiseHistory?.map((t: Item, i: number) => (
        <details key={i}>
          <summary>
            历史 · {t.person} · {fmt(t.due)} · {t.title}
          </summary>
          <Proof key={t.promiseRef} id={t.promiseRef} label="当时依据" />
        </details>
      ))}
    </div>
  );
}
export function RepeatReminder({ task: t }: { task: Item }) {
  const { now, save } = useApp();
  if (t.lane !== "promise" || !t.repeatDays) return null;
  return (
    <button
      className="blue"
      onClick={() =>
        save(
          { ...t, remindAfter: shiftDay(now, t.repeatDays) },
          "已安排下次提醒",
        )
      }
    >
      已查看 · {t.repeatDays} 天后再提醒
    </button>
  );
}
