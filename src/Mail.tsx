import { filePrefix } from "./platform";
import {
  RecipientGroups,
  ReviewText,
  Placeholder,
  TablePicture,
} from "./WriteTools";
import { ReviewButton } from "./ReplyQueue";
import { Mailboxes, Identity } from "./Identity";
import { Priority } from "./Priority";
import { Evidence, Findings } from "./Evidence";
import { promiseTask } from "./Promises";
import { scheduleLabel, unresolved } from "./Schedule";
import { changesSince, NewEvidence } from "./Case";
import { Groups, Partitions } from "./Grouping";
import { Thread } from "./Conversation";
import { RecentList } from "./RecentList";
import { day, shiftDay, tagsOf } from "./data";
import { DraftPreview, questionsOf, pendingQuestion } from "./DraftCheck";
import { SearchHit } from "./SearchHit";
import { ReceiptList, VerifyDelivery } from "./Delivery";
import { compareFacts, extractedFacts } from "./Review";
import { CitationPicker, citation, isCitation, draggedId } from "./Desk";
import { Shelf, Shelve } from "./Shelf";
import { Tools, ReaderBody, pref, remember } from "./Studio";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { set, get } from "./localStore";
import {
  Archive,
  Star,
  Trash2,
  Send,
  Paperclip,
  Plus,
  Download,
  Reply,
  Forward,
  Clock3,
} from "lucide-react";
import {
  api,
  put,
  fmt,
  stamp,
  displayRange,
  viewEvent,
  Item,
  fresh,
  FileRef,
  actions,
  routeFor,
  modelConsent,
  upload,
  download,
  cachedFile,
  keepDraft,
  clearDraft,
  checkReview,
  prefix,
} from "./data";
import { appointment } from "./Slots";
import { Avatar, Empty, Files, FileButton, useApp } from "./ui";
const folders: Record<string, string> = {
  inbox: "收件箱",
  star: "星标",
  draft: "草稿",
  out: "发件箱",
  remoteDraft: "远端草稿",
  sent: "已发送",
  archive: "归档",
  trash: "垃圾箱",
  all: "全部",
};
const states: Record<string, string> = {
  reviewed: "已核对",
  accepted: "已接受",
  hold: "待发送",
  sending: "提交中",
  failed: "失败",
  unknown: "结果未知",
  partial: "部分接受",
  cancelled: "已撤销",
};
import { OnDevice } from "./OnDevice";
import { EdgeModel } from "./EdgeModel";
import { OfflineDelivery, PendingReceipt, SubmitLocal } from "./Direct";
export function Outbox({ local }: { local: Item[] }) {
  const { d, now, run, open } = useApp();
  const reviews = local.filter((x) => x.review);
  return d.deliveries.length || reviews.length ? (
    <>
      {reviews.map((x) => (
        <div key={x.id} className="line wrap">
          <span>
            <b>{x.subject || "无主题"}</b>
            <small>
              本机待复核 · {fmt(x.edited)} · {x.files.length} 个附件
            </small>
          </span>
          <button className="btn end" onClick={() => open("compose", x)}>
            核对内容
          </button>
        </div>
      ))}
      {d.deliveries.map((r) => (
        <div className="line wrap deliveryRow" key={r.id}>
          <span>
            <b>{r.subject || "无主题"}</b>
            <small>
              {fmt(r.due)} ·{" "}
              {r.state === "unknown" && r.offlineUntil > now
                ? "手机已领取，等待回执"
                : states[r.state]}{" "}
              {r.offlineUntil > now && r.state === "unknown" ? "" : r.result}
              {r.wireSize
                ? " · 编码 " + r.wireSize.toLocaleString() + " 字节"
                : ""}
            </small>
          </span>
          <ReceiptList row={r} />
          {r.directOwner && <OfflineDelivery row={r} />}
          {r.directOwner && <PendingReceipt row={r} />}
          {r.state === "unknown" && <VerifyDelivery row={r} />}
          {r.retryId &&
            d.draft.some((x) => x.id === r.retryId && !x.locked) && (
              <button
                className="btn"
                onClick={() =>
                  open(
                    "compose",
                    d.draft.find((x) => x.id === r.retryId),
                  )
                }
              >
                仅补发失败地址
              </button>
            )}
          {r.state === "unknown" && r.offlineUntil + 120000 > now ? (
            <small>
              离线发送权保留至 {fmt(r.offlineUntil)}，到期两分钟后可人工核对。
            </small>
          ) : (
            r.state === "unknown" && (
              <div className="row wrap">
                {(r.evidence && JSON.parse(r.evidence).found
                  ? [true]
                  : [true, false]
                ).map((sent) => (
                  <button
                    className="btn"
                    key={String(sent)}
                    onClick={() => {
                      if (
                        confirm(
                          sent
                            ? "已核实服务商接受了邮件，关闭此发件任务？"
                            : r.rsvp
                              ? "已核实未发出，关闭此记录？可从日程重新答复。"
                              : "已核实未发出，恢复草稿？不会自动重发。",
                        )
                      )
                        run(
                          () =>
                            api("/send-intents/" + r.id + "/review", { sent }),
                          "核对完成",
                        );
                    }}
                  >
                    {sent ? "确认已发" : "确认未发"}
                  </button>
                ))}
              </div>
            )
          )}
          {r.state === "hold" && r.directOwner && <SubmitLocal row={r} />}
          {r.state === "hold" && (
            <button
              className="btn end"
              onClick={() =>
                run(
                  async () => {
                    const draft = await api(
                      "/send-intents/" + r.id + "/cancel",
                      {},
                    );
                    if (!r.rsvp) open("compose", draft);
                  },
                  r.hostMethod
                    ? "已撤销会议通知"
                    : r.rsvp
                      ? "已撤销会议答复"
                      : "已撤销，已恢复草稿",
                )
              }
            >
              撤销{" "}
              {r.due - now > 60000
                ? fmt(r.due)
                : Math.max(0, Math.ceil((r.due - now) / 1000)) + "s"}
            </button>
          )}
        </div>
      ))}
    </>
  ) : (
    <Empty>暂无投递记录</Empty>
  );
}
function followMail(tasks: Item[], m: Item) {
  return (
    tasks.find(
      (t) =>
        t.source === m.id &&
        !t.done &&
        ["waiting", "partial", "review"].includes(t.lane),
    ) ||
    tasks.find((t) => t.source === m.id && !t.done) ||
    fresh("task", {
      title: m.subject,
      source: m.id,
      lane: "waiting",
      person: m.box === "sent" ? m.to : m.sender,
      due: Date.now() + 86400000,
      done: false,
    })
  );
}
export function Inbox({ query, local }: { query: string; local: Item[] }) {
  const { d, now, open, compose, online, run, save, stage, toast, queue } =
    useApp();
  const [folder, choose] = useState(
      query ? "all" : location.hash === "#drafts" ? "draft" : "inbox",
    ),
    [account, filter] = useState(""),
    [q, setQ] = useState(query.trim()),
    [remote, results] = useState<Item[] | null>(null);
  useEffect(() => {
    if (location.hash === "#drafts")
      history.replaceState(null, "", location.pathname + location.search);
  }, []);
  const [selected, select] = useState<string[]>([]),
    [undo, revert] = useState<{ before: Item; after: Item }[]>([]);
  const [offset, move] = useState(0),
    [total, count] = useState(0),
    [snapshot, asOf] = useState(0),
    [onlyUnread, unread] = useState(false),
    [onlyFiles, filesOnly] = useState(false),
    [from, dateFrom] = useState(""),
    [until, dateUntil] = useState("");
  const [label, partition] = useState(""),
    [mode, group] = useState("");
  const grouped = folder === "inbox" && !!mode;
  const [period, range] = useState(""),
    [oldest, sort] = useState(false);
  const today = +new Date(day(now) + "T00:00");
  const after =
    period === "month"
      ? +new Date(day(now).slice(0, 7) + "-01T00:00")
      : period
        ? shiftDay(today, 1 - Number(period))
        : from
          ? +new Date(from + "T00:00")
          : 0;
  const before = period
    ? shiftDay(today, 1)
    : until
      ? +new Date(until + "T24:00")
      : 0;
  const views = pref<any[]>("views", []).filter((v) => v.account === account);
  const storeViews = (list: any[]) => {
    remember("views", [
      ...list.slice(0, 20),
      ...pref<any[]>("views", []).filter((x) => x.account !== account),
    ]);
  };
  const filterKey = JSON.stringify([
    q,
    account,
    folder,
    onlyUnread,
    onlyFiles,
    after,
    before,
    oldest,
    label,
  ]);
  const size = 60;
  useEffect(() => {
    select([]);
    move(0);
    results(null);
  }, [filterKey]);
  useEffect(() => {
    let alive = true;
    if (
      !online ||
      queue.some((op) => op.kind === "mail") ||
      folder === "out" ||
      folder === "draft"
    ) {
      results(null);
      return;
    }
    const params = new URLSearchParams({
      q,
      account,
      box: folder,
      limit: String(size),
      cursor: String(offset),
      unread: String(onlyUnread),
      files: String(onlyFiles),
      after: String(after),
      before: String(before),
      page: "true",
      oldest: String(oldest),
      label,
    });
    const timer = setTimeout(
      () =>
        api("/search?" + params)
          .then((res) => {
            if (!alive) return;
            if (!res.items.length && offset > 0) {
              move(Math.max(0, offset - size));
              return;
            }
            results(res.items);
            count(res.total);
            asOf(res.snapshotAt || 0);
          })
          .catch(() => {
            if (alive) {
              results(null);
              toast("仅搜索本地缓存");
            }
          }),
      180,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [filterKey, offset, online, d.asof, queue.length]);
  const localRows = d.mail.filter(
    (m) =>
      (!account || m.account === account) &&
      (folder === "all" || (folder === "star" ? m.star : m.box === folder)) &&
      (!onlyUnread || !m.seen) &&
      (!label || tagsOf(m.tags).includes(label)) &&
      (!onlyFiles || m.files.length) &&
      (!after || m.date >= after) &&
      (!before || m.date < before) &&
      [
        m.sender,
        m.subject,
        m.body,
        m.address,
        m.note,
        m.tags,
        m.summary,
        m.category,
        m.to,
        ...m.files.map((f: FileRef) => f.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  if (oldest)
    localRows.sort((a, b) => a.date - b.date || a.id.localeCompare(b.id));
  const mails = remote || localRows.slice(offset, offset + size);
  const amount = remote ? total : localRows.length;
  const turn = (next: number) => {
    move(next);
    select([]);
    results(null);
  };
  const chosen = mails.filter((m) => selected.includes(m.id));
  const anchor = useRef("");
  const [actionsFor, revealActions] = useState("");
  useEffect(() => {
    if (!actionsFor) return;
    const frame = requestAnimationFrame(() =>
      document
        .querySelector(".mailEntry .mailCommands")
        ?.scrollIntoView({ block: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [actionsFor]);
  const gesture = useRef<{
    id: string;
    x: number;
    y: number;
    pointer: number;
  } | null>(null);
  const skipClick = useRef({ id: "", until: 0 });
  useEffect(() => revealActions(""), [folder, q, account, offset]);
  function actionsKey(e: React.KeyboardEvent, id: string) {
    if (e.key === "Escape" && actionsFor === id) {
      revealActions("");
      e.currentTarget.querySelector<HTMLButtonElement>(".mailrow")?.focus();
    } else if (e.key === "F10" && e.shiftKey) {
      e.preventDefault();
      revealActions(id);
      const el = e.currentTarget;
      requestAnimationFrame(() =>
        el.querySelector<HTMLButtonElement>(".mailCommands button")?.focus(),
      );
    }
  }
  async function markBatch(seen: boolean) {
    const changes = chosen
      .filter((x) => !!x.seen !== seen)
      .map((before) => ({ before, after: { ...before, seen } }));
    if (
      changes.length &&
      (await stage(changes, seen ? "已标为已读" : "已标为未读"))
    ) {
      revert(
        changes.map(({ before, after }) => ({
          before: after,
          after: { ...before, seen: !!before.seen },
        })),
      );
      select([]);
    }
  }
  async function batch(box: string) {
    if (
      !confirm(
        "将选中的 " +
          chosen.length +
          " 封邮件移至" +
          folders[box] +
          "？仅更改 NAS 副本。",
      )
    )
      return;
    if (!online || queue.length) {
      if (
        await stage(
          chosen.map((before) => ({ before, after: { ...before, box } })),
        )
      ) {
        revert(chosen.map((after) => ({ after, before: { ...after, box } })));
        select([]);
      }
      return;
    }
    await run(async () => {
      let next = await api("/batch", {
        items: chosen.map((m) => ({ ...m, box })),
      });
      revert(
        next.map((m: Item, i: number) => ({
          before: m,
          after: { ...m, box: chosen[i].box },
        })),
      );
      select([]);
    }, "已移动");
  }
  const [detail, read] = useState<Item>();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width:1000px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(min-width:1000px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => read(undefined), [filterKey, offset, mode]);
  const preview = mails.find((m) => m.id === detail?.id) || mails[0];

  const clearFilters = () => {
    range("");
    sort(false);
    partition("");
    unread(false);
    filesOnly(false);
    dateFrom("");
    dateUntil("");
    setQ("");
    filter("");
    choose("all");
    group("");
  };
  return (
    <div className="hubMail workspace">
      <div className="row wrap">
        <h2>邮件</h2>
        <small>
          {d.mail.filter((m) => m.box === "inbox" && !m.seen).length} 封未读
        </small>
        <button className="primary end" onClick={() => compose()}>
          <Plus />
          写邮件
        </button>
      </div>
      <details className="mailTools">
        <summary>更多工具</summary>
        <div className="row wrap">
          <button className="blue" onClick={() => open("desk")}>
            多邮件工作区
          </button>
          <button className="blue" onClick={() => open("info")}>
            信息中心
          </button>
          <label className="btn">
            导入 EML
            <input
              hidden
              type="file"
              accept=".eml"
              multiple
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                e.target.value = "";
                if (files.length)
                  run(async () => {
                    for (const f of files) await upload(f, true);
                  }, "已导入本地邮箱");
              }}
            />
          </label>
        </div>
      </details>
      <div className="hubFolders">
        <div className="tabs">
          {["inbox", "unread", "star", "sent", "archive"].map((k) => (
            <button
              key={k}
              className={
                (
                  k === "unread"
                    ? folder === "inbox" && onlyUnread
                    : folder === k && !(k === "inbox" && onlyUnread)
                )
                  ? "on"
                  : ""
              }
              onClick={() => {
                choose(k === "unread" ? "inbox" : k);
                unread(k === "unread");
              }}
            >
              {k === "unread"
                ? "未读"
                : k === "archive"
                  ? "已归档"
                  : folders[k]}
            </button>
          ))}
        </div>
        <select
          className="compact"
          aria-label="邮件目录"
          value={folder}
          onChange={(e) => {
            choose(e.target.value);
            unread(false);
          }}
        >
          {Object.entries(folders).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        {!["draft", "out"].includes(folder) && (
          <input
            type="search"
            placeholder="搜索主题、联系人、正文、附件"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        )}
      </div>
      {folder === "out" ? (
        <Outbox local={local} />
      ) : folder === "draft" ? (
        <>
          {[
            ...local,
            ...d.draft.filter(
              (x) => !local.some((l) => l.id === x.id) && !x.locked,
            ),
          ].map((m) => (
            <button
              key={m.id}
              className="line"
              onClick={() => open("compose", m)}
            >
              {m.subject || "无主题"} · {m.to}{" "}
              {local.includes(m)
                ? m.review
                  ? " · 本机待复核"
                  : " · 本机草稿"
                : ""}
            </button>
          ))}
          {!local.length && !d.draft.some((x) => !x.locked) && (
            <Empty>暂无草稿</Empty>
          )}
        </>
      ) : (
        <>
          <details
            className="hubAdvanced"
            open={selected.length > 0 || undo.length > 0 || undefined}
          >
            <summary>
              高级筛选与批量操作{" "}
              {selected.length > 0 ? " · 已选 " + selected.length : ""}
            </summary>
            <div className="row wrap filters">
              <select
                value={account}
                onChange={(e) => {
                  filter(e.target.value);
                  partition("");
                }}
              >
                <option value="">全部邮箱</option>
                <Mailboxes />
              </select>
            </div>
            <details className="kit">
              <summary>最近使用与已存筛选</summary>
              <RecentList account={account} />
              <div className="row wrap">
                <b>
                  已存筛选 ·{" "}
                  {account
                    ? d.account.find((x) => x.id === account)?.address
                    : "全部邮箱"}
                </b>
                <button
                  className="btn end"
                  onClick={() => {
                    const view = {
                      q,
                      account,
                      folder,
                      onlyUnread,
                      onlyFiles,
                      from,
                      until,
                      period,
                      oldest,
                      label,
                    };
                    storeViews([
                      view,
                      ...views.filter(
                        (v) => JSON.stringify(v) !== JSON.stringify(view),
                      ),
                    ]);
                    toast("当前视图已保存");
                  }}
                >
                  保存当前条件
                </button>
              </div>
              {views.map((v, i) => (
                <div className="line wrap" key={i}>
                  <button
                    className="entry"
                    onClick={() => {
                      setQ(v.q);
                      choose(v.folder);
                      unread(v.onlyUnread);
                      filesOnly(v.onlyFiles);
                      dateFrom(v.from);
                      dateUntil(v.until);
                      range(v.period || "");
                      sort(!!v.oldest);
                      partition(v.label || "");
                    }}
                  >
                    {folders[v.folder]} {v.label ? " · " + v.label : ""} ·{" "}
                    {v.q || "全部"}{" "}
                    {v.period === "month"
                      ? "本月"
                      : v.period
                        ? "近 " + v.period + " 天"
                        : v.from + " " + v.until}{" "}
                    {v.onlyUnread ? "未读" : ""} {v.onlyFiles ? "有附件" : ""}{" "}
                    {v.oldest ? "最早优先" : "最新优先"}
                  </button>
                  <button
                    className="blue"
                    onClick={() => {
                      storeViews(views.filter((_, k) => k !== i));
                      toast("已移除此筛选");
                    }}
                  >
                    移除
                  </button>
                </div>
              ))}
            </details>
            <Partitions
              key={account}
              account={account}
              value={label}
              set={partition}
            />
            <div className="row wrap searchOptions">
              {folder === "inbox" && (
                <select
                  className="compact"
                  aria-label="邮件归组"
                  value={mode}
                  onChange={(e) => {
                    group(e.target.value);
                    select([]);
                  }}
                >
                  <option value="">逐封显示</option>
                  <option value="sender">按发件人归组</option>
                  <option value="subject">按主题归组</option>
                  <option value="project">按项目标签归组</option>
                </select>
              )}
              <label className="row">
                <input
                  type="checkbox"
                  checked={onlyUnread}
                  onChange={(e) => unread(e.target.checked)}
                />
                未读
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={onlyFiles}
                  onChange={(e) => filesOnly(e.target.checked)}
                />
                有附件
              </label>
              <details>
                <summary>
                  日期范围
                  {period === "month"
                    ? " · 本月"
                    : period
                      ? " · 近 " + period + " 天"
                      : from || until
                        ? " · 已筛选"
                        : ""}
                </summary>
                <label>
                  滚动范围
                  <select
                    value={period}
                    onChange={(e) => {
                      range(e.target.value);
                      dateFrom("");
                      dateUntil("");
                    }}
                  >
                    <option value="">固定日期</option>
                    <option value="7">近 7 天</option>
                    <option value="30">近 30 天</option>
                    <option value="month">本月</option>
                  </select>
                </label>
                <div className="row wrap">
                  <label>
                    从
                    <input
                      type="date"
                      disabled={!!period}
                      value={from}
                      onChange={(e) => dateFrom(e.target.value)}
                    />
                  </label>
                  <label>
                    至
                    <input
                      type="date"
                      disabled={!!period}
                      value={until}
                      onChange={(e) => dateUntil(e.target.value)}
                    />
                  </label>
                </div>
              </details>
              <button className="blue" onClick={() => sort(!oldest)}>
                {oldest ? "最早优先" : "最新优先"}
              </button>
              {(label ||
                onlyFiles ||
                onlyUnread ||
                from ||
                until ||
                period ||
                oldest ||
                q ||
                account) && (
                <button
                  className="blue end"
                  onClick={() => {
                    range("");
                    sort(false);
                    partition("");
                    unread(false);
                    filesOnly(false);
                    dateFrom("");
                    dateUntil("");
                    setQ("");
                    filter("");
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
            <div className="row wrap">
              {!grouped && (
                <>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={!!mails.length && chosen.length === mails.length}
                      onChange={(e) =>
                        select(e.target.checked ? mails.map((m) => m.id) : [])
                      }
                    />
                    全选本页 · {mails.length}
                  </label>
                  <button
                    className="blue"
                    onClick={() =>
                      open(
                        "jobs",
                        fresh("jobs", {
                          scope: {
                            q,
                            account,
                            box: folder,
                            unread: onlyUnread,
                            files: onlyFiles,
                            label,
                            after,
                            before,
                          },
                          total: amount,
                          blocked:
                            !remote || queue.some((op) => op.kind === "mail"),
                          description: [
                            folders[folder],
                            label,
                            d.account.find((x) => x.id === account)?.address ||
                              "全部邮箱",
                            q,
                            onlyFiles ? "有附件" : "",
                            onlyUnread ? "未读" : "",
                            period === "month"
                              ? "本月"
                              : period
                                ? "近 " + period + " 天"
                                : from,
                            until,
                          ]
                            .filter(Boolean)
                            .join(" · "),
                        }),
                      )
                    }
                  >
                    跨页批量任务
                  </button>
                  {chosen.length > 0 && (
                    <>
                      <small>已选 {chosen.length}</small>
                      <ReviewButton list={chosen} local={local} selected />
                      <button
                        onClick={() => markBatch(chosen.some((x) => !x.seen))}
                      >
                        {chosen.some((x) => !x.seen) ? "批量已读" : "批量未读"}
                      </button>
                      {chosen.length === 1 && (
                        <button
                          onClick={() =>
                            select(
                              mails
                                .filter(
                                  (x) =>
                                    x.address === chosen[0].address &&
                                    x.account === chosen[0].account,
                                )
                                .map((x) => x.id),
                            )
                          }
                        >
                          本页同一发件人
                        </button>
                      )}
                      <button
                        onClick={() =>
                          batch(
                            folder === "archive" || folder === "trash"
                              ? "inbox"
                              : "archive",
                          )
                        }
                      >
                        <Archive />
                        {folder === "archive" || folder === "trash"
                          ? "移回收件箱"
                          : "归档"}
                      </button>
                      <button onClick={() => batch("trash")}>
                        <Trash2 />
                        移至垃圾箱
                      </button>
                      <button
                        onClick={() =>
                          run(async () =>
                            download(
                              await api(
                                "/exports",
                                { ids: chosen.map((m) => m.id) },
                                "POST",
                                true,
                              ),
                              filePrefix + ".zip",
                            ),
                          )
                        }
                      >
                        <Download />
                        导出
                      </button>
                    </>
                  )}
                  {!!undo.length && (
                    <button
                      className="blue"
                      onClick={() =>
                        stage(undo, "已撤销").then((ok) => {
                          if (ok) revert([]);
                        })
                      }
                    >
                      撤销批量操作
                    </button>
                  )}
                </>
              )}
              <div className="row wrap paging end">
                <small>
                  {remote
                    ? "NAS"
                    : "本地缓存 " +
                      d.mail.length +
                      " / " +
                      d.total +
                      " 封"}{" "}
                  · 匹配 {amount} 封
                  {q.trim() &&
                    (remote && snapshot
                      ? " · 索引快照 " + fmt(snapshot)
                      : !remote
                        ? " · 本机快照 " + fmt(d.asof)
                        : "")}
                </small>
                <button
                  className="end"
                  hidden={amount <= size}
                  disabled={!offset}
                  onClick={() => turn(Math.max(0, offset - size))}
                >
                  上一页
                </button>
                <span hidden={amount <= size}>
                  {Math.floor(offset / size) + 1} /{" "}
                  {Math.max(1, Math.ceil(amount / size))}
                </span>
                <button
                  hidden={amount <= size}
                  disabled={offset + size >= amount}
                  onClick={() => turn(offset + size)}
                >
                  下一页
                </button>
              </div>
            </div>
          </details>
          <div
            className={
              "hubSplit" + (!grouped && wide && mails.length ? " dual" : "")
            }
          >
            <div className="hubMailList">
              {grouped ? (
                <Groups list={mails} mode={mode} />
              ) : (
                mails.map((m) => (
                  <div
                    key={m.id}
                    className={
                      "line mailEntry density-" +
                      pref("density", "normal") +
                      (wide && preview?.id === m.id ? " viewing" : "")
                    }
                    onKeyDown={(e) => actionsKey(e, m.id)}
                  >
                    <label className="checkMail">
                      <input
                        aria-label={"选择" + m.subject}
                        type="checkbox"
                        checked={selected.includes(m.id)}
                        onChange={(e) => {
                          const a = mails.findIndex(
                              (x) => x.id === anchor.current,
                            ),
                            b = mails.indexOf(m);
                          const ids =
                            (e.nativeEvent as MouseEvent).shiftKey && a >= 0
                              ? mails
                                  .slice(Math.min(a, b), Math.max(a, b) + 1)
                                  .map((x) => x.id)
                              : [m.id];
                          anchor.current = m.id;
                          select(
                            e.target.checked
                              ? [...new Set([...selected, ...ids])]
                              : selected.filter((id) => !ids.includes(id)),
                          );
                        }}
                      />
                    </label>
                    <button
                      title="星标"
                      aria-pressed={!!m.star}
                      onClick={() => save({ ...m, star: !m.star })}
                    >
                      <Star fill={m.star ? "#ffbf35" : "none"} />
                    </button>
                    <button
                      className={"mailrow " + (!m.seen ? "unread" : "")}
                      onPointerDown={(e) => {
                        skipClick.current = { id: "", until: 0 };
                        gesture.current =
                          e.pointerType === "touch" && e.isPrimary
                            ? {
                                id: m.id,
                                x: e.clientX,
                                y: e.clientY,
                                pointer: e.pointerId,
                              }
                            : null;
                      }}
                      onPointerCancel={() => (gesture.current = null)}
                      onPointerUp={(e) => {
                        const start = gesture.current;
                        gesture.current = null;
                        if (
                          !start ||
                          start.id !== m.id ||
                          start.pointer !== e.pointerId
                        )
                          return;
                        const dx = e.clientX - start.x,
                          dy = e.clientY - start.y;
                        if (
                          Math.abs(dx) >= 54 &&
                          Math.abs(dx) > Math.abs(dy) * 1.6
                        ) {
                          skipClick.current = {
                            id: m.id,
                            until: performance.now() + 800,
                          };
                          revealActions(dx < 0 ? m.id : "");
                        }
                      }}
                      onClick={(e) => {
                        if (
                          e.detail &&
                          skipClick.current.id === m.id &&
                          performance.now() < skipClick.current.until
                        )
                          return;
                        revealActions("");
                        if (wide) read(m);
                        else open("read", m);
                      }}
                    >
                      <Avatar m={m} />
                      <span>
                        <b>{m.box === "sent" ? m.to : m.sender}</b>
                        <small>{fmt(m.date)}</small>
                      </span>
                      <span>
                        <b>
                          {m.tags && <span className="badge">{m.tags}</span>}{" "}
                          {m.subject}
                        </b>
                        {q.trim() ? (
                          <SearchHit
                            mail={m}
                            term={q.trim()}
                            source={
                              (d.account.find((a) => a.id === m.account)
                                ?.address || "未知邮箱") +
                              " · " +
                              folders[m.box]
                            }
                          />
                        ) : (
                          <small>{m.body.slice(0, 120)}</small>
                        )}
                      </span>
                      {m.files.length > 0 && <Paperclip />}
                    </button>
                    <button
                      className="mailMore"
                      aria-label={"更多操作：" + m.subject}
                      title="快捷操作 · Shift + F10"
                      aria-expanded={actionsFor === m.id}
                      onClick={() =>
                        revealActions(actionsFor === m.id ? "" : m.id)
                      }
                    >
                      •••
                    </button>
                    {actionsFor === m.id && (
                      <div className="row wrap mailCommands">
                        <button
                          className="blue"
                          onClick={() => {
                            revealActions("");
                            compose(m);
                          }}
                        >
                          回复
                        </button>
                        <button
                          onClick={() =>
                            save({ ...m, seen: !m.seen }).then((ok) => {
                              if (ok) revealActions("");
                            })
                          }
                        >
                          {m.seen ? "标为未读" : "标为已读"}
                        </button>
                        {m.box === "inbox" && (
                          <button
                            onClick={() =>
                              save(
                                { ...m, snooze: Date.now() + 3600000 },
                                "已稍后 1 小时",
                              ).then((ok) => {
                                if (ok) revealActions("");
                              })
                            }
                          >
                            稍后 1 小时
                          </button>
                        )}
                        {["inbox", "archive"].includes(m.box) && (
                          <button
                            onClick={() =>
                              save(
                                {
                                  ...m,
                                  box:
                                    m.box === "archive" ? "inbox" : "archive",
                                },
                                "已更新目录",
                              ).then((ok) => {
                                if (ok) revealActions("");
                              })
                            }
                          >
                            {m.box === "archive" ? "移回收件箱" : "归档"}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
              {!mails.length && (
                <Empty>
                  {!remote && d.total > d.mail.length
                    ? "本机未匹配，联网后会补搜 NAS"
                    : "没有匹配的邮件"}
                  <button className="blue" onClick={clearFilters}>
                    查看全部
                  </button>
                </Empty>
              )}
            </div>
            {!grouped && wide && preview && (
              <section className="hubRead" key={preview.id}>
                <div className="row wrap">
                  <button
                    className="end"
                    onClick={() => save({ ...preview, star: !preview.star })}
                  >
                    <Star fill={preview.star ? "#fcba35" : "none"} />
                    {preview.star ? "已星标" : "星标"}
                  </button>
                  {["archive", "inbox"].includes(preview.box) && (
                    <button
                      onClick={() =>
                        save({
                          ...preview,
                          box: preview.box === "inbox" ? "archive" : "inbox",
                        })
                      }
                    >
                      {preview.box === "inbox" ? "归档" : "移回收件箱"}
                    </button>
                  )}
                  <button
                    className="blue"
                    onClick={() => open("read", preview)}
                  >
                    展开原信
                  </button>
                </div>
                <h2>{preview.subject}</h2>
                <div className="row">
                  <Avatar m={preview} />
                  <div>
                    {preview.sender || preview.to}
                    <small>{fmt(preview.date)}</small>
                  </div>
                </div>
                <div className="body">{preview.body}</div>
                <Files m={preview} />
                <div className="row wrap">
                  <button className="primary" onClick={() => compose(preview)}>
                    回复
                  </button>
                  <button
                    className="btn"
                    onClick={() => open("task", followMail(d.task, preview))}
                  >
                    加入跟进
                  </button>
                  {!preview.seen && (
                    <button
                      className="blue"
                      onClick={() => save({ ...preview, seen: true })}
                    >
                      标为已读
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
function EventLinks({ mid }: { mid: string }) {
  const { d, open } = useApp();
  const events = d.event
    .filter((x) => x.source === mid && x.calUid)
    .map(viewEvent)
    .sort((a, b) => a.start - b.start);
  if (!events.length) return null;
  return (
    <section className="pack stack inviteList">
      <b>会议邀请 · {events.length} 场</b>
      {events.map((e) => (
        <button key={e.id} className="line" onClick={() => open("event", e)}>
          <span>
            {e.title}
            <small>{displayRange(e)}</small>
          </span>
          <b className="end blue">{e.cancelled ? "已取消" : "查看与答复"}</b>
        </button>
      ))}
    </section>
  );
}
export function Reader({ obj }: { obj: Item }) {
  const { d, open, run, compose, online, save, toast, close, stage } = useApp();
  const m = d.mail.find((x) => x.id === obj.id) || obj;
  const linked = d.task.filter((t) => t.source === m.id);
  const outstanding = linked.filter((t) => !t.done);
  const followup = outstanding.length === 1 ? outstanding[0] : undefined;
  const [text, setText] = useState(""),
    [note, edit] = useState(m.note || ""),
    [action, setAction] = useState("");
  const a = d.account.find((x) => x.id === m.account)!;
  const leaving = useRef(false),
    latest = useRef({ m, save });
  latest.current = { m, save };
  useEffect(
    () => () => {
      const { m, save } = latest.current;
      if (
        pref<number>("readDelay", 2000) === -2 &&
        !leaving.current &&
        !m.seen &&
        !localStorage.getItem("revoked")
      )
        void save({ ...m, seen: true }, undefined, m);
    },
    [m.id],
  );
  useEffect(() => {
    const delay = pref("readDelay", 2000);
    if (m.seen || delay < 0) return;
    const timer = setTimeout(
      () => save({ ...m, seen: true }, undefined, m),
      delay,
    );
    return () => clearTimeout(timer);
  }, [m.rev, online, m.seen]);
  const noteBase = useRef<Item | null>(null);
  useEffect(() => {
    if (!noteBase.current) edit(m.note || "");
  }, [m.note]);
  const [picked, pick] = useState<string[]>([]);
  const [findings, show] = useState<Findings>({}),
    [asking, wait] = useState(false);
  const enabled = Object.entries(actions).filter(
    ([k]) => online && routeFor(d, a.id, k),
  );
  const candidates: FileRef[] =
    a.allowText && enabled.length
      ? m.files.filter(
          (f: FileRef) => f.size <= 65536 && /\.(txt|csv|md)$/i.test(f.name),
        )
      : [];
  const attachments = candidates.filter((f) => picked.includes(f.hash));
  useEffect(() => {
    setText("");
    pick([]);
  }, [a.policyRev]);
  const answer = useRef<HTMLElement>(null);
  const reveal = () =>
    requestAnimationFrame(() =>
      answer.current?.scrollIntoView({ block: "start" }),
    );
  async function analyze(key: string) {
    if (
      key === "summary" &&
      !attachments.length &&
      m.subject.length + m.body.length <= 120
    ) {
      setAction(key);
      setText(
        "短邮件 · 直接显示原文，未调用模型。\n" + m.subject + "\n" + m.body,
      );
      show({});
      reveal();
      return;
    }
    const styleInfo = key === "reply" && a.styles?.[a.address];
    const cfg = routeFor(d, a.id, key);
    if (!cfg) {
      toast("请先在设置中分配模型");
      return;
    }
    if (
      !confirm(
        "将此邮件标题和正文发送至 " +
          modelConsent(d, a, key, cfg).destination +
          " 用于" +
          actions[key] +
          "？" +
          (attachments.length
            ? "\n附加文本：" + attachments.map((f) => f.name).join("、")
            : "不含附件。") +
          (styleInfo ? "\n附写作偏好：" + styleInfo.profile : ""),
      )
    )
      return;
    wait(true);
    await run(async () => {
      const result = await api("/agent", {
        structured: ["summary", "brief", "task"].includes(key),
        id: m.id,
        rev: m.rev,
        action: key,
        identity: a.address,
        useStyle: !!styleInfo,
        ...modelConsent(d, a, key, cfg).fields,
        policyRev: a.policyRev || 0,
        attachments: attachments.map((f) => f.hash),
      });
      setAction(key);
      setText(result.text);
      show(result);
      reveal();
      pick([]);
      if (key === "translate" && !attachments.length)
        await set(
          prefix +
            "translation:" +
            m.id +
            ":" +
            cfg.id +
            ":" +
            cfg.rev +
            ":" +
            (a.policyRev || 0),
          result.text,
        );
    });
    wait(false);
  }
  const trans =
    routeFor(d, a.id, "translate") ||
    d.model.find((x) => x.id === a.routes?.translate);
  useEffect(() => {
    if (trans)
      get(
        prefix +
          "translation:" +
          m.id +
          ":" +
          trans.id +
          ":" +
          trans.rev +
          ":" +
          (a.policyRev || 0),
      ).then((s) => {
        if (s) {
          show({});
          setAction("translate");
          setText(s);
        }
      });
  }, [trans?.id, trans?.rev, a.policyRev]);
  return (
    <div className="stack">
      <h2>{m.subject}</h2>
      <div className="row">
        <Avatar m={m} />
        <div>
          {m.sender} · {m.address}
          <small>
            收件人：{m.to} · {fmt(m.date)}
            {m.cc && " · 抄送：" + m.cc}
            {m.replyTo?.length > 0 && " · 回复至：" + m.replyTo.join(", ")}
          </small>
        </div>
      </div>
      <div className="row wrap">
        <button className="primary" onClick={() => compose(m)}>
          <Reply />
          回复
        </button>
        <button className="btn" onClick={() => compose(m, "", false, true)}>
          回复全部
        </button>
        <button className="btn" onClick={() => compose(m, "", true)}>
          <Forward />
          转发
        </button>
        <button
          className="btn"
          onClick={() => open("task", followMail(d.task, m))}
        >
          <Clock3 />
          {outstanding.length ? "查看跟进" : "跟进"}
        </button>
        <button className="btn" onClick={() => open("task", promiseTask(m))}>
          记录承诺
        </button>
        <button className="btn" onClick={() => open("event", appointment(m))}>
          建日程
        </button>
        <button
          onClick={async () => {
            leaving.current = true;
            if (await save({ ...m, seen: !m.seen })) close();
            else leaving.current = false;
          }}
        >
          {m.seen ? "标为未读" : "已读"}
        </button>
      </div>
      <button className="blue" onClick={() => open("desk", m)}>
        在工作区打开
      </button>
      <EventLinks mid={m.id} />
      <Priority mail={m} />
      <Thread mail={m} />
      <ReaderBody m={m} />
      <LocalFacts mail={m} />
      <EdgeModel key={m.id} mail={m} />
      <OnDevice mail={m} />
      <Files m={m} />
      <Shelve entries={[{ mid: m.id, rev: m.rev }]} />
      <details className="kit">
        <summary>加入专题资料集</summary>
        <small>加入原信正文。附件可在资料库单独选择。</small>
        {d.collection.map((g) => {
          const key = m.id + "/mail",
            added = g.members.includes(key);
          return (
            <div className="line wrap" key={g.id}>
              {g.title}
              <button
                className="btn end"
                disabled={!online}
                onClick={() =>
                  save(
                    {
                      ...g,
                      members: added
                        ? g.members.filter((x: string) => x !== key)
                        : [...g.members, key],
                    },
                    added ? "已移出资料集" : "原信已加入",
                  )
                }
              >
                {added ? "移出原信" : "加入原信"}
              </button>
            </div>
          );
        })}
        <button
          className="blue"
          onClick={() =>
            open(
              "collection",
              fresh("collection", {
                title: m.subject,
                members: [m.id + "/mail"],
              }),
            )
          }
        >
          用此邮件新建资料集
        </button>
      </details>
      {candidates.length > 0 && (
        <details className="pack">
          <summary>模型可读附件 · 已选 {attachments.length} 份</summary>
          {candidates.map((f, i) => (
            <label className="row" key={i}>
              <input
                type="checkbox"
                checked={picked.includes(f.hash)}
                disabled={picked.length >= 4 && !picked.includes(f.hash)}
                onChange={(e) =>
                  pick(
                    e.target.checked
                      ? [...picked, f.hash]
                      : picked.filter((h) => h !== f.hash),
                  )
                }
              />
              {f.name}
            </label>
          ))}
          <small>本次调用时仅附加所选文件的前 2000 字符。</small>
        </details>
      )}
      <div className="row wrap">
        {enabled.map(([k, v]) => (
          <button
            className="blue"
            key={k}
            disabled={asking}
            onClick={() => analyze(k)}
          >
            {v}
          </button>
        ))}
      </div>
      {asking && <small role="status">正在核对原信…</small>}
      {text && (
        <section
          ref={answer}
          className="suggest body"
          style={{ scrollMarginTop: 72 }}
        >
          <b>
            {actions[action]} · 请核对原信
            <button className="end" onClick={() => setText("")}>
              收起
            </button>
          </b>
          {findings.claims?.length ? (
            <Evidence result={findings} documents={[m]} />
          ) : action === "translate" ? (
            <div className="translationPair">
              <div>
                <b>原文</b>
                <p>{m.subject + "\n" + m.body}</p>
              </div>
              <div>
                <b>译文</b>
                <p>{text}</p>
              </div>
            </div>
          ) : (
            text
          )}
          {action === "reply" && (
            <button className="btn" onClick={() => compose(m, text)}>
              编辑回复
            </button>
          )}
        </section>
      )}
      <div className="row">
        <input
          value={note}
          onChange={(e) => {
            noteBase.current ??= m;
            edit(e.target.value);
          }}
          placeholder="私人备注，不随回复发送"
        />
        <button
          className="btn"
          onClick={async () => {
            const before = noteBase.current || m;
            if (await save({ ...before, note }, "备注已保存", before))
              noteBase.current = null;
          }}
        >
          保存
        </button>
      </div>
      <div className="row wrap">
        <button
          onClick={() =>
            run(async () => {
              for (const f of m.files)
                await cachedFile({ ...f, originId: m.id }, true);
            }, "附件已固定到本机")
          }
        >
          保存附件供离线使用
        </button>
        <button
          onClick={() =>
            run(async () =>
              download(
                await cachedFile({
                  hash: m.raw,
                  originId: m.id,
                  name: "original.eml",
                  size: 0,
                }),
                "original.eml",
              ),
            )
          }
        >
          下载原信
        </button>
        {followup && m.box === "inbox" && (
          <button
            className="btn"
            title={followup.title}
            onClick={async () => {
              const changes: { before: Item; after: Item }[] = [
                { before: followup, after: { ...followup, done: true } },
              ];
              if (!m.done)
                changes.push({
                  before: m,
                  after: { ...m, done: true, snooze: 0, snoozeView: "" },
                });
              if (await stage(changes, "已完成邮件及跟进")) close();
            }}
          >
            {m.done ? "完成关联跟进" : "完成邮件及跟进"}
          </button>
        )}
        <button
          onClick={() =>
            save(
              {
                ...m,
                done: !m.done,
                snooze: 0,
                snoozeView: m.done ? "active" : "",
              },
              !m.done && outstanding.length
                ? "邮件已处理，关联跟进仍保留"
                : "已更新",
            )
          }
        >
          {m.done
            ? linked.length
              ? "恢复邮件状态"
              : "恢复待办"
            : outstanding.length
              ? "仅完成邮件"
              : "完成"}
        </button>
        <button
          onClick={async () => {
            if (
              await save({
                ...m,
                box: m.box === "archive" ? "inbox" : "archive",
              })
            )
              close();
          }}
        >
          {m.box === "archive" ? "取消归档" : "归档"}
        </button>
      </div>
    </div>
  );
}
export function Composer({ obj, drafts }: { obj: Item; drafts: Item[] }) {
  const { d, online, run, toast, open, go, close } = useApp();
  const [m, update] = useState(obj),
    [busy, lock] = useState(false);
  const dirty = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = editor.current?.closest("dialog");
    if (!viewport || !dialog) return;
    let frame = 0;
    function fit() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!dialog || !viewport || viewport.scale !== 1) return;
        const height = viewport.height;
        dialog.style.setProperty("--visible-height", height + "px");
        dialog.style.setProperty("--visible-top", viewport.offsetTop + "px");
        dialog.classList.toggle("compactWrite", height < 520);
        const focus = document.activeElement;
        if (
          focus &&
          dialog.contains(focus) &&
          focus.matches("input,textarea,select")
        ) {
          const rect = focus.getBoundingClientRect();
          const head = dialog
            .querySelector(".dialogHead")!
            .getBoundingClientRect();
          const bar = dialog
            .querySelector(".writeActions")!
            .getBoundingClientRect();
          if (rect.top < head.bottom || rect.bottom > bar.top)
            focus.scrollIntoView({ block: "center" });
        }
      });
    }
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);
  const inserted = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = editor.current,
      offset = inserted.current;
    if (el && offset !== null) {
      inserted.current = null;
      el.focus();
      el.setSelectionRange(offset, offset);
      position();
    }
  }, [m.body]);
  const positionKey = prefix + "editor:" + obj.id;
  useEffect(() => {
    try {
      const [a, b, y] = JSON.parse(
        localStorage.getItem(positionKey) || "[0,0,0]",
      );
      if (editor.current) {
        editor.current.setSelectionRange(a, b);
        editor.current.scrollTop = y;
      }
    } catch {}
  }, [positionKey]);
  const position = () => {
    const el = editor.current;
    if (el)
      localStorage.setItem(
        positionKey,
        JSON.stringify([el.selectionStart, el.selectionEnd, el.scrollTop]),
      );
  };
  const [savedAt, markSaved] = useState<number>(obj.edited || 0);
  const write = async (next: Item) => {
    const edited = Date.now();
    try {
      await keepDraft(next);
      markSaved(edited);
      return true;
    } catch {
      markSaved(-1);
      toast("设备空间不足，草稿未保存");
      return false;
    }
  };
  async function minimize(other?: Item) {
    lock(true);
    if (!m.review && (dirty.current || !m.rev) && !(await write(m))) {
      lock(false);
      return;
    }
    if (other) open("compose", other);
    else close();
  }
  const others = [
    ...drafts,
    ...d.draft.filter(
      (x) => !x.locked && !x.rsvp && !drafts.some((local) => local.id === x.id),
    ),
  ].filter((x) => x.id !== m.id);
  const change = (x: object) => {
    dirty.current = true;
    const next = { ...m, ...x, review: false, snapshotId: "" };
    update(next);
    void write(next);
  };
  function insertSource(source: Item) {
    if (
      source.account !== m.account &&
      !confirm("原信属于另一邮箱，确认将节选加入当前正文？")
    )
      return;
    const el = editor.current,
      a = el?.selectionStart ?? m.body.length,
      b = el?.selectionEnd ?? a;
    const text = citation(source);
    const refs = [
      ...(m.citations || []).filter((x: any) => x.id !== source.id),
      { id: source.id, rev: source.rev, subject: source.subject },
    ];
    inserted.current = a + text.length;
    change({
      body: m.body.slice(0, a) + text + m.body.slice(b),
      citations: refs,
    });
  }
  const account = d.account.find((x) => x.id === m.account);
  const contacts = Array.from(
    new Set(
      d.mail.flatMap((x) =>
        [x.address, ...(x.toList || []), ...(x.ccList || [])].filter(Boolean),
      ),
    ),
  );
  const unanswered = questionsOf(d.mail.find((x) => x.id === m.source)).filter(
    (_, i) => pendingQuestion(m, i),
  ).length;
  const [review, setReview] = useState<any>(null),
    [confirmed, confirmVersion] = useState("");
  useEffect(() => {
    if (!online || !m.source) return;
    let alive = true;
    api("/mail/" + m.source + "/thread")
      .then((t) => {
        if (alive) setReview(t);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [m.source, d.cursor, online]);
  const changes = changesSince(review, m);
  const needsCheck = changes.length > 0 && review.version !== confirmed;
  const baseline =
    d.mail.find((x) => x.id === m.source) ||
    review?.items.find((x: Item) => x.id === m.source);
  const differences = compareFacts(m, baseline);
  const field = (k: string, s: string) => (
    <label>
      {s}
      <input
        list={k === "subject" ? undefined : "addresses"}
        value={m[k] || ""}
        onChange={(e) => change({ [k]: e.target.value })}
      />
    </label>
  );
  async function submit(send = false) {
    if (busy) return;
    if (!online) {
      try {
        lock(true);
        await keepDraft(m, send);
      } catch (e) {
        lock(false);
        toast("本机未保存：" + String(e));
        return;
      }
      toast(send ? "已放入本机发件箱，联网后请手动复核" : "已保存在本机草稿");
      close();
      return;
    }
    if (send) {
      if (unresolved(m)) return toast("请先确认定时发送的具体时刻");
      if (m.schedule && m.schedule < Date.now() + 10000) {
        toast("请重新选择预约时间或切换为立即发送");
        return;
      }
      if (/\{\{[^{}]+\}\}/.test(m.subject + " " + m.body)) {
        toast("请先填写模板中的占位内容");
        return;
      }
      if (!m.subject && !confirm("主题为空，仍然继续？")) return;
      if (
        differences.length &&
        !confirm(
          "草稿与原信的金额或时间不同：\n" +
            differences.join("\n") +
            "\n已核对并继续？",
        )
      )
        return;
      if (
        unanswered &&
        !confirm("尚有 " + unanswered + " 个问题未标记已答，仍然继续？")
      )
        return;
      if (!(m.to || m.cc || m.bcc) || !m.body) {
        toast("请填写收件人和正文");
        return;
      }
      if (
        !m.files.length &&
        /附件|attached/i.test(m.body) &&
        !confirm("正文中提到附件，仍然不添加附件？")
      )
        return;
      if (
        !confirm(
          (m.account === "local"
            ? "仅保存到本地已发送，不会对外投递。"
            : "将从 " + (m.senderAlias || account?.address) + " 发出。") +
            (account?.directOwner
              ? "\n由指定 Android 设备手动领取，NAS 不会代发。"
              : "") +
            (m.schedule
              ? "\n预约时间：" + scheduleLabel(m)
              : "\n10 秒内可撤销。") +
            "\n收件人：" +
            [m.to, m.cc, m.bcc].filter(Boolean).join("，") +
            "\n主题：" +
            (m.subject || "无主题") +
            "\n附件：" +
            m.files.length +
            " 个\n确认提交？",
        )
      )
        return;
    }

    lock(true);
    await run(async () => {
      await checkReview(m);
      let draft: Item = { ...m };
      if (m.source && send) {
        const latest = await api("/mail/" + m.source + "/thread");
        const changed = changesSince(latest, m);
        if (changed.length && latest.version !== confirmed) {
          setReview(latest);
          toast("会话有新进展，请核对后再发送");
          return;
        }
        if (
          m.account !== latest.account &&
          !confirm("发件身份与收信邮箱不同，确认切换？")
        )
          return;
        draft = {
          ...draft,
          sourceRev: latest.rev,
          switchConfirmed: true,
          contextVersion: latest.version,
        };
      }
      const files = await Promise.all(
        draft.files.map(async (f: FileRef & { pending?: File }) =>
          f.pending ? upload(f.pending) : f,
        ),
      );
      draft.sourceCheck = "";
      if (
        send &&
        (files.some((f: FileRef) => f.originId) || draft.citations?.length)
      ) {
        const audit = await api("/drafts/sources", {
          account: draft.account,
          to: draft.to || "",
          cc: draft.cc || "",
          bcc: draft.bcc || "",
          senderAlias: draft.senderAlias || "",
          citations: draft.citations || [],
          files: files.map((f: FileRef) => ({ originId: f.originId })),
        });
        if (audit.sources.length) {
          const cross = audit.sources.some((x: Item) => x.cross);
          const preview = audit.sources
            .slice(0, 8)
            .map((x: Item) => x.group + " · " + x.address + " · " + x.subject)
            .join("\n");
          if (
            !confirm(
              (cross ? "跨组引用" : "跨邮箱引用") +
                " · 共 " +
                audit.sources.length +
                " 封来源\n" +
                preview +
                "\n将从 " +
                audit.target +
                " · " +
                (draft.senderAlias || account?.address) +
                " 发出，请核对来源与收件人。确认继续？",
            )
          )
            return;
          draft.sourceCheck = audit.proof;
        }
      }
      delete draft.localRequest;
      const saved = await put({ ...draft, files });
      update(saved);
      await clearDraft(m);
      dirty.current = false;
      if (send) {
        await api("/send-intents", {
          id: saved.id,
          rev: saved.rev,
          confirmed: true,
        });
        open("out");
        toast(m.schedule ? "已预约，发件箱可撤销" : "已提交，10 秒内可撤销");
      } else {
        toast("草稿已同步");
        close();
      }
    });
    lock(false);
  }
  const conflict = d.draft.find((x) => x.id === m.id && x.rev !== m.rev);
  return (
    <fieldset
      disabled={busy}
      className="stack"
      onKeyDown={(e) => {
        if (
          (e.ctrlKey || e.metaKey) &&
          e.key.toLowerCase() === "s" &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          if (!e.repeat && !conflict && !busy) void submit();
        }
      }}
    >
      <div className="row wrap">
        <button className="btn" onClick={() => minimize()}>
          最小化
        </button>
        {others.length > 0 && (
          <select
            className="draftSwitch"
            aria-label="切换草稿"
            value=""
            onChange={(e) =>
              minimize(others.find((x) => x.id === e.target.value))
            }
          >
            <option value="" disabled>
              切换草稿 ({others.length})
            </option>
            {others.map((x) => (
              <option key={x.id} value={x.id}>
                {drafts.includes(x) ? "本机" : "NAS"} ·{" "}
                {x.subject || x.to || "无主题"}
              </option>
            ))}
          </select>
        )}
        {savedAt !== 0 && (
          <small className="end" role="status">
            {savedAt > 0
              ? "本机已保存 " + stamp(savedAt).slice(-5)
              : "保存失败"}
          </small>
        )}
      </div>
      {m.localRequest && (
        <div className="notice">
          本机写作需求 · {m.localRequest}
          <small>
            仅供起草参考，不会随邮件发出。保存到 NAS 前请将需要的内容写入正文。
          </small>
        </div>
      )}
      {m.review && (
        <div className="notice">
          本机待复核 · 不自动发送。编辑后将转为草稿。
          <button className="blue" onClick={() => change({})}>
            退回草稿
          </button>
        </div>
      )}
      {m.retryOf && <small>此稿仅包含上次拒收的地址，请核对后再提交。</small>}
      {changes.length > 0 && (
        <section className="notice">
          <b>原信或起草后新增 {changes.length} 封往来</b>
          <details open={needsCheck}>
            <summary>查看新旧内容</summary>
            <p className="body">
              原信 · {review.items.find((x: Item) => x.id === m.source)?.body}
            </p>
            {review.limited && <small>可能相关的来信只列最近 50 封。</small>}
            {changes.map((x) => (
              <NewEvidence key={x.id} row={x} source={baseline} />
            ))}
          </details>
          <label className="row">
            <input
              type="checkbox"
              checked={!needsCheck}
              onChange={(e) =>
                confirmVersion(e.target.checked ? review.version : "")
              }
            />
            已核对最新往来
          </label>
        </section>
      )}
      {conflict && (
        <div className="notice">
          NAS 草稿有新版本，请保留两份。
          <button
            onClick={() => {
              const branch = {
                ...m,
                ...fresh("draft"),
                review: false,
                snapshotId: "",
              };
              void write(branch).then(async (ok) => {
                if (ok) {
                  await clearDraft(m);
                  open("compose", branch);
                }
              });
            }}
          >
            另存为新稿
          </button>
        </div>
      )}
      <label>
        发件人
        <select
          value={m.account}
          onChange={(e) => {
            const a = d.account.find((x) => x.id === e.target.value)!;
            change({
              account: a.id,
              senderAlias: "",
              signature: a.signature || "",
            });
          }}
        >
          <Mailboxes send />
        </select>
      </label>
      <datalist id="addresses">
        {contacts.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      {account?.alias && (
        <label>
          发送身份
          <select
            value={m.senderAlias || ""}
            onChange={(e) => change({ senderAlias: e.target.value })}
          >
            <option value="">{account.address}</option>
            <option value={account.alias}>{account.alias}</option>
          </select>
        </label>
      )}
      {field("to", "收件人")}
      <Identity m={m} change={change} />
      <RecipientGroups key={m.account} m={m} change={change} />
      <details open={!!(m.cc || m.bcc)}>
        <summary>抄送与密送</summary>
        {field("cc", "抄送")}
        {field("bcc", "密送")}
      </details>

      {field("subject", "主题")}
      <textarea
        data-editor=""
        spellCheck
        ref={editor}
        onSelect={position}
        onBlur={position}
        onScroll={position}
        onDragOver={(e) => {
          if (isCitation(e)) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!isCitation(e)) return;
          e.preventDefault();
          const id = draggedId(e),
            source = d.mail.find((x) => x.id === id);
          if (source) insertSource(source);
          else
            api("/mail/" + id)
              .then((x) => {
                if (editor.current?.value === m.body) insertSource(x);
                else toast("草稿已变动，请重新引用");
              })
              .catch(() => toast("无法打开来源"));
        }}
        rows={7}
        placeholder="写下正文…"
        value={m.body || ""}
        onChange={(e) => change({ body: e.target.value })}
      />
      {[
        ...new Set((m.subject + " " + m.body).match(/\{\{[^{}]+\}\}/g) || []),
      ].map((token) => (
        <Placeholder key={token} m={m} change={change} token={token} />
      ))}
      <div className="row wrap">
        {m.files.map((f: FileRef, i: number) => (
          <div className="row" key={i}>
            <div className="fileOrigin">
              {f.hash ? (
                <FileButton file={f} />
              ) : (
                <span>{f.name} · 待上传</span>
              )}
              <small>
                {f.originSubject
                  ? "原信：" + f.originSubject
                  : f.shelf
                    ? "NAS 书库"
                    : "本机添加"}
              </small>
            </div>
            <button
              onClick={() =>
                change({
                  files: m.files.filter((_: any, j: number) => i !== j),
                })
              }
            >
              <Trash2 />
            </button>
          </div>
        ))}
        <label className="btn">
          <Paperclip />
          添加附件
          <input
            hidden
            type="file"
            multiple
            onChange={async (e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              if (!files.length) return;
              if (
                files.reduce((sum, f) => sum + f.size, 0) +
                  m.files.reduce((sum: number, f: FileRef) => sum + f.size, 0) >
                25 * 1024 * 1024
              ) {
                toast("附件合计超过 25MB");
                return;
              }
              {
                change({
                  files: [
                    ...m.files,
                    ...files.map((pending) => ({
                      pending,
                      name: pending.name,
                      size: pending.size,
                      hash: "",
                    })),
                  ],
                });
                if (!online) return;
              }
              lock(true);
              await run(async () =>
                change({
                  files: [
                    ...m.files,
                    ...(await Promise.all(files.map((f) => upload(f)))),
                  ],
                }),
              );
              lock(false);
            }}
          />
        </label>
        <label className="row">
          <input
            type="checkbox"
            checked={!!m.follow}
            onChange={(e) => change({ follow: e.target.checked })}
          />
          寄后跟进
        </label>
        {m.follow && (
          <select
            aria-label="寄后跟进时间"
            className="compact"
            value={m.followHours || 24}
            onChange={(e) => change({ followHours: Number(e.target.value) })}
          >
            {[1, 4, 24, 48, 72, 168].map((h) => (
              <option key={h} value={h}>
                {h < 24 ? h + " 小时" : h / 24 + " 天"}后
              </option>
            ))}
          </select>
        )}
      </div>
      {!!differences.length && (
        <section className="notice">
          <b>发送前核对</b>
          {differences.map((x) => (
            <p key={x}>{x}</p>
          ))}
          <button className="blue" onClick={() => editor.current?.focus()}>
            返回正文
          </button>
        </section>
      )}
      <CitationPicker onPick={insertSource} />
      {(m.citations || []).map((s: Item) => (
        <small key={s.id}>
          已引用 · {s.subject} · 版本 {s.rev}
        </small>
      ))}
      <DraftPreview m={m} />
      <ReviewText m={m} change={change} />
      <TablePicture m={m} change={change} />
      <Tools m={m} change={change} />
      <details className="kit">
        <summary>从 NAS 书库选附件</summary>
        <Shelf
          attach={(file) => {
            if (m.files.some((x: FileRef) => x.hash === file.hash))
              throw Error("附件已存在");
            if (
              m.files.reduce((n: number, f: FileRef) => n + f.size, 0) +
                file.size >
              25 * 1024 ** 2
            )
              throw Error("附件合计超过 25MB");
            change({ files: [...m.files, file] });
          }}
        />
      </details>
      {unresolved(m) && (
        <div role="alert" className="notice">
          请在定时发送中选择有效的具体时刻，或改为立即发送。
        </div>
      )}
      {m.schedule > 0 && <b className="blue">预约 {scheduleLabel(m)}</b>}
      <small>
        {online
          ? "修改自动保存在本机，保存草稿后可跨设备继续。"
          : "已离线 · 附件暂存本机，联网后手动提交。"}
      </small>
      <div className="row wrap writeActions">
        <button
          disabled={
            !!conflict ||
            !account?.canSend ||
            (online && (needsCheck || unresolved(m)))
          }
          className="primary"
          onClick={() => submit(true)}
        >
          <Send />
          {online ? (m.schedule ? "确认预约" : "确认发送") : "保存待复核"}
        </button>
        <button className="btn" disabled={!!conflict} onClick={() => submit()}>
          保存草稿
        </button>
        <button
          className="end"
          onClick={() =>
            run(async () => {
              if (!confirm("确定丢弃草稿？")) return;
              if (m.rev && !conflict) await put({ ...m, delete: true });
              await clearDraft(m);
              close();
            })
          }
        >
          丢弃
        </button>
      </div>
    </fieldset>
  );
}

function LocalFacts({ mail }: { mail: Item }) {
  const { toast } = useApp();
  const values = extractedFacts(mail);
  if (!values.length) return null;
  return (
    <details className="kit">
      <summary>本机识别 · 日期、金额与编号</summary>
      <small>从标题和正文前 2 万字匹配常见格式，仅供核对。点击复制。</small>
      <div className="row wrap">
        {values.map((x, i) => (
          <button
            key={i}
            className="btn"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(x.value);
                toast("已复制" + x.label);
              } catch {
                prompt("请手动复制", x.value);
              }
            }}
          >
            {x.label} · {x.value}
          </button>
        ))}
      </div>
    </details>
  );
}
