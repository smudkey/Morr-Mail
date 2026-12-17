import {filePrefix} from "./platform"
import { nativeStorage } from "./localStore";
import {
  CloudCheck,
  CloudOff,
  RefreshCw,
  Download,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { Health } from "./Health";
import { Choice, Op } from "./sync";
import { fmt, download, day } from "./data";
import { useApp } from "./ui";

const names: Record<string, string> = {
  seen: "已读",
  star: "星标",
  box: "目录",
  promiseRef: "承诺依据",
  repeatDays: "重复提醒天数",
  remindAfter: "下次提醒",
  note: "私人备注",
  deskNote: "跟进备注",
  deskFile: "关联附件",
  deskDevice: "提醒设备",
  lane: "跟进状态",
  person: "负责人",
  eventId: "关联日程",
  done: "完成",
  snooze: "稍后提醒",
  snoozeView: "工作台视图",
  title: "标题",
  due: "截止时间",
  source: "关联原信",
};
const boxes: Record<string, string> = {
  inbox: "收件箱",
  archive: "归档",
  trash: "垃圾箱",
  sent: "已发送",
  remoteDraft: "远端草稿",
};
function label(k: string, v: unknown) {
  if (v == null || v === "") return "未填写";
  if (k === "box") return boxes[String(v)] || String(v);
  if (k === "due" || k === "snooze" || k === "remindAfter")
    return fmt(Number(v));
  if (typeof v === "boolean") return v ? "是" : "否";
  return String(v);
}
function describe(o: Op) {
  if (o.action === "create") return "新建跟进";
  if (o.action === "delete") return "移除跟进";
  return Object.keys(o.patch)
    .map((k) => names[k])
    .join("、");
}
type Props = {
  queue: Op[];
  syncing: boolean;
  phase: string;
  retryAt: number;
  resolve: (op: Op, choice: Choice) => Promise<void>;
  sync: () => void;
};
export function SyncCenter({
  queue,
  syncing,
  resolve,
  sync,
  phase,
  retryAt,
}: Props) {
  const { d, online, refresh, now } = useApp();
  const conflicts = queue.filter((o) => o.conflict);
  const pending = queue.filter((o) => !o.conflict);
  return (
    <div className="stack">
      <section className="pack stack">
        <div className="row">
          <b className="row">
            {online ? <CloudCheck className="good" /> : <CloudOff />}
            {online
              ? "已连接 NAS"
              : navigator.onLine
                ? "NAS 暂不可达"
                : "设备离线"}
          </b>
          <button className="btn end" onClick={refresh} disabled={syncing}>
            <RefreshCw />
            {syncing ? "同步中" : "立即同步"}
          </button>
        </div>
        {syncing ? (
          <small role="status">{phase || "正在连接 NAS…"}</small>
        ) : (
          !online && (
            <small role="status">
              {navigator.onLine && retryAt
                ? "将在 " +
                  Math.max(0, Math.ceil((retryAt - now) / 1000)) +
                  " 秒后重试，也可立即同步。"
                : "联网后自动重试。"}
            </small>
          )
        )}
        <div className="syncStats">
          <div>
            <b>{pending.length}</b>
            <small>待同步</small>
          </div>
          <div>
            <b className={conflicts.length ? "warn" : ""}>{conflicts.length}</b>
            <small>需核对</small>
          </div>
          <div>
            <b>{d.mail.length}</b>
            <small>本机邮件</small>
          </div>
        </div>
        <small>
          {nativeStorage ? "Android 加密数据库" : "浏览器本机数据库"} · 上次
          {d.delta ? "增量同步" : "快照更新"} {fmt(d.asof)} · NAS 共 {d.total}{" "}
          封。草稿及发件仍需手动确认。
        </small>
      </section>
      <details className="kit">
        <summary>本机离线范围 · {d.mail.length} 封</summary>
        <small>
          按最近 500
          封邮件同步，附件需另行固定或加入离线包。已移除的归档快照可在设备设置恢复。
        </small>
        {d.account.map((a) => {
          const rows = d.mail
            .filter((m) => m.account === a.id)
            .map((m) => m.date);
          return (
            <div key={a.id} className="line">
              <span className="entry">
                <b>{a.address}</b>
                <small>
                  {rows.length
                    ? day(Math.min(...rows)) +
                      " 至 " +
                      day(Math.max(...rows)) +
                      " · " +
                      rows.length +
                      " 封"
                    : "暂无缓存"}
                </small>
              </span>
            </div>
          );
        })}
        <small>
          另有 {d.task.length} 项跟进、{d.event.length} 项日程及{" "}
          {d.collection.length} 个资料集。
        </small>
      </details>
      <Health />
      {conflicts.map((o) => {
        const problem = o.conflict!;
        const fields = Object.keys(o.action === "delete" ? o.base : o.patch);
        const canApply = problem.remote && o.action !== "create";
        return (
          <article className="syncIssue stack" key={o.op}>
            <div>
              <b className="row">
                <AlertCircle />
                {problem.reason}
              </b>
              <p>{o.caption}</p>
            </div>
            <div className="compare">
              <b>本机修改</b>
              <b>NAS 记录</b>
              <div>
                {o.action === "delete"
                  ? "移除此跟进"
                  : fields.map((k) => (
                      <p key={k}>
                        {names[k]}：{label(k, o.patch[k])}
                      </p>
                    ))}
              </div>
              <div>
                {problem.remote
                  ? fields.map((k) => (
                      <p key={k}>
                        {names[k]}：{label(k, problem.remote![k])}
                      </p>
                    ))
                  : "此记录已移除或不可用"}
              </div>
            </div>
            <div className="row wrap">
              {canApply && (
                <button className="btn" onClick={() => resolve(o, "local")}>
                  {o.action === "delete" ? "确认移除" : "使用本机版本"}
                </button>
              )}
              {canApply && o.patch.note && problem.remote?.note && (
                <button
                  className="primary"
                  onClick={() => resolve(o, "combine")}
                >
                  保留两条备注
                </button>
              )}
              {!canApply && (
                <button className="btn" onClick={() => resolve(o, "copy")}>
                  另存为跟进
                </button>
              )}
              <button
                onClick={() => {
                  if (confirm("放弃这次本机修改，保留 NAS 上的内容？"))
                    resolve(o, "remote");
                }}
              >
                保留 NAS 版本
              </button>
            </div>
          </article>
        );
      })}
      {pending.length > 0 && (
        <div>
          {pending.map((o) => (
            <div className="line" key={o.op}>
              <span>
                <b>{o.caption}</b>
                <small>
                  {describe(o)} · {fmt(o.time)}
                </small>
              </span>
              <small className="end">
                {conflicts.some((x) => x.id === o.id) ? "等待核对" : "待同步"}
              </small>
            </div>
          ))}
        </div>
      )}
      {queue.length ? (
        <button
          className="btn"
          onClick={() =>
            download(
              new Blob([JSON.stringify(queue, null, 2)], {
                type: "application/json",
              }),
              filePrefix+"-本机待处理记录.json",
            )
          }
        >
          <Download />
          导出本机待处理记录
        </button>
      ) : (
        <div className="row good">
          <CheckCircle2 />
          本机没有待同步的修改
        </div>
      )}
      <div className="row">
        <h3>邮箱收信</h3>
        <button className="btn end" onClick={sync} disabled={!online}>
          同步邮箱
        </button>
      </div>
      {d.account.map((a) => (
        <div className="line" key={a.id}>
          <span>
            {a.address}
            <small>
              {a.status}
              {a.lastSuccess ? " · " + fmt(a.lastSuccess) : ""}
            </small>
          </span>
        </div>
      ))}
    </div>
  );
}
