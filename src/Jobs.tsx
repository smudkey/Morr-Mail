import {filePrefix} from "./platform"
import { useEffect, useState } from "react";
import { api, fmt, bytes, download, Item } from "./data";
import { useApp } from "./ui";

const choices: Record<string, string> = {
  read: "标为已读",
  unread: "标为未读",
  archive: "移至归档",
  inbox: "移至收件箱",
  trash: "移至垃圾箱",
  star: "加星",
  tag: "追加标签",
  eml: "导出原信",
  files: "提取附件",
};
const labels: Record<string, string> = {
  preview: "待确认",
  running: "处理中",
  paused: "已暂停",
  undoing: "撤销中",
  done: "已结束",
  undone: "撤销结束",
  pending: "待处理",
  applied: "成功",
  skipped: "跳过",
  conflict: "版本冲突",
  undoConflict: "无法撤销",
  failed: "失败",
};
export function Jobs({ obj }: { obj: Item }) {
  const { online, toast, refresh, run } = useApp();
  const [action, choose] = useState("read"),
    [tag, write] = useState("");
  const [j, show] = useState<any>(),
    [list, load] = useState<any[]>([]),
    [busy, lock] = useState(false);
  const [exclude, omit] = useState<string[]>([]),
    [offset, page] = useState(0),
    [issues, errors] = useState(false);
  const reset = () => {
    show(undefined);
    omit([]);
    page(0);
    errors(false);
  };
  const active = j && !j.stale && ["running", "undoing"].includes(j.state);
  const url = "/jobs/" + j?.id;
  async function request(path: string, body?: object) {
    lock(true);
    try {
      const next = await api(path, body);
      page(0);
      errors(false);
      omit([]);
      show(next);
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    let alive = true;
    if (!online) return;
    if (!j)
      api("/jobs")
        .then((x) => {
          if (alive) load(x);
        })
        .catch((e) => toast(String(e)));
    if (!active)
      return () => {
        alive = false;
      };
    let waiting = false;
    const timer = setInterval(async () => {
      if (waiting || busy) return;
      waiting = true;
      try {
        const x = await api(url);
        if (alive && !busy) {
          show(x);
          if (x.state !== j.state) void refresh();
        }
      } catch (e) {
        if (alive) toast(String(e));
      } finally {
        waiting = false;
      }
    }, 1200);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [j?.id, j?.state, online, busy]);
  async function turn(next: number, only: boolean) {
    lock(true);
    try {
      const x = await api(url + "?offset=" + next + "&issues=" + only);
      page(next);
      errors(only);
      show(x);
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  const count = j?.counts || {};
  const bad =
    (count.conflict || 0) + (count.failed || 0) + (count.undoConflict || 0);
  const out = ["eml", "files"].includes(j?.action);
  function command(name: string, question?: string) {
    if (question && !confirm(question)) return;
    if (name === "start" && exclude.length) {
      request(url + "/start", { exclude });
      return;
    }
    request(url + "/" + name, {});
  }
  return (
    <div className="stack">
      {!online && <small>已离线，请连接 NAS 查看批量任务。</small>}
      <fieldset className="stack" disabled={!online || busy}>
        {!j ? (
          <>
            <section className="pack stack">
              <b>全部匹配 · {obj.total} 封</b>
              <small>
                {obj.description} · 按当前筛选重新核对，最多 10,000 封。仅操作
                NAS 副本。
              </small>
              <select
                aria-label="批量操作"
                value={action}
                onChange={(e) => choose(e.target.value)}
              >
                {Object.entries(choices).map(([v, s]) => (
                  <option key={v} value={v}>
                    {s}
                  </option>
                ))}
              </select>
              {action === "tag" && (
                <input
                  maxLength={60}
                  placeholder="单个标签"
                  value={tag}
                  onChange={(e) => write(e.target.value)}
                />
              )}
              <button
                className="primary"
                disabled={!obj.total || obj.blocked}
                onClick={() =>
                  request("/jobs", { scope: obj.scope, action, tag })
                }
              >
                预览全部匹配
              </button>
              {obj.blocked && <small>请先完成邮件状态同步。</small>}
            </section>
            <h3>最近任务</h3>
            {!list.length && <small>暂无历史任务</small>}
            {list.map((x) => (
              <button
                key={x.id}
                className="line wrap"
                onClick={() => request("/jobs/" + x.id)}
              >
                {choices[x.action]} · {x.total} 封{" "}
                <small>{fmt(x.created)}</small>
                <b className="end">{x.stale ? "恢复前" : labels[x.state]}</b>
              </button>
            ))}
          </>
        ) : (
          <>
            <div className="row wrap">
              <button className="blue" onClick={reset}>
                返回任务列表
              </button>
              <small className="end">
                {fmt(j.created)} · {j.id.slice(0, 8)}
              </small>
            </div>
            <section className="pack stack">
              <b>
                {choices[j.action]} {j.tag} · {labels[j.state]}
              </b>
              <div>
                共 {j.total + j.excluded} 封 · 排除{" "}
                {j.excluded + exclude.length} 封 · {j.total - exclude.length}{" "}
                封入选
              </div>
              {j.state !== "preview" && (
                <>
                  <progress
                    max={j.total}
                    value={
                      j.total -
                      (j.state === "undoing"
                        ? count.applied || 0
                        : count.pending || 0)
                    }
                  />
                  <div className="row wrap">
                    {Object.keys(count).map((k) => (
                      <span key={k}>
                        {labels[k]} {count[k]}
                      </span>
                    ))}
                  </div>
                </>
              )}
              {j.stale ? (
                <p>恢复前的任务仅供查阅</p>
              ) : (
                <div className="row wrap">
                  {j.state === "preview" && (
                    <>
                      <small>
                        仅处理预览时的版本，15 分钟内有效。取消勾选可排除邮件。
                        {out
                          ? "导出文件按 128 MB 分卷。"
                          : "已变化的邮件会跳过。"}
                      </small>
                      <button
                        className="primary"
                        disabled={exclude.length === j.total}
                        onClick={() =>
                          command(
                            "start",
                            choices[j.action] +
                              " · 确认处理 " +
                              (j.total - exclude.length) +
                              " 封邮件？",
                          )
                        }
                      >
                        确认执行
                      </button>
                    </>
                  )}
                  {j.state === "running" && (
                    <button className="btn" onClick={() => command("pause")}>
                      暂停
                    </button>
                  )}
                  {j.state === "paused" && (
                    <button className="btn" onClick={() => command("resume")}>
                      继续处理
                    </button>
                  )}
                  {j.state === "done" && !!count.failed && (
                    <button className="btn" onClick={() => command("retry")}>
                      仅重试失败项
                    </button>
                  )}
                  {!out &&
                    ["done", "paused"].includes(j.state) &&
                    !!count.applied && (
                      <button
                        className="btn"
                        onClick={() =>
                          command(
                            "undo",
                            "停止剩余操作并撤销 " +
                              count.applied +
                              " 封？后续已修改的邮件将跳过。",
                          )
                        }
                      >
                        撤销成功项
                      </button>
                    )}
                  {out &&
                    j.state === "done" &&
                    j.volumes.map((v: any) => (
                      <button
                        className="btn"
                        key={v.volume}
                        onClick={() =>
                          run(async () =>
                            download(
                              await api(
                                url + "/download/" + v.volume,
                                undefined,
                                "GET",
                                true,
                              ),
                              filePrefix+"-" +
                                j.id.slice(0, 8) +
                                "-" +
                                v.volume +
                                ".zip",
                            ),
                          )
                        }
                      >
                        下载分卷 {v.volume} · {bytes(v.bytes)}
                      </button>
                    ))}
                </div>
              )}
            </section>
            <div className="row wrap">
              <b>邮件明细</b>
              {!!bad && (
                <button
                  className="blue"
                  disabled={active}
                  onClick={() => turn(0, !issues)}
                >
                  {issues ? "全部邮件" : "仅看异常 " + bad}
                </button>
              )}
              <button
                className="end"
                disabled={active || !offset}
                onClick={() => turn(offset - 30, issues)}
              >
                上一页
              </button>
              <small>
                {offset / 30 + 1} / {Math.ceil((issues ? bad : j.total) / 30)}
              </small>
              <button
                disabled={active || offset + 30 >= (issues ? bad : j.total)}
                onClick={() => turn(offset + 30, issues)}
              >
                下一页
              </button>
            </div>
            {j.items.map((x: any) => (
              <label className="row line wrap" key={x.mid}>
                {j.state === "preview" && (
                  <input
                    type="checkbox"
                    checked={!exclude.includes(x.mid)}
                    onChange={(e) =>
                      omit(
                        e.target.checked
                          ? exclude.filter((k) => k !== x.mid)
                          : [...exclude, x.mid],
                      )
                    }
                  />
                )}
                <span className="entry">
                  <b>{x.subject}</b>
                  <small>
                    {x.sender} · 版本 {x.rev}
                  </small>
                </span>
                <small>{labels[x.state]}</small>
              </label>
            ))}
          </>
        )}
      </fieldset>
    </div>
  );
}
