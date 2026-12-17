import { useEffect, useState } from "react";
import { api, fmt, day, Item, displayRange } from "./data";
import { useApp } from "./ui";

type Change = {
  kind: string;
  start: number;
  end: number;
  title: string;
  place: string;
  conflicts: string[];
  oldStart?: number;
  truncated: boolean;
  mail: boolean;
};
type Preview = {
  proof: string;
  rows: {
    id: string;
    title: string;
    organizer: string;
    changes: Change[];
    skip?: string;
  }[];
};
function useDav() {
  const { online, d } = useApp();
  const [config, show] = useState<any>();
  useEffect(() => {
    let live = true;
    if (online)
      api("/caldav")
        .then((value) => {
          if (live) show(value);
        })
        .catch(() => {
          if (live) show(undefined);
        });
    return () => {
      live = false;
    };
  }, [online, d.asof]);
  return config?.enabled ? config : undefined;
}

export function CalendarExchange() {
  const { d, online, run } = useApp();
  const [file, pick] = useState<File>(),
    [account, select] = useState("local"),
    [plan, show] = useState<Preview>(),
    [selected, choose] = useState<string[]>([]),
    [busy, wait] = useState(false);
  const [round, clear] = useState(0);
  const dav = useDav();
  const [remote, switchSource] = useState(false);
  function reset() {
    show(undefined);
    choose([]);
  }
  async function check(apply: boolean) {
    if ((!file && !remote) || busy) return;
    if (
      apply &&
      !confirm(
        "应用选中的 " +
          selected.length +
          " 组变更？未勾选的组保持原状。不会发送会议通知。",
      )
    )
      return;
    const form = new FormData();
    if (file) form.append("file", file);
    const query = new URLSearchParams({ account });
    if (apply && plan) {
      query.set("confirmed", "true");
      query.set("proof", plan.proof);
      query.set("selected", selected.join(","));
    }
    wait(true);
    reset();
    await run(
      async () => {
        const result = remote
          ? await api(apply ? "/caldav/apply" : "/caldav/scan", {
              proof: plan?.proof,
              selected,
              confirmed: apply,
            })
          : await api(
              "/calendars/" + (apply ? "apply" : "preview") + "?" + query,
              form,
            );
        if (apply) {
          clear(round + 1);
          pick(undefined);
        } else show(result);
      },
      apply ? "已更新日历" : undefined,
    );
    wait(false);
  }
  return (
    <details className="kit">
      <summary>
        外部日历 · 导入 ICS
        {dav &&
          " / CalDAV" +
            (dav.info?.pending ? " · " + dav.info.pending + " 组待核对" : "")}
      </summary>
      {dav?.info && (
        <small>
          上次检查 {fmt(dav.info.checked)} · {dav.info.issue || "已连接"}
        </small>
      )}
      <fieldset disabled={!online || busy} className="stack">
        <small>
          同一邮箱内按组织者、日历 UID
          和重复场次与邮件邀请合并。只应用明确选择的变更，文件中没有的场次不会视为取消，重复规则变更除外。只导入可信来源。
        </small>
        {dav && (
          <label className="row">
            <input
              type="checkbox"
              checked={remote}
              onChange={(e) => {
                switchSource(e.target.checked);
                reset();
              }}
            />
            同步 CalDAV · {dav.host}
          </label>
        )}
        {remote ? (
          <>
            <small>
              {dav?.account} · 每 5
              分钟检查，需手动应用。外部直接删除不作为取消依据。个人单场日程可在详情中核对和写回。
            </small>
            <button className="btn" onClick={() => check(false)}>
              检查外部变更
            </button>
            {plan && !plan.rows.length && <small>外部日历暂无事件</small>}
          </>
        ) : (
          <>
            <label>
              对应邮箱
              <select
                value={account}
                onChange={(e) => {
                  select(e.target.value);
                  reset();
                }}
              >
                {d.account
                  .filter((a) => !a.disabled)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.address}
                    </option>
                  ))}
              </select>
            </label>
            <input
              key={round}
              aria-label="日历文件"
              type="file"
              accept=".ics,text/calendar"
              onChange={(e) => {
                pick(e.target.files?.[0]);
                reset();
              }}
            />
            <button
              className="btn"
              disabled={!file}
              onClick={() => check(false)}
            >
              预览日历变更
            </button>
          </>
        )}

        {plan && (
          <>
            {plan.rows.map((r) => (
              <section className="kit" key={r.id}>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!!r.skip}
                    checked={selected.includes(r.id)}
                    onChange={(e) =>
                      choose(
                        e.target.checked
                          ? [...selected, r.id]
                          : selected.filter((x) => x !== r.id),
                      )
                    }
                  />
                  {r.title} · {r.changes.length} 场
                </label>
                <small>
                  {r.organizer || "未注明组织者"} · {r.skip || "按整组应用"}
                </small>
                <div className="pickFiles">
                  {r.changes.map((x, i) => (
                    <div className="line" key={i}>
                      <span className="entry">
                        <b>
                          {x.kind} · {x.title}
                        </b>
                        <small>
                          {x.oldStart && x.oldStart !== x.start
                            ? "原 " + fmt(x.oldStart) + " → "
                            : ""}
                          {x.start
                            ? day(x.start).slice(0, 4) +
                              "-" +
                              fmt(x.start) +
                              " 至 " +
                              fmt(x.end)
                            : "时间未提供"}{" "}
                          {x.place}
                        </small>
                        {x.truncated && <small>已截取前 366 次</small>}
                        {x.mail && (
                          <small>
                            将更新已有邮件邀请，需等新版邀请才能正式答复。
                          </small>
                        )}
                        {!!x.conflicts.length && (
                          <small className="warn">
                            时间冲突：{x.conflicts.join("、")}
                          </small>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            <div className="row wrap">
              <button
                className="primary"
                disabled={!selected.length}
                onClick={() => check(true)}
              >
                应用变更 · {selected.length} 组
              </button>
              <button className="blue" onClick={reset}>
                取消预览
              </button>
            </div>
          </>
        )}
      </fieldset>
    </details>
  );
}

export function ShareCalendar({ event }: { event: Item }) {
  const cfg = useDav();
  const { run, toast, online, close } = useApp();
  const [view, show] = useState<any>(),
    [busy, wait] = useState(false);
  if (
    !cfg ||
    event.sample ||
    event.calUid ||
    event.recurring ||
    event.guests?.length ||
    event.cancelled ||
    event.source
  )
    return null;
  async function sync(choice?: "local" | "remote") {
    const conflict = choice === "remote" && view?.conflicts?.length > 0;
    if (
      choice &&
      !confirm(
        (conflict ? "远端时间有冲突，仍然继续？\n" : "") +
          (choice === "remote"
            ? "覆盖本地已保存日程？未保存的编辑将丢弃。"
            : "向 " + cfg.host + " 写入以下已保存的标题、起止时间和地点？"),
      )
    )
      return;
    wait(true);
    await run(async () => {
      const r = await api("/caldav/share", {
        id: event.id,
        rev: event.rev,
        confirmed: !!choice,
        choice,
        proof: view?.proof,
        allowConflict: conflict,
      });
      if (!choice) show(r);
      else {
        show(undefined);
        toast(r.stale ? "已写回，但本地又有变化，请重新核对" : "已更新日程");
        if (choice === "remote") close();
      }
    });
    wait(false);
  }
  return (
    <details className="kit">
      <summary>与外部日历核对 · {cfg.host}</summary>
      <fieldset className="stack" disabled={!online || busy}>
        <small>
          按已保存版本核对，仅同步标题、时间和地点。不带出备注和邮件，也不通知其他人。
        </small>
        <button className="btn" onClick={() => sync()}>
          预览同步方向
        </button>
        {view && (
          <>
            {[
              ["本地", view.local],
              ["外部", view.remote],
            ].map(([label, row]) => (
              <div key={label}>
                <b>
                  {label} · {row?.title || "尚未写入"}
                </b>
                {row && (
                  <small>
                    {displayRange(row)} · {row.place || "无地点"}
                  </small>
                )}
              </div>
            ))}
            {!!view.conflicts.length && (
              <div className="notice">
                采用外部时间将与以下日程冲突：{view.conflicts.join("、")}
              </div>
            )}
            <button className="primary" onClick={() => sync("local")}>
              将本地版本写入外部日历
            </button>
            {view.remote && (
              <button className="btn" onClick={() => sync("remote")}>
                采用外部版本
              </button>
            )}
          </>
        )}
      </fieldset>
    </details>
  );
}
