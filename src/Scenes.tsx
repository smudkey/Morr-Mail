import { useState } from "react";
import { useApp } from "./ui";
import { prefix, active, alertTimes, canNotify, fmt } from "./data";

const modes = [
  ["work", "工作", "所有已设置的日程提醒"],
  ["rest", "休息", "仅明确标为紧急的日程"],
  ["travel", "旅行", "行程、预约及紧急日程"],
];
export function Scenes() {
  const { d, now } = useApp();
  const [mode, choose] = useState(
    localStorage.getItem(prefix + "scene") || "work",
  );
  const [, render] = useState(0);
  function write(key: string, value: string) {
    localStorage.setItem(prefix + key, value);
    window.dispatchEvent(new Event("nas-reminders"));
    render((x) => x + 1);
  }
  const next = alertTimes(active(d)).filter(
    (e) => e.at > now && canNotify(e, e.at),
  )[0];
  const system = localStorage.getItem(prefix + "system:" + mode) !== "off";
  return (
    <section className="kit stack scenes">
      <b>本机提醒场景</b>
      <div className="tabs wrap">
        {modes.map(([id, label]) => (
          <button
            key={id}
            className={id === mode ? "on" : ""}
            aria-pressed={mode === id}
            onClick={() => {
              choose(id);
              write("scene", id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <small>
        {modes.find((x) => x[0] === mode)?.[2]}。提醒中心始终显示全部日程。
      </small>
      <label className="row">
        <input
          type="checkbox"
          checked={system}
          onChange={(e) =>
            write("system:" + mode, e.target.checked ? "on" : "off")
          }
        />
        此场景使用系统通知
      </label>
      {system && (
        <label className="row">
          <input
            type="checkbox"
            checked={localStorage.getItem(prefix + "urgent:" + mode) === "yes"}
            onChange={(e) =>
              write("urgent:" + mode, e.target.checked ? "yes" : "no")
            }
          />
          紧急日程可跳过应用内夜间免打扰
        </label>
      )}
      <small>
        {system
          ? next
            ? "下一次计划提醒 · " + fmt(next.at) + " · " + next.title
            : "当前场景暂无待提醒日程"
          : "仅在应用内查看"}
        。系统通知仍受设备权限和系统免打扰设置限制。
      </small>
    </section>
  );
}
