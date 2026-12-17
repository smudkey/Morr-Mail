import { Join, Logistics } from "./Meeting";
import { hasAssistant } from "./data";
import { CalendarFile } from "./Host";
import { Slots } from "./Slots";
import { useState } from "react";
import {
  CalendarDays,
  Repeat2,
  MapPin,
  Globe2,
  Mail,
  CheckCircle2,
  Bell,
} from "lucide-react";
import { useApp } from "./ui";
import { Item, api, fmt, displayRange, viewEvent } from "./data";
const labels: Record<string, string> = {
  ACCEPTED: "接受",
  TENTATIVE: "暂定",
  DECLINED: "拒绝",
};

export function Invite({ obj }: { obj: Item }) {
  const { d, online, run, open, save, toast, close } = useApp();
  const e = viewEvent(d.event.find((x) => x.id === obj.id) || obj);
  const [choice, choose] = useState(e.attendance || "TENTATIVE");
  const [busy, lock] = useState(false);
  const a = d.account.find((x) => x.id === e.account);
  const pending = d.deliveries.find(
    (x) => x.rsvp === e.id && ["hold", "sending", "unknown"].includes(x.state),
  );
  const oldVersion = e.rev !== obj.rev;
  async function respond(notify: boolean) {
    if (busy || !a) return;
    if (
      notify &&
      !confirm(
        (a.id === "local"
          ? "仅本地演练，不会对外投递。"
          : "将发送标准日历答复。提交后 10 秒内可撤销。") +
          "\n发件人：" +
          a.address +
          "\n组织者：" +
          e.organizer +
          "\n会议：" +
          e.title +
          "\n" +
          displayRange(e) +
          "\n答复：" +
          labels[choice] +
          (e.recurring ? "（仅本次）" : "") +
          "\n确认提交？",
      )
    )
      return;
    lock(true);
    const ok = await run(
      () =>
        api("/events/" + e.id + "/respond", {
          answer: choice,
          rev: e.rev,
          notify,
          confirmed: notify,
          to: e.organizer,
          from: a.address,
        }),
      notify ? "答复已进入发件箱" : "出席状态已保存，未通知组织者",
    );
    if (ok) {
      if (notify) open("out");
      else close();
    }
    lock(false);
  }
  return (
    <div className="stack invitation">
      <section className="pack stack invite">
        <h2>{e.title}</h2>
        <div className="row">
          <CalendarDays />
          {displayRange(e)}
          {e.allDay ? "" : " · 本地时间"}
        </div>
        {!e.allDay && (
          <small className="row">
            <Globe2 />
            <span>
              {e.timezone} · {e.origin?.slice(5)} –{" "}
              {e.originEnd?.slice(0, 10) === e.origin?.slice(0, 10)
                ? e.originEnd?.slice(11)
                : e.originEnd?.slice(5)}
            </span>
          </small>
        )}
        {e.place && (
          <div className="row">
            <MapPin />
            {e.place}
          </div>
        )}
        {e.recurring && (
          <div className="row">
            <Repeat2 />
            {e.exception ? "本次安排已调整" : "重复会议"} · 操作仅对本次生效
          </div>
        )}
        {e.truncated && <small>已展开前 366 次。</small>}
        {e.previousStart && (
          <small className="warn">原开始时间：{fmt(e.previousStart)}</small>
        )}
        {e.cancelled ? (
          <b className="warn">组织者已取消会议</b>
        ) : (
          e.answered && (
            <span className="good">
              上次答复：{labels[e.answered]} ·{" "}
              {a?.id === "local" ? "仅本地" : fmt(e.answeredAt)}
            </span>
          )
        )}
      </section>
      <div>
        组织者 · {e.organizer || "未提供"}
        <small>收信账号 · {a?.address}</small>
      </div>
      {!!e.attendees?.length && (
        <details>
          <summary>参会人 · {e.attendees.length}</summary>
          <p className="body">{e.attendees.join("、")}</p>
        </details>
      )}
      {!e.cancelled && (
        <Logistics event={e} mail={d.mail.find((m) => m.id === e.source)} />
      )}
      {e.details && <div className="body">{e.details}</div>}
      {oldVersion && !e.cancelled && (
        <div className="notice">
          会议信息已更新。
          <button
            onClick={() => {
              choose(e.attendance || "TENTATIVE");
              open("event", e);
            }}
          >
            核对最新安排
          </button>
        </div>
      )}
      {!e.cancelled && (
        <fieldset className="stack" disabled={busy || oldVersion}>
          <div className="row">
            <b>出席状态</b>
            <small className="end">{labels[e.attendance] || "尚未选择"}</small>
          </div>
          <div className="rsvpChoices">
            {Object.entries(labels).map(([k, label]) => (
              <button
                key={k}
                aria-pressed={k === choice}
                className={k === choice ? "on" : ""}
                onClick={() => choose(k)}
              >
                {k === choice && <CheckCircle2 />}
                {label}
              </button>
            ))}
          </div>
          {pending ? (
            <button className="btn" onClick={() => open("out")}>
              查看发件箱中的答复
            </button>
          ) : (
            <div className="row wrap">
              <button
                className="btn"
                disabled={!online || choice === e.attendance}
                onClick={() => respond(false)}
              >
                仅更新日历
              </button>
              {e.canReply && (
                <button
                  className="primary"
                  disabled={!online || !a?.canSend || choice === e.answered}
                  onClick={() => respond(true)}
                >
                  <Mail />
                  {a?.id === "local" ? "预览本地答复" : "预览并答复"}
                </button>
              )}
            </div>
          )}

          <small>
            {!online
              ? "设备离线，恢复连接后可修改出席状态。"
              : !e.canReply
                ? "此邀请没有匹配当前账号的正式答复地址。"
                : a?.id === "local"
                  ? "本地邮箱只演练答复，不对外发送。"
                  : "仅更新日历不会发信。通知组织者前，会显示收件人和答复内容。"}
          </small>
          <CalendarFile event={e} />
          <Slots event={e} />
          <button className="blue" onClick={() => open("alerts", e)}>
            多次提醒与设备
            {e.extraOffsets?.length
              ? " · 共 " + (1 + e.extraOffsets.length) + " 次"
              : ""}
          </button>
          <label className="row reminderSelect">
            <Bell />
            提醒
            <select
              disabled={!online}
              value={e.offset}
              onChange={async (ev) => {
                const next = { ...e, offset: +ev.target.value };
                await run(
                  async () =>
                    open(
                      "event",
                      await api("/records/event/" + e.id, next, "PUT"),
                    ),
                  "已更新本场提醒",
                );
              }}
            >
              {[-1, 0, 5, 10, 15, 30, 60, 120, 1440].map((n) => (
                <option key={n} value={n}>
                  {n < 0
                    ? "不提醒"
                    : n === 0
                      ? "开始时"
                      : "提前 " + n + " 分钟"}
                </option>
              ))}
            </select>
          </label>
          <div className="row wrap">
            <button className="btn" onClick={() => open("brief", e)}>
              {hasAssistant(d, online)
                ? "会前简报与离线包"
                : "会议资料与离线包"}
            </button>
            <Join event={e} />
          </div>
        </fieldset>
      )}
      {e.external ? (
        <small>
          来自外部日历，仅保存本机出席状态。收到相同版本的邮件邀请后可核对答复资格。
        </small>
      ) : (
        <button
          className="blue"
          onClick={() => {
            const m = d.mail.find((x) => x.id === e.source);
            if (m) open("read", m);
            else run(async () => open("read", await api("/mail/" + e.source)));
          }}
        >
          查看原始邀请
        </button>
      )}
    </div>
  );
}
