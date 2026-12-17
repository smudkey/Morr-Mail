import { standalone } from "./platform";
import { useEffect, useState } from "react";
import { useApp, Files } from "./ui";
import { Item, FileRef, api, bytes, Data, native } from "./data";

export function remindHere(d: Data, t: Item, now: number) {
  if (t.lane === "promise" && t.remindAfter > now) return false;
  if (t.lane !== "desktop" || !t.deskDevice) return true;
  return t.deskDevice === "browser"
    ? !native
    : t.deskDevice === (d.currentDevice || "local");
}
export function Handoff({
  m,
  update,
}: {
  m: Item;
  update?: (m: Item) => void;
}) {
  const { d, online, now } = useApp();
  const [devices, set] = useState<Item[]>([]);
  const [loaded, load] = useState<Item>();
  const source = d.mail.find((x) => x.id === m.source) || loaded;
  useEffect(() => {
    let live = true;
    if (!standalone && online && update)
      api("/devices")
        .then((r) => {
          if (live) set(r.items);
        })
        .catch(() => {});
    if (online && !source && m.source)
      api("/mail/" + m.source)
        .then((r) => {
          if (live) load(r);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [online, m.source, !!update]);
  const files: FileRef[] = source?.files || [];
  const file = files.find((f, i) => m.deskFile === i + ":" + f.hash);
  const current = d.currentDevice || "local";
  const options = new Map([
    ["", "全部设备"],
    ["browser", "仅网页版"],
    ["local", "本地服务浏览器"],
  ]);
  for (const x of devices) options.set(x.id, x.name + " · " + x.id.slice(-5));
  if (!options.has(current)) options.set(current, "当前配对设备");
  if (m.deskDevice && !options.has(m.deskDevice))
    options.set(
      m.deskDevice,
      online ? "未找到设备，请重新选择" : "已选配对设备",
    );
  if (!update)
    return (
      <div className="handoff">
        {m.deskDevice && (
          <small>
            {remindHere(d, m, now) ? "在此设备提醒" : "在其他设备提醒"}
          </small>
        )}
        {m.deskNote && (
          <details>
            <summary>私人备注</summary>
            <p className="body">{m.deskNote}</p>
          </details>
        )}
        {source && file && (
          <>
            <small>
              {file.name} · 版本 {file.hash.slice(0, 12)}
            </small>
            <Files m={{ ...source, files: [file] }} />
          </>
        )}
        {m.deskFile && !file && (
          <small>当前未取得指定版本，请联网核对原信</small>
        )}
      </div>
    );
  return (
    <div className="kit stack">
      <b>回电脑处理</b>
      {!standalone && (
        <>
          <label>
            提醒设备
            <select
              value={m.deskDevice || ""}
              onChange={(e) => update({ ...m, deskDevice: e.target.value })}
            >
              {[...options].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                  {current === id ? "（当前）" : ""}
                </option>
              ))}
            </select>
          </label>
          <small>仅影响提醒中心。所有设备仍可从跟进列表打开。</small>
        </>
      )}
      {!!(files.length || m.deskFile) && (
        <label>
          指定附件版本
          <select
            value={m.deskFile || ""}
            onChange={(e) => update({ ...m, deskFile: e.target.value })}
          >
            <option value="">仅关联原信</option>
            {m.deskFile && !file && (
              <option value={m.deskFile}>原版本暂不可用</option>
            )}
            {files.map((f, i) => (
              <option key={i} value={i + ":" + f.hash}>
                {f.name} · {bytes(f.size)} · {f.hash.slice(0, 12)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        私人处理备注
        <textarea
          value={m.deskNote || ""}
          maxLength={64000}
          placeholder="只随跟进同步，不加入邮件"
          onChange={(e) => update({ ...m, deskNote: e.target.value })}
        />
      </label>
    </div>
  );
}
