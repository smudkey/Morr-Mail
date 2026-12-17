import { useEffect, useState } from "react";
import { useApp, FileButton } from "./ui";
import { api, fmt, bytes } from "./data";
import { FileRow } from "./recent";
import type { Preview as PreviewType } from "./Vault";

type Version = FileRow & { reason: string; identical: boolean };
type Result = {
  changes: { page: number; text: string }[];
  limited: boolean;
  visual: boolean;
  pages: number[];
};
const ref = (r: FileRow) => ({ mid: r.id, hash: r.file.hash });
export function Versions({
  row,
  pair,
  close,
  Preview,
}: {
  Preview: typeof PreviewType;
  row: FileRow;
  pair?: FileRow;
  close: () => void;
}) {
  const { d, online, run, open } = useApp();
  const [versions, list] = useState<Version[]>(),
    [limited, cap] = useState(false),
    [other, pick] = useState(pair);
  const [report, set] = useState<Result>(),
    [show, view] = useState(false),
    [error, fail] = useState(""),
    [page, move] = useState(0);
  useEffect(() => {
    let alive = true;
    fail("");
    list(undefined);
    set(undefined);
    move(0);
    view(false);
    if (!online) return;
    const [a, b] = other && other.date < row.date ? [other, row] : [row, other];
    if (b)
      api("/library/compare", { left: ref(a), right: ref(b) })
        .then((r) => {
          if (alive) {
            set(r);
            view(r.visual);
          }
        })
        .catch(() => {
          if (alive) fail("对比失败，请核对原信和附件。");
        });
    else
      api("/library/versions", ref(row))
        .then((r) => {
          if (alive) {
            list(r.items);
            cap(r.limited);
          }
        })
        .catch(() => {
          if (alive) fail("暂时无法查找版本。");
        });
    return () => {
      alive = false;
    };
  }, [row, other, online]);
  const rows = other ? [row, other].sort((a, b) => a.date - b.date) : [row];
  const diff = report?.changes[page];
  return (
    <div className="card workspace stack">
      <div className="row wrap">
        <h2>附件版本</h2>
        {other && !pair && (
          <button className="blue" onClick={() => pick(undefined)}>
            重新选择
          </button>
        )}
        <button className="btn end" onClick={close}>
          返回资料库
        </button>
      </div>
      <div className="versionGrid">
        {rows.map((r, i) => (
          <div className="kit stack" key={i}>
            <b>
              {other ? (i ? "对照版 · " : "原版 · ") : ""}
              {r.file.name}
            </b>
            <small>
              {r.sender} · {fmt(r.date)} · {bytes(r.file.size)} ·{" "}
              {r.file.hash.slice(0, 12)}
            </small>
            <button
              className="blue"
              onClick={() =>
                run(async () =>
                  open(
                    "read",
                    d.mail.find((m) => m.id === r.id) ||
                      (await api("/mail/" + r.id)),
                  ),
                )
              }
            >
              原信 · {r.subject}
            </button>
            <FileButton file={r.file} source={r} />
          </div>
        ))}
      </div>
      {!online ? (
        <small>请联网查找版本和比对文字。</small>
      ) : error ? (
        <div className="notice">{error}</div>
      ) : !other ? (
        <section>
          <small>
            同邮箱内按会话或发件地址匹配同名及常用版本后缀。
            {limited ? "仅检查近期 500 封带附件邮件，最多列出 60 条。" : ""}
          </small>
          {!versions && <small>正在查找版本…</small>}
          {versions?.map((v, i) => (
            <div className="line wrap" key={i}>
              <span className="entry">
                <b>{v.file.name}</b>
                <small>
                  {v.reason} · {fmt(v.date)} · {v.subject}
                </small>
              </span>
              <button className="blue" onClick={() => pick(v)}>
                {v.identical ? "内容相同 · 查看来源" : "对比此版"}
              </button>
            </div>
          ))}
          {versions?.length === 0 && (
            <p>未找到其他版本，可返回资料库手动勾选两份附件。</p>
          )}
        </section>
      ) : !report ? (
        <small>正在比对…</small>
      ) : (
        <>
          {report.limited && (
            <div className="notice">
              仅显示部分文字差异，请核对原件。PDF 最多检查前 60 页。
            </div>
          )}
          {report.visual && (
            <div className="notice">有页面缺失或无法提取文字，请对照原件。</div>
          )}
          <small>
            按邮件日期从早到晚排列。PDF
            按页码比较文字，其他文档合为一段，不检测排版及图形变化。
          </small>
          {diff ? (
            <div className="stack">
              <div className="row wrap">
                <b>变化位置</b>
                {report.changes.map((x, i) => (
                  <button
                    key={i}
                    className={page === i ? "chosen" : ""}
                    onClick={() => move(i)}
                  >
                    第 {x.page} 页
                  </button>
                ))}
              </div>
              <pre className="body fileDiff">
                {diff.text
                  .split("\n")
                  .slice(2)
                  .map((line, i) =>
                    line.startsWith("@@") ? (
                      i > 0 ? (
                        <hr key={i} />
                      ) : null
                    ) : (
                      <span
                        key={i}
                        className={
                          line.startsWith("-")
                            ? "was"
                            : line.startsWith("+")
                              ? "became"
                              : ""
                        }
                      >
                        {line.startsWith("-")
                          ? "原版　" + line.slice(1)
                          : line.startsWith("+")
                            ? "对照版　" + line.slice(1)
                            : line.slice(1)}
                        {"\n"}
                      </span>
                    ),
                  )}
              </pre>
            </div>
          ) : (
            !report.visual && <b>已提取的文字中未发现差异</b>
          )}
          <button className="btn" onClick={() => view(!show)}>
            {show ? "收起原件" : "对照原件"}
          </button>
          {show && (
            <div className="versionGrid">
              {rows.map((r, i) => (
                <Preview
                  row={r}
                  key={i + ":" + r.file.hash + ":" + page}
                  startPage={Math.min(
                    (diff?.page || 1) - 1,
                    Math.max(0, report.pages[i] - 1),
                  )}
                  close={() => view(false)}
                  dialog
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
