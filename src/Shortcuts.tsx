import { hasAssistant } from "./data";
import { useState } from "react";
import { useApp } from "./ui";
import { pref, remember } from "./Studio";

const defaults = ["c", "/", "j", "k", "p"];
const titles = ["写邮件", "搜索", "下一封", "上一封", "快捷操作"];
export const shortcuts = () => pref("shortcuts", defaults);
export function ShortcutSettings() {
  const { toast } = useApp();
  const [keys, change] = useState(shortcuts);
  const [side, reorder] = useState(pref("side", "right"));
  const [pin, write] = useState(pref("pinSender", ""));
  const [mini, visible] = useState(pref("mini", true));
  return (
    <>
      <details className="kit">
        <summary>自定义工作台</summary>
        <div className="stack">
          <label>
            日程与动态面板
            <select
              value={side}
              onChange={(e) => {
                remember("side", e.target.value);
                reorder(e.target.value);
              }}
            >
              <option value="right">决策优先</option>
              <option value="left">日程优先</option>
              <option value="none">隐藏侧栏</option>
            </select>
          </label>
          <label className="row">
            <input
              type="checkbox"
              checked={mini}
              onChange={(e) => {
                remember("mini", e.target.checked);
                visible(e.target.checked);
              }}
            />
            显示其他待处理邮件
          </label>
          <label>
            优先显示的发件人地址
            <input
              placeholder="多个邮箱用逗号分隔"
              value={pin}
              onChange={(e) => {
                write(e.target.value);
                remember("pinSender", e.target.value);
              }}
            />
          </label>
        </div>
      </details>
      <details className="kit">
        <summary>快捷键与命令搜索</summary>
        <div className="stack">
          <small>
            按 {shortcuts()[4].toUpperCase()} 搜索操作。输入文字时不触发；Esc
            关闭弹窗。
          </small>
          {titles.map((s, i) => (
            <label className="row" key={s}>
              {s}
              <input
                style={{ width: 68 }}
                className="end"
                maxLength={1}
                value={keys[i]}
                onChange={(e) =>
                  change(
                    keys.map((k, j) =>
                      i === j ? e.target.value.toLowerCase() : k,
                    ),
                  )
                }
              />
            </label>
          ))}
          <div className="row wrap">
            <button
              className="btn"
              onClick={() => {
                if (keys.some((k) => !/^[a-z0-9/]$/i.test(k)))
                  return toast("请输入单个字母、数字或 /");
                if (new Set(keys).size !== keys.length)
                  return toast("快捷键重复，请更换");
                remember("shortcuts", keys);
                toast("快捷键已更新");
              }}
            >
              保存快捷键
            </button>
            <button
              onClick={() => {
                change(defaults);
                remember("shortcuts", defaults);
              }}
            >
              恢复默认
            </button>
          </div>
        </div>
      </details>
    </>
  );
}
export function Palette() {
  const { open, go, compose, d, online } = useApp();
  const [q, filter] = useState("");
  const items: [string, () => void][] = [
    ["写邮件", () => compose()],
    [hasAssistant(d, online) ? "今日简报" : "今日概览", () => open("brief")],
    ["发件箱", () => open("out")],
    ["信息中心", () => open("info")],
    ["新建日程", () => open("event")],
    ["批量提醒", () => open("alerts")],
    ["新建跟进", () => open("task")],
    ["同步中心", () => open("sync")],
    ["设置", () => open("settings")],
    ...["工作台", "邮件", "资料库", "日程", "跟进"].map(
      (p): [string, () => void] => [p, () => go(p)],
    ),
  ];
  const matches = items.filter(([t]) => t.includes(q.trim()));
  return (
    <div className="stack">
      <input
        autoFocus
        placeholder="搜索操作或页面"
        value={q}
        onChange={(e) => filter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            matches[0]?.[1]();
          }
        }}
      />
      {matches.map(([t, fn]) => (
        <button key={t} className="line" onClick={fn}>
          {t}
        </button>
      ))}
      {!matches.length && (
        <button className="blue" onClick={() => go("邮件", q)}>
          在邮件中搜索「{q}」
        </button>
      )}
    </div>
  );
}
