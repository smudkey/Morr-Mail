import { useState } from "react";
import {
  api,
  active,
  Item,
  deviceName,
  fmt,
  displayRange,
  viewEvent,
} from "./data";
import { useApp } from "./ui";

export function Alerts({ obj }: { obj?: Item }) {
  const { d, now, run, close, online } = useApp();
  const [choices, change] = useState<number[]>(
    obj
      ? obj.offset < 0
        ? []
        : [obj.offset, ...(obj.extraOffsets || [])]
      : [15],
  );
  const [urgent, emergency] = useState<boolean | undefined>(
    obj ? !!obj.urgentReminder : undefined,
  );
  const [only, scope] = useState(obj?.reminderDevice === deviceName());
  const [q, filter] = useState(""),
    [preview, set] = useState<Item[]>(() => (obj ? [viewEvent(obj)] : []));
  const [unanswered, check] = useState(false),
    [busy, lock] = useState(false);
  const matches = active(d).filter(
    (m) =>
      m.end > now &&
      m.title.toLowerCase().includes(q.trim().toLowerCase()) &&
      (!unanswered || (m.calUid && !m.attendance)),
  );
  async function submit() {
    if (
      !confirm(
        "替换 " +
          preview.length +
          " 场日程的原有提醒？" +
          (choices.length ? "" : "将关闭提醒。"),
      )
    )
      return;
    lock(true);
    const ok = await run(
      () =>
        api("/events/reminders", {
          events: preview.map(({ id, rev }) => ({ id, rev })),
          offsets: choices,
          urgent,
          device: only ? deviceName() : "",
        }),
      "提醒已更新",
    );
    lock(false);
    if (ok) close();
  }
  return (
    <fieldset className="stack" disabled={busy}>
      {!obj && (
        <>
          <input
            placeholder="按会议名称筛选"
            value={q}
            onChange={(e) => {
              filter(e.target.value);
              set([]);
            }}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={unanswered}
              onChange={(e) => {
                check(e.target.checked);
                set([]);
              }}
            />
            仅未答复的邀请
          </label>
          <button
            className="btn"
            disabled={!matches.length || matches.length > 200}
            onClick={() => set(matches)}
          >
            预览 {matches.length} 场未结束日程
          </button>
          {matches.length > 200 && <small>最多 200 场，请缩小范围</small>}
        </>
      )}
      <b>提醒时间 · 可多选</b>
      <label>
        紧急例外
        <select
          value={urgent === undefined ? "keep" : urgent ? "yes" : "no"}
          onChange={(e) =>
            emergency(
              e.target.value === "keep" ? undefined : e.target.value === "yes",
            )
          }
        >
          {!obj && <option value="keep">保留每项原设置</option>}
          <option value="no">常规提醒</option>
          <option value="yes">紧急日程</option>
        </select>
      </label>
      <small>紧急日程可在休息和旅行场景提醒。夜间仍按本机偏好处理。</small>
      <div className="row wrap">
        {[1440, 120, 60, 30, 15, 10, 5, 1, 0].map((n) => (
          <label key={n} className="row btn">
            <input
              type="checkbox"
              checked={choices.includes(n)}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? [...choices, n]
                    : choices.filter((x) => x !== n),
                )
              }
            />
            {n === 0 ? "开始时" : n === 1440 ? "提前一天" : n + " 分钟"}
          </label>
        ))}
      </div>
      <label className="row">
        <input
          type="checkbox"
          checked={only}
          onChange={(e) => scope(e.target.checked)}
        />
        仅在本机提醒
      </label>
      <small>
        不勾选时，同一提醒由首个符合条件的在线网页显示。网页需保持打开；离线及原生设备按本机计划提醒，移动端最多排程最近
        48 条。取消所有时间可关闭提醒。
      </small>
      {preview.map((e) => (
        <div key={e.id} className="line wrap">
          <span className="entry">
            <b>{e.title}</b>
            <small>{displayRange(e)}</small>
            <small>
              新提醒：
              {choices.length
                ? [...choices]
                    .sort((a, b) => b - a)
                    .map(
                      (n) =>
                        fmt(e.start - n * 60000) +
                        (e.start - n * 60000 <= now ? "（已过）" : ""),
                    )
                    .join("、")
                : "关闭"}
            </small>
          </span>
          {!obj && (
            <button onClick={() => set(preview.filter((x) => x.id !== e.id))}>
              排除
            </button>
          )}
        </div>
      ))}
      <button
        className="primary"
        disabled={!preview.length || !online}
        onClick={submit}
      >
        应用到 {preview.length} 场日程
      </button>
    </fieldset>
  );
}
