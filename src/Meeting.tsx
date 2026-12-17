import { localSave, localValue } from "./localStore";
import { useState } from "react";
import { Video, Copy } from "lucide-react";
import { Item, fmt, prefix, viewEvent } from "./data";
import { useApp } from "./ui";

function url(e: Item) {
  const raw =
    String(e.url || "").trim() ||
    String(e.details || "").match(
      /(?:入会链接|会议链接|Join Meeting|Join URL)\s*[:：]?\s*(https:\/\/[^\s<>，。；）)]+)/i,
    )?.[1];
  if (!raw) return "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
  } catch {
    return "";
  }
}
export function Join({
  event,
  className = "btn",
  short = false,
  inside = false,
}: {
  event: Item;
  className?: string;
  short?: boolean;
  inside?: boolean;
}) {
  const { d, online, open, now } = useApp();
  const current = d.event.find((x) => x.id === event.id);
  if (
    !current ||
    current.cancelled ||
    current.attendance === "DECLINED" ||
    viewEvent(current).end <= now
  )
    return null;
  const link = url(current);
  if (!link) return null;
  if (!online || !navigator.onLine)
    return inside ? (
      <small>当前离线，可查阅下方资料。重新连接并同步后可入会。</small>
    ) : (
      <button className={className} onClick={() => open("brief", current)}>
        离线资料
      </button>
    );
  return (
    <a
      className={className}
      href={link}
      target="_blank"
      rel="noreferrer"
      title={new URL(link).hostname}
      aria-label={short ? "加入 " + current.title : undefined}
    >
      <Video />
      {short ? "加入" : inside ? "进入会议" : "加入会议"}
    </a>
  );
}
export function hasLink(e: Item) {
  return !!url(e);
}
function CopyValue({ title, value }: { title: string; value: string }) {
  const { toast } = useApp();
  return (
    <button
      className="blue"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          toast(title + "已复制");
        } catch {
          prompt("请手动复制" + title, value);
        }
      }}
    >
      <Copy />
      复制{title}
    </button>
  );
}
export function Logistics({ event: e, mail }: { event: Item; mail?: Item }) {
  const content = [
    e.details,
    e.place,
    e.title,
    mail?.body?.slice(0, 8000).split(/\n(?:>|-- |On .* wrote:)/)[0],
  ].join("\n");
  const number = content.match(
    /(?:会议号(?:码)?|会议\s*ID|会议室号|meeting\s*(?:id|number))\s*[:：#]?\s*(\d(?:[ -]?\d){5,14})(?![ -]?\d)/i,
  )?.[1];
  const moved = e.previousPlace !== undefined && e.previousPlace !== e.place;
  return (
    <>
      {moved && (
        <div className="notice">
          地点已变更：{e.previousPlace || "未填写"} → {e.place || "未填写"}
        </div>
      )}
      {(number || e.place) && (
        <div className="row wrap">
          {number && (
            <>
              <b>会议号 {number}</b>
              <CopyValue value={number.replace(/\D/g, "")} title="会议号" />
            </>
          )}
          {e.place && <CopyValue title="地点" value={e.place} />}
        </div>
      )}
    </>
  );
}

export function lines(body: string) {
  return body
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((text) => {
      const type = /^(?:待确认|疑问|待定|问题|未确认|待讨论)|[?？]$/.test(text)
        ? "待确认"
        : /^(?:已确认|决定|结论|同意|决议|确认通过)(?:[：:，、\s]|$)/.test(text)
          ? "已确认"
          : /^(行动项|待办|跟进)[:：]/.test(text)
            ? "行动项"
            : "记录";
      const content =
        type === "记录"
          ? text
          : text.replace(/^(?:已确认|结论|待确认|行动项)\s*[:：]\s*/, "");
      return { text, type, content: content || text };
    });
}
function Checkpoint({
  event,
  entries,
}: {
  event: Item;
  entries: { id: string; text: string }[];
}) {
  const { d, toast } = useApp();
  const key = prefix + "prep:" + d.epoch + ":" + event.id;
  const [checks, change] = useState<string[]>(() => {
    try {
      const old = JSON.parse(localValue(key) || "[]");
      return Array.isArray(old) ? old : [];
    } catch {
      return [];
    }
  });
  return (
    <details className="kit">
      <summary>
        会前核对 · {entries.filter((x) => checks.includes(x.id)).length}/
        {entries.length}
      </summary>
      <small>勾选仅保存在本机。安排或相关资料有变化时，请重新核对。</small>
      {entries.map((x) => (
        <label key={x.id} className="row prepCheck">
          <input
            type="checkbox"
            checked={checks.includes(x.id)}
            onChange={(e) => {
              const next = entries
                .map((r) => r.id)
                .filter((k) =>
                  k === x.id ? e.target.checked : checks.includes(k),
                );
              try {
                localSave(key, JSON.stringify(next));
                change(next);
              } catch {
                toast("无法保存本机核对记录");
              }
            }}
          />
          {x.text}
        </label>
      ))}
    </details>
  );
}
export function Preparation({
  event: e,
  mail,
  missing,
}: {
  event: Item;
  mail?: Item;
  missing: number;
}) {
  const { d, open, now } = useApp();
  const series = e.series || e.personalSeries;
  const prior = series
    ? d.event
        .filter(
          (x) =>
            x.id !== e.id &&
            !x.cancelled &&
            (e.series ? x.series === series : x.personalSeries === series) &&
            x.end <= e.start &&
            x.end <= now,
        )
        .sort((a, b) => b.start - a.start)
    : [];
  const previous = prior.find((x) =>
    d.minutes?.some((m) => m.eventId === x.id && m.body?.trim()),
  );
  const notes = previous && d.minutes.find((m) => m.eventId === previous.id);
  const tasks = d.task.filter(
    (t) =>
      !t.done && (t.eventId === e.id || prior.some((x) => x.id === t.eventId)),
  );
  const rows = [{ id: "event:" + e.rev, text: "核对时间、地点与入会方式" }];
  if (e.details) rows.push({ id: "agenda:" + e.rev, text: "确认本次议题" });
  if (mail)
    rows.push({
      id: "mail:" + mail.id + ":" + mail.raw,
      text: "查阅原信及附件",
    });
  if (notes)
    rows.push({
      id: "minutes:" + notes.id + ":" + notes.rev,
      text: "复核上次会议纪要",
    });
  if (tasks.length)
    rows.push({
      id:
        "tasks:" +
        tasks
          .map((t) => t.id + ":" + t.rev)
          .sort()
          .join(","),
      text: "核对 " + tasks.length + " 项未完成跟进",
    });
  return (
    <>
      {e.canReply && !e.attendance && (
        <button className="notice" onClick={() => open("event", e)}>
          尚未答复邀请 · 查看出席选项
        </button>
      )}
      {missing > 0 && (
        <small className="warn">
          还有 {missing} 个所选附件未就绪，请在下方会议离线包中补齐。
        </small>
      )}
      {e.end > now && <Checkpoint event={e} entries={rows} />}
      {notes && previous && (
        <details className="kit">
          <summary>上次纪要 · {fmt(viewEvent(previous).start)}</summary>
          {lines(notes.body).map((x, i) => (
            <div className="line wrap" key={i}>
              <b className="noteType">{x.type}</b>
              {x.content}
            </div>
          ))}
          <button className="blue" onClick={() => open("brief", previous)}>
            查看上次会议与原始纪要
          </button>
        </details>
      )}
      {tasks.length > 0 && (
        <details className="kit">
          <summary>关联跟进 · {tasks.length} 项未完成</summary>
          {tasks.map((t) => (
            <button
              key={t.id}
              className="line wrap"
              onClick={() => open("task", t)}
            >
              {t.title} · {t.person} {fmt(t.due)}
            </button>
          ))}
        </details>
      )}
    </>
  );
}
