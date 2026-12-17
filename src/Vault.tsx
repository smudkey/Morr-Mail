import { Documents } from "./Documents";
import { Research } from "./Research";
import { Space } from "./Space";
import { PrintMail } from "./PrintMail";
import { Versions } from "./Versions";
import { localPage, rememberPage } from "./cache";
import { visit, pageOf, FileRow } from "./recent";
import { History } from "./History";
import { Shelf, Shelve } from "./Shelf";
import { useEffect, useState } from "react";
import { get, keys } from "./localStore";
import {
  day,
  fresh,
  api,
  prefix,
  fileKey,
  pinKey,
  cachedFile,
  fmt,
  bytes,
  download,
  Item,
  FileRef,
  upload,
} from "./data";
import { useApp, FileButton, Empty } from "./ui";
import {
  FileText,
  Plus,
  Download,
  Folder,
  Mail,
  Search,
  Archive,
  ArrowUpRight,
  HardDrive,
  Check,
} from "lucide-react";
import { OfflineLibrary } from "./Packs";

type Row = FileRow;
const ref = (r: Row) => ({ mid: r.id, hash: r.file.hash });
const key = (r: Row) => r.id + "/" + r.file.hash;
export function Preview({
  row,
  close,
  dialog = false,
  startPage,
}: {
  row: Row;
  close: () => void;
  dialog?: boolean;
  startPage?: number;
}) {
  const { d, online, open, toast, run } = useApp();
  const pdf = /\.pdf$/i.test(row.file.name),
    isImage = /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(row.file.name);
  const [page, move] = useState(() =>
      pdf ? (startPage ?? pageOf(d.epoch, row)) : 0,
    ),
    [url, set] = useState(""),
    [retry, reload] = useState(0),
    [result, show] = useState<{
      pages: number;
      text?: string;
      sections?: { label: string; text: string }[];
      limited?: boolean;
    }>(),
    [part, selectPart] = useState(0),
    [error, fail] = useState(""),
    [cached, status] = useState(false),
    [pin, mark] = useState(false),
    [fallback, embed] = useState(false),
    [loading, lock] = useState(false);
  const cacheId = d.epoch + ":" + key(row) + ":" + page;
  const source = d.mail.find((m) => m.id === row.id);
  useEffect(() => {
    let alive = true,
      uri = "";
    fail("");
    lock(true);
    set("");
    status(false);
    embed(false);
    async function load() {
      const pinned = !!(await get(pinKey(row.file.hash)));
      const available = pinned || !!(await get(fileKey(row.file.hash)));
      if (alive) mark(pinned);
      if (pdf) {
        const cached = await localPage(prefix, cacheId);
        if (!cached && online) {
          const [blob, meta] = await Promise.all([
            api(
              "/library/" + row.id + "/" + row.file.hash + "/page/" + page,
              undefined,
              "GET",
              true,
            ),
            api("/library/text", ref(row)),
          ]);
          if (!alive) return;
          const data = {
            blob,
            pages: meta.pages,
            mid: row.id,
            box: source?.box || row.box || "",
            account: row.account,
            name: row.file.name + " · 第 " + (page + 1) + " 页",
          };
          const kept = await rememberPage(prefix, cacheId, data);
          if (!alive) return;
          status(kept);
          show(meta);
          uri = URL.createObjectURL(blob);
        } else if (cached) {
          if (!alive) return;
          status(true);
          show((previous) => ({ ...previous, pages: cached.pages }));
          uri = URL.createObjectURL(cached.blob);
        } else if (available) {
          const file = await get<Blob>(fileKey(row.file.hash));
          if (!alive || !file) return;
          uri = URL.createObjectURL(
            file.slice(0, file.size, "application/pdf"),
          );
          embed(true);
        } else throw Error("此页未缓存，请联网后重试，或返回已读页。");
      } else if (isImage) {
        const b = await cachedFile({ ...row.file, originId: row.id });
        if (!alive) return;
        uri = URL.createObjectURL(
          b.slice(
            0,
            b.size,
            "image/" +
              row.file.name
                .split(".")
                .pop()!
                .toLowerCase()
                .replace("jpg", "jpeg"),
          ),
        );
      } else if (online) {
        const data = await api("/library/text", ref(row));
        if (alive) show(data);
      } else {
        const file = await cachedFile({ ...row.file, originId: row.id });
        const text = /\.(txt|md|csv|json|ics)$/i.test(row.file.name)
          ? await file.text()
          : "请下载原文件查看。";
        if (alive) show({ pages: 1, text });
      }
      if (alive) {
        set(uri);
        visit(d.epoch, "预览", row, row.file, page);
      }
    }
    load()
      .catch((e) => {
        if (alive) fail(String(e));
      })
      .finally(() => {
        if (alive) lock(false);
      });
    return () => {
      alive = false;
      if (uri) URL.revokeObjectURL(uri);
    };
  }, [cacheId, online, retry]);
  return (
    <div className="previewPane stack">
      <div className="row wrap">
        <b>{row.file.name}</b>
        <small>{bytes(row.file.size)}</small>
        <button className="btn end" onClick={close}>
          {dialog ? "关闭预览" : "返回资料库"}
        </button>
      </div>
      <button
        className="blue"
        onClick={() =>
          run(async () =>
            open("read", source || (await api("/mail/" + row.id))),
          )
        }
      >
        原信 · {row.subject}
      </button>
      <div className="row wrap">
        <small>
          {pin ? "原件已固定" : cached ? "本页可离线" : "原件未固定"}
        </small>
        {!pin && online && (
          <button
            className="btn"
            onClick={() =>
              run(async () => {
                await cachedFile({ ...row.file, originId: row.id }, true);
                mark(true);
              }, "原件已固定到本机")
            }
          >
            保存原件供离线使用
          </button>
        )}
        <FileButton file={row.file} source={row} />
      </div>
      {pdf && (
        <div className="row wrap pdfNav">
          <button
            className="btn"
            disabled={loading || page === 0}
            onClick={() => move(page - 1)}
          >
            上一页
          </button>
          <b>
            第 {page + 1} 页{result?.pages ? " / " + result.pages : ""}
          </b>
          <button
            className="btn"
            disabled={loading || !result?.pages || page + 1 >= result.pages}
            onClick={() => move(page + 1)}
          >
            下一页
          </button>
          {page > 0 && (
            <button className="blue" onClick={() => move(0)}>
              首页
            </button>
          )}
        </div>
      )}
      {loading && <small>正在加载…</small>}
      {error && (
        <div className="notice">
          {error}
          <button className="btn" onClick={() => reload(retry + 1)}>
            重试
          </button>
        </div>
      )}
      {url &&
        (fallback ? (
          <iframe
            title={row.file.name}
            src={url + "#page=" + (page + 1)}
            sandbox=""
          />
        ) : (
          <img src={url} alt={row.file.name} />
        ))}
      {pdf && result && result.text === undefined && online && (
        <button
          className="blue"
          onClick={() =>
            run(async () => show(await api("/library/text", ref(row))))
          }
        >
          查看已提取文字
        </button>
      )}
      {result?.sections?.length ? (
        <section className="kit stack">
          <div className="row wrap">
            <button
              className="btn"
              disabled={!part}
              onClick={() => selectPart(part - 1)}
            >
              上一节
            </button>
            <select
              aria-label="选择文档段落、幻灯片或工作表"
              className="compact"
              value={part}
              onChange={(ev) => selectPart(+ev.target.value)}
            >
              {result.sections.map((s, i) => (
                <option key={i} value={i}>
                  {s.label} · {i + 1}/{result.pages}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={part >= result.pages - 1}
              onClick={() => selectPart(part + 1)}
            >
              下一节
            </button>
          </div>
          <small>
            按原文件中的文字和已保存数值展示，未重算公式。图表及排版请核对原件。
          </small>
          {result.limited && (
            <p className="warn">预览已截断，完整内容请下载原件。</p>
          )}
          <p className="body">
            {result.sections[part]?.text || "本节没有可读文字，请查看原件。"}
          </p>
        </section>
      ) : (
        result?.text !== undefined && (
          <details open={!pdf}>
            <summary>已提取文字 · 可在资料库检索</summary>
            <p className="body">{result.text || "没有可提取的文本"}</p>
          </details>
        )
      )}
    </div>
  );
}
function ArchiveExport() {
  const { d, run } = useApp();
  const year = new Date().getFullYear();
  const [opts, set] = useState({
    account: "",
    box: "",
    start: year + "-01-01",
    end: year + "-12-31",
    attachments: false,
    notes: false,
  });
  const [result, preview] = useState<any>(),
    [busy, lock] = useState(false);
  function change(diff: Partial<typeof opts>) {
    set({ ...opts, ...diff });
    preview(null);
  }
  const [letters, print] = useState<Item[]>();
  async function submit(save = false, format = "eml") {
    lock(true);
    const range = {
      ...opts,
      start: +new Date(opts.start + "T00:00"),
      end: +new Date(opts.end + "T24:00"),
    };
    const ok = await run(async () => {
      if (format === "print") {
        const p = await api("/library/archive", {
          ...range,
          version: result.version,
          format,
        });
        print(p.letters);
      } else if (save)
        await download(
          await api(
            "/library/archive",
            { ...range, version: result.version, format },
            "POST",
            true,
          ),
          (format === "files" ? "独立附件-" : "邮件归档-") +
            opts.start +
            "-" +
            opts.end +
            ".zip",
        );
      else preview(await api("/library/archive", range));
    });
    if (!ok) preview(null);
    lock(false);
  }
  return (
    <details className="kit">
      <summary>按年度或目录导出</summary>
      {letters && (
        <PrintMail {...opts} letters={letters} close={() => print(undefined)} />
      )}
      <fieldset className="stack" disabled={busy}>
        <div className="row wrap filters">
          <select
            aria-label="归档邮箱"
            value={opts.account}
            onChange={(e) => change({ account: e.target.value })}
          >
            <option value="">全部邮箱</option>
            {d.account.map((a) => (
              <option key={a.id} value={a.id}>
                {a.address}
              </option>
            ))}
          </select>
          <select
            aria-label="归档目录"
            value={opts.box}
            onChange={(e) => change({ box: e.target.value })}
          >
            <option value="">全部目录</option>
            <option value="inbox">收件箱</option>
            <option value="archive">归档</option>
            <option value="sent">已发送</option>
            <option value="remoteDraft">远端草稿</option>
            <option value="trash">垃圾箱</option>
          </select>
        </div>
        <div className="row wrap archiveDates">
          <label>
            开始日期
            <input
              type="date"
              value={opts.start}
              onChange={(e) => change({ start: e.target.value })}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              value={opts.end}
              onChange={(e) => change({ end: e.target.value })}
            />
          </label>
          <button
            className="btn"
            onClick={() =>
              change({ start: year - 1 + "-01-01", end: year - 1 + "-12-31" })
            }
          >
            去年
          </button>
          <button
            className="btn"
            onClick={() =>
              change({ start: year + "-01-01", end: day(Date.now()) })
            }
          >
            今年至今
          </button>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={opts.attachments}
            onChange={(e) => change({ attachments: e.target.checked })}
          />
          额外解出独立附件
        </label>
        <label className="row">
          <input
            type="checkbox"
            checked={opts.notes}
            onChange={(e) => change({ notes: e.target.checked })}
          />
          清单和打印稿包含私人备注、星标、已读与标签
        </label>
        <small>
          原信 EML 含原始附件。每次最多 1,000 封、128 MB，导出后原信保留。
        </small>
        <div className="row wrap">
          <button className="btn" onClick={() => submit()}>
            预览归档
          </button>
          {result && (
            <>
              <b>
                {result.count} 封 · {result.files} 个附件 · {bytes(result.size)}
              </b>
              {result.size > 128 * 1024 * 1024 ? (
                <small>请缩小范围</small>
              ) : (
                result.count > 0 && (
                  <>
                    <button className="primary" onClick={() => submit(true)}>
                      下载归档 ZIP
                    </button>
                    {opts.attachments && result.files > 0 && (
                      <button
                        className="btn"
                        onClick={() => submit(true, "files")}
                      >
                        只下载附件 ZIP
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => submit(true, "print")}
                    >
                      批量打印预览
                    </button>
                  </>
                )
              )}
            </>
          )}
        </div>
      </fieldset>
    </details>
  );
}
function Transfer() {
  const { d, run, toast } = useApp();
  const [state, set] = useState<any>(),
    [space, stats] = useState<any>(),
    [uploads, show] = useState<any[]>([]),
    [busy, lock] = useState(false);
  useEffect(() => {
    api("/migration/files")
      .then(show)
      .catch(() => {});
    api("/library/space")
      .then(stats)
      .catch((e) => toast(String(e)));
  }, [d.total, d.checkpoint, state]);
  return (
    <div className="stack">
      {space && (
        <section className="pack stack">
          <b className="row">
            <HardDrive />
            附件空间
          </b>
          <div>
            按引用 {bytes(space.total)} · 去重后 {bytes(space.unique)} · 节省{" "}
            {bytes(space.total - space.unique)}
          </div>
          <Space report={space} />
          <details>
            <summary>按账号、年份和格式查看</summary>
            {space.groups.map((g: any, i: number) => (
              <div className="line wrap" key={i}>
                {d.account.find((a) => a.id === g.account)?.address} · {g.year}{" "}
                · {g.type}
                <small className="end">
                  {g.count} 个 · 按引用 {bytes(g.bytes)} · 组内去重{" "}
                  {bytes(g.unique)} · 共享 {g.repeated} 种 · 至少 10 MB 的附件{" "}
                  {g.large} 个
                </small>
              </div>
            ))}
          </details>
        </section>
      )}
      <ArchiveExport />
      <History />
      <h3>导入历史邮箱</h3>
      <small>
        选择 MBOX 文件（100 MB 以内）上传至 NAS
        预检。确认后导入本地邮箱的归档目录，重新选择同一文件可续导。
      </small>
      <label className="btn">
        <Archive />
        选择 MBOX
        <input
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const form = new FormData();
            form.append("file", f);
            e.target.value = "";
            run(async () => set(await api("/migration/scan", form)));
          }}
        />
      </label>

      {state && (
        <section className="kit stack">
          <b>
            处理进度 {state.cursor} / {state.total} 封
          </b>
          <progress max={state.total} value={state.cursor} />
          <small>
            新增 {state.imported || 0} 封 · 重复 {state.duplicates || 0} 封 ·
            失败 {state.errors.length} 封
            {state.cursor >
            (state.imported || 0) +
              (state.duplicates || 0) +
              state.errors.length
              ? " · 旧版进度未分类"
              : ""}
          </small>
          {state.examples.map((s: string, i: number) => (
            <p key={i}>{s}</p>
          ))}
          {state.errors.length > 0 && (
            <p className="warn">解析失败序号：{state.errors.join("、")}</p>
          )}
          {state.cursor < state.total ? (
            <button
              disabled={busy}
              className="primary"
              onClick={async () => {
                lock(true);
                await run(async () => {
                  const r = await api("/migration/step", { hash: state.hash });
                  set({ ...state, ...r });
                });
                lock(false);
              }}
            >
              确认导入下一批 · {Math.min(25, state.total - state.cursor)} 封
            </button>
          ) : (
            <p className="good">导入结束</p>
          )}
        </section>
      )}
      {uploads.length > 0 && (
        <details className="kit">
          <summary>NAS 临时源文件 · {uploads.length} 份</summary>
          <small>
            清理只删除上传的 MBOX
            文件。已导入的邮件和进度保留，可重新选择同一文件续导。
          </small>
          {uploads.map((u) => (
            <div className="line wrap" key={u.hash}>
              {u.hash.slice(0, 10)} · {bytes(u.size)} · 已处理 {u.cursor} 封
              <button
                className="end danger"
                disabled={busy}
                onClick={() => {
                  if (confirm("清除此临时文件？"))
                    run(async () => {
                      await api(
                        "/migration/files/" + u.hash,
                        undefined,
                        "DELETE",
                      );
                      show(uploads.filter((x) => x.hash !== u.hash));
                      if (state?.hash === u.hash) set(null);
                    });
                }}
              >
                清理临时文件
              </button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
export function Vault({ query }: { query: string }) {
  const { d, online, save, open, compose, run, toast } = useApp();
  const [category, categorize] = useState("");
  const [tab, choose] = useState(""),
    [q, search] = useState(query),
    [account, filter] = useState(""),
    [ext, type] = useState(""),
    [large, min] = useState(0),
    [after, start] = useState(""),
    [before, end] = useState("");
  const [rows, set] = useState<Row[]>([]),
    [more, next] = useState(false),
    [offset, page] = useState(0),
    [selected, pick] = useState<Row[]>([]),
    [preview, view] = useState<Row>(),
    [diff, compare] = useState<Row[]>(),
    [pinned, mark] = useState<Set<string>>(new Set());
  const group = d.collection.find((x) => x.id === tab);
  const low = after ? +new Date(after + "T00:00") : 0,
    high = before ? +new Date(before + "T24:00") : 0;
  const params = new URLSearchParams({
    q,
    account,
    ext,
    collection: group?.id || "",
    category,
    large: String(large),
    after: String(low),
    before: String(high),
    offset: String(offset),
  });
  useEffect(() => {
    page(0);
    pick([]);
    compare(undefined);
  }, [q, account, ext, large, low, high, tab, category]);
  useEffect(() => {
    let alive = true;
    keys().then((k) => mark(new Set(k.map(String))));
    if (
      tab === "research" ||
      tab === "offline" ||
      tab === "transfer" ||
      tab === "shelf"
    )
      return;
    const local = d.mail.flatMap((m) =>
      m.files.map((file: FileRef) => ({
        id: m.id,
        subject: m.subject,
        box: m.box,
        sender: m.sender,
        date: m.date,
        account: m.account,
        file,
      })),
    );
    const fallback = () => {
      set(
        local.filter(
          (r) =>
            !d.account.find((a) => a.id === r.account)?.disabled &&
            (!account || r.account === account) &&
            (!category ||
              (category === "star"
                ? d.mail.some((m) => m.id === r.id && m.star)
                : category === "notes"
                  ? (r.file.name + r.subject).includes("纪要")
                  : category === "sheets"
                    ? /\.(csv|xlsx?|ods|numbers)$/i.test(r.file.name)
                    : /\.(jpe?g|png|webp|svg|fig|psd|ai|sketch)$/i.test(
                        r.file.name,
                      ))) &&
            (!ext || r.file.name.toLowerCase().endsWith("." + ext)) &&
            r.file.size >= large &&
            r.date >= low &&
            (!high || r.date < high) &&
            (r.subject + r.sender + r.file.name)
              .toLowerCase()
              .includes(q.toLowerCase()),
        ),
      );
      next(false);
    };
    if (!online) {
      fallback();
      return;
    }
    const timer = setTimeout(
      () =>
        api("/library?" + params)
          .then((res) => {
            if (alive) {
              set(res.items);
              next(res.more);
            }
          })
          .catch(() => {
            if (alive) {
              fallback();
              toast("仅显示本机索引");
            }
          }),
      150,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [params.toString(), online, tab, d.asof]);

  const list = rows.filter((x) => !group || group.members.includes(key(x)));
  const source = async (r: Row) =>
    d.mail.find((m) => m.id === r.id) || (await api("/mail/" + r.id));
  if (diff)
    return (
      <Versions
        Preview={Preview}
        row={diff[0]}
        pair={diff[1]}
        close={() => compare(undefined)}
      />
    );
  if (preview)
    return (
      <div className="card workspace">
        <Preview row={preview} close={() => view(undefined)} />
      </div>
    );
  return (
    <div className="card workspace">
      <div className="row wrap">
        <h2>资料库</h2>
        <button className="primary end" onClick={() => open("collection")}>
          <Plus />
          新建资料集
        </button>
      </div>
      <div className="tabs">
        {[
          { id: "", title: "全部附件" },
          { id: "research", title: "项目研究" },
          { id: "offline", title: "离线资料" },
          { id: "shelf", title: "NAS 书库" },
          { id: "transfer", title: "空间与导入" },
          ...d.collection,
        ].map((x) => (
          <button
            key={x.id}
            className={x.id === tab ? "on" : ""}
            onClick={() => choose(x.id)}
          >
            {x.title}
          </button>
        ))}
      </div>
      {tab === "research" ? (
        <Research />
      ) : tab === "shelf" ? (
        <Shelf />
      ) : tab === "offline" ? (
        <OfflineLibrary />
      ) : tab === "transfer" ? (
        <Transfer />
      ) : (
        <>
          {group && (
            <div className="row wrap">
              <b>{group.title}</b>
              <small>
                {group.note}{" "}
                {group.expires ? "有效期至 " + fmt(group.expires) : ""}
              </small>
              <button
                className="end blue"
                onClick={() => open("collection", group)}
              >
                管理资料集
              </button>
            </div>
          )}
          {group &&
            group.members
              .filter((s: string) => s.endsWith("/mail"))
              .map((s: string) => {
                const mid = s.split("/")[0],
                  m = d.mail.find((x) => x.id === mid),
                  ref = group.refs?.[s] || m;
                if (
                  (account && ref?.account !== account) ||
                  (q &&
                    !(ref?.subject + " " + ref?.sender)
                      .toLowerCase()
                      .includes(q.toLowerCase()))
                )
                  return null;
                return (
                  <div key={s} className="line wrap">
                    <button
                      className="entry"
                      onClick={() =>
                        run(async () =>
                          open("read", m || (await api("/mail/" + mid))),
                        )
                      }
                    >
                      <b>原信 · {ref?.subject || "查看邮件"}</b>
                      <small>
                        {ref?.sender} · 加入时版本 {ref?.rev}
                      </small>
                    </button>
                    <button
                      onClick={() =>
                        save(
                          {
                            ...group,
                            members: group.members.filter(
                              (x: string) => x !== s,
                            ),
                          },
                          "已移出，原信保留",
                        )
                      }
                    >
                      移出原信
                    </button>
                  </div>
                );
              })}
          <div className="row wrap filters">
            <input
              type="search"
              placeholder="搜索文件名、来源、主题或已提取文字"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <select value={account} onChange={(e) => filter(e.target.value)}>
              <option value="">全部邮箱</option>
              {d.account.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.address}
                </option>
              ))}
            </select>
          </div>
          <details className="kit">
            <summary>筛选 · 格式、大小和日期</summary>
            <div className="row wrap">
              <label>
                扩展名
                <input
                  value={ext}
                  placeholder="pdf"
                  onChange={(e) =>
                    type(e.target.value.toLowerCase().replace(/^\./, ""))
                  }
                />
              </label>
              <label>
                最小大小
                <select value={large} onChange={(e) => min(+e.target.value)}>
                  {[0, 1, 5, 10, 20].map((n) => (
                    <option key={n} value={n * 1048576}>
                      {n ? n + " MB" : "不限"}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                开始日期
                <input
                  type="date"
                  value={after}
                  onChange={(e) => start(e.target.value)}
                />
              </label>
              <label>
                截止日期
                <input
                  type="date"
                  value={before}
                  onChange={(e) => end(e.target.value)}
                />
              </label>
            </div>
          </details>
          <div className="row wrap">
            <label className="row">
              <input
                type="checkbox"
                checked={!!list.length && list.length === selected.length}
                onChange={(e) => pick(e.target.checked ? list : [])}
              />
              全选本页 · {list.length}
            </label>
            {selected.length > 0 && (
              <>
                <button
                  className="btn"
                  onClick={() =>
                    run(async () =>
                      download(
                        await api(
                          "/library/bundle",
                          { files: selected.map(ref) },
                          "POST",
                          true,
                        ),
                        "附件.zip",
                      ),
                    )
                  }
                >
                  打包下载
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (
                      selected.reduce((n, r) => n + r.file.size, 0) >
                      25 * 1024 * 1024
                    )
                      return toast("附件合计超过 25MB");
                    open("compose", {
                      ...fresh("draft"),
                      account: selected[0].account,
                      to: "",
                      subject: "",
                      body: "",
                      files: selected.map((x) => ({
                        ...x.file,
                        originId: x.id,
                        originSubject: x.subject,
                        originAccount: x.account,
                      })),
                    });
                  }}
                >
                  引用写信
                </button>
                {selected.length === 2 && (
                  <button className="btn" onClick={() => compare(selected)}>
                    对比文字
                  </button>
                )}
              </>
            )}
            {offset > 0 && (
              <button className="end" onClick={() => page(offset - 150)}>
                上一页
              </button>
            )}
            {more && <button onClick={() => page(offset + 150)}>下一页</button>}
          </div>
          {online && <Documents selected={selected.map(ref)} />}
          {selected.length > 0 && (
            <Shelve
              key={selected.map(key).join(":")}
              entries={selected.map(ref)}
            />
          )}
          <div className="tabs wrap">
            {Object.entries({
              "": "全部",
              sheets: "表格",
              design: "设计稿",
              notes: "纪要",
              star: "收藏",
            }).map(([v, s]) => (
              <button
                key={v}
                className={category === v ? "on" : ""}
                onClick={() => categorize(v)}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="vaultCards">
            {list.map((r, i) => (
              <div className="line wrap" key={key(r) + i}>
                <input
                  type="checkbox"
                  aria-label={"选择" + r.file.name}
                  checked={selected.some((x) => key(x) === key(r))}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...selected, r]
                        : selected.filter((a) => key(a) !== key(r)),
                    )
                  }
                />
                <button className="entry" onClick={() => view(r)}>
                  <b className="row">
                    <FileText />
                    {r.file.name}
                  </b>
                  <small>
                    {r.sender} · {fmt(r.date)} · {bytes(r.file.size)}
                    {pinned.has(fileKey(r.file.hash)) ? " · 可离线" : ""}
                    {r.indexed ? " · 已索引" : ""}
                  </small>
                </button>
                <button
                  className="blue"
                  onClick={() => run(async () => open("read", await source(r)))}
                >
                  原信
                  <ArrowUpRight />
                </button>
                <button className="blue" onClick={() => compare([r])}>
                  查版本
                </button>
                <button
                  title="下载"
                  onClick={() =>
                    run(async () => {
                      await download(
                        await cachedFile({ ...r.file, originId: r.id }),
                        r.file.name,
                      );
                      visit(d.epoch, "下载", r, r.file);
                    })
                  }
                >
                  <Download />
                </button>
                {group ? (
                  <button
                    onClick={() =>
                      save({
                        ...group,
                        members: group.members.filter(
                          (k: string) => k !== key(r),
                        ),
                      })
                    }
                  >
                    移出
                  </button>
                ) : (
                  !!d.collection.length && (
                    <select
                      value=""
                      className="compact"
                      onChange={(e) => {
                        const x = d.collection.find(
                          (a) => a.id === e.target.value,
                        )!;
                        save(
                          {
                            ...x,
                            members: [...new Set([...x.members, key(r)])],
                          },
                          "已加入",
                        );
                      }}
                    >
                      <option value="" disabled>
                        加入资料集
                      </option>
                      {d.collection.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.title}
                        </option>
                      ))}
                    </select>
                  )
                )}
              </div>
            ))}
          </div>
          {!list.length && (
            <Empty>
              未找到符合条件的附件
              <button
                className="blue"
                onClick={() => {
                  choose("");
                  categorize("");
                  filter("");
                  type("");
                  min(0);
                  start("");
                  end("");
                  search("");
                  page(0);
                }}
              >
                查看全部
              </button>
            </Empty>
          )}
        </>
      )}
    </div>
  );
}
