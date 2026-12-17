import { localSave, localValue } from "./localStore";
import { Schedule } from "./Schedule";
import { visit } from "./recent";
import { ReplyChecks } from "./DraftCheck";
import { useState, useEffect, useRef, useLayoutEffect, useMemo } from "react";
import {
  api,
  Item,
  FileRef,
  fmt,
  stamp,
  bytes,
  fresh,
  download,
  prefix,
  localDrafts,
  routeFor,
  modelConsent,
  tagsOf,
} from "./data";
import { useApp, FileButton } from "./ui";
import {
  Clock3,
  History,
  Paperclip,
  Search,
  BookOpen,
  Highlighter,
  FileText,
  Check,
  Plus,
} from "lucide-react";

type Props = { m: Item; change: (patch: object) => void };
export function Tools({
  m,
  change,
}: {
  m: Item;
  change: (patch: object) => void;
}) {
  const { d, run, toast, online } = useApp();
  const [versions, set] = useState<any[]>([]),
    [query, filter] = useState(""),
    [name, title] = useState("");
  const source = d.mail.find((x) => x.id === m.source);
  const polishAllowed =
    online &&
    source &&
    source.account === m.account &&
    routeFor(d, m.account, "reply");
  const size = m.files.reduce((sum: number, f: FileRef) => sum + f.size, 0);
  const files = d.mail
    .flatMap((x) =>
      x.files.map((file: FileRef) => ({
        file: {
          ...file,
          originId: x.id,
          originSubject: x.subject,
          originAccount: x.account,
        },
        subject: x.subject,
      })),
    )
    .filter((x) =>
      (x.subject + x.file.name).toLowerCase().includes(query.toLowerCase()),
    );
  const [style, select] = useState("正式");
  function format(mark: string) {
    const el = document.querySelector<HTMLTextAreaElement>(
      "dialog textarea[data-editor]",
    );
    if (!el) return;
    const a = el.selectionStart,
      b = el.selectionEnd;
    if (a === b) {
      toast("请先选中正文片段");
      return;
    }
    change({
      body:
        m.body.slice(0, a) + mark + m.body.slice(a, b) + mark + m.body.slice(b),
      rich: true,
    });
  }
  async function polish() {
    const cfg = routeFor(d, m.account, "reply");
    if (!cfg || !source || source.account !== m.account) {
      toast("请从已授权回复模型的原信起草");
      return;
    }
    const el = document.querySelector<HTMLTextAreaElement>(
      "dialog textarea[data-editor]",
    )!;
    const a = el.selectionStart,
      b = el.selectionEnd,
      part = a !== b ? m.body.slice(a, b) : m.body;
    if (!part.trim() || part.length > 8000) {
      toast("请选择 1 至 8000 字的正文");
      return;
    }
    const account = d.account.find((x) => x.id === m.account)!,
      identity = m.senderAlias || account.address,
      styleInfo = account.styles?.[identity];
    if (
      !confirm(
        "将原信和选中正文（未选择时为全文）交给 " +
          modelConsent(d, account, "reply", cfg).destination +
          " 润色？" +
          (styleInfo ? "\n附写作偏好：" + styleInfo.profile : ""),
      )
    )
      return;
    const answer = await api("/agent", {
      id: source.id,
      rev: source.rev,
      action: "reply",
      ...modelConsent(d, account, "reply", cfg).fields,
      policyRev: d.account.find((x) => x.id === m.account)?.policyRev || 0,
      attachments: [],
      identity,
      useStyle: !!styleInfo,
      rewrite: part,
      tone: style,
    });
    if (el.value !== m.body) {
      toast("正文已改动，请重新生成");
      return;
    }
    if (confirm("建议版本：\n" + answer.text + "\n\n替换原文？"))
      change({
        body:
          a === b
            ? answer.text
            : m.body.slice(0, a) + answer.text + m.body.slice(b),
        beforePolish: m.body,
      });
  }
  return (
    <>
      <details className="kit">
        <summary>{polishAllowed ? "排版、模板与润色" : "排版与模板"}</summary>
        <div className="stack">
          <div className="row wrap">
            <label className="row">
              <input
                type="checkbox"
                checked={!!m.rich}
                onChange={(e) => change({ rich: e.target.checked })}
              />
              富文本
            </label>
            {["**", "*", "__"].map((k, i) => (
              <button key={k} className="btn" onClick={() => format(k)}>
                {["加粗", "斜体", "下划线"][i]}
              </button>
            ))}
            <small>选中正文后点按钮。收件方同时收到纯文本和格式化版本。</small>
          </div>
          {polishAllowed && (
            <div className="row">
              <select value={style} onChange={(e) => select(e.target.value)}>
                {["正式", "简短", "礼貌拒绝", "请对方补充信息"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <button className="btn" onClick={() => run(polish)}>
                润色选段
              </button>
              {m.beforePolish && (
                <button
                  className="btn"
                  onClick={() =>
                    change({ body: m.beforePolish, beforePolish: "" })
                  }
                >
                  撤销润色
                </button>
              )}
            </div>
          )}
          <div className="row">
            <input
              placeholder="输入模板名称"
              value={name}
              onChange={(e) => title(e.target.value)}
            />
            <button
              className="btn"
              onClick={() =>
                run(async () => {
                  if (!name.trim() || !m.body) throw Error("请填写名称和正文");
                  await api(
                    "/records/template/" + fresh("template").id,
                    { title: name, body: m.body, subject: m.subject },
                    "PUT",
                  );
                  title("");
                }, "模板已保存")
              }
            >
              保存为模板
            </button>
          </div>
          <small>
            支持变量 {"{{收件人}}"}、{"{{日期}}"}，点击模板追加正文。
          </small>
          {(d.template || []).map((t) => (
            <div className="row" key={t.id}>
              <button
                className="blue"
                onClick={() =>
                  change({
                    body:
                      (m.body ? m.body + "\n" : "") +
                      t.body
                        .replaceAll("{{收件人}}", m.to || "{{收件人}}")
                        .replaceAll(
                          "{{日期}}",
                          new Date().toLocaleDateString("zh-CN"),
                        ),
                    subject: m.subject || t.subject,
                  })
                }
              >
                {t.title}
              </button>
              <button
                className="end"
                onClick={() => {
                  if (confirm("移除此模板？"))
                    run(() =>
                      api(
                        "/records/template/" + t.id,
                        { ...t, delete: true },
                        "PUT",
                      ),
                    );
                }}
              >
                移除
              </button>
            </div>
          ))}
        </div>
      </details>

      {source && <ReplyChecks draft={m} source={source} change={change} />}
      <details className="kit">
        <summary>
          历史附件 · 已选 {m.files.length} 个 · 传输约{" "}
          {bytes(Math.ceil(size * 1.37))}
        </summary>
        <input
          type="search"
          value={query}
          placeholder="搜索最近 500 封邮件中的附件"
          onChange={(e) => filter(e.target.value)}
        />
        <div className="pickFiles">
          {files.map(({ file, subject }, i) => (
            <button
              className="line"
              key={i}
              onClick={() => {
                if (size + file.size > 25 * 1024 * 1024)
                  return toast("附件总计超过 25 MB");
                if (m.files.some((x: FileRef) => x.hash === file.hash))
                  return toast("已添加此附件");
                if (
                  file.originAccount !== m.account &&
                  !confirm(
                    "附件来自其他邮箱，确认引用「" +
                      subject +
                      "」中的 " +
                      file.name +
                      "？",
                  )
                )
                  return;
                change({ files: [...m.files, file] });
              }}
            >
              <Plus />
              <span>
                <b>
                  {file.name} · {bytes(file.size)}
                </b>
                <small>{subject}</small>
              </span>
            </button>
          ))}
        </div>
      </details>
      <details className="kit">
        <summary>定时发送、签名与草稿版本</summary>
        <div className="stack">
          <Schedule m={m} change={change} />
          <label>
            签名
            <input
              value={m.signature || ""}
              onChange={(e) => change({ signature: e.target.value })}
            />
          </label>
          {m.rev > 0 && (
            <button
              className="btn"
              onClick={() =>
                run(async () => set(await api("/drafts/" + m.id + "/versions")))
              }
            >
              <History />
              查看 NAS 修订
            </button>
          )}
          {versions.map((x) => (
            <details key={x.version}>
              <summary>
                第 {x.version} 版 · {fmt(x.at)} · {x.files.length} 个附件
              </summary>
              <p className="body">{x.body}</p>
              <button
                className="blue"
                onClick={() => {
                  if (
                    confirm("恢复这份正文、主题与附件？收发地址维持当前选择。")
                  )
                    change({
                      body: x.body,
                      subject: x.subject,
                      files: x.files,
                      rich: x.rich,
                      signature: x.signature,
                    });
                }}
              >
                恢复内容
              </button>
            </details>
          ))}
        </div>
      </details>
    </>
  );
}

export function pref<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localValue(prefix + key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function remember(k: string, value: any) {
  localSave(prefix + k, JSON.stringify(value));
}
export function ReaderBody({ m }: { m: Item }) {
  const { run, compose, open, save, d } = useApp();
  const [headers, load] = useState<string[][]>([]),
    [query, search] = useState(""),
    [quote, select] = useState("");
  const [size, zoom] = useState(pref("textSize", 15)),
    [tag, tags] = useState(m.tags || "");
  const body = m.body || "（无正文）";
  const reader = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = reader.current;
    if (!el) return;
    const key = "position:" + m.id;
    // The parent dialog becomes visible after child layout effects.
    queueMicrotask(() => {
      if (el.isConnected) el.scrollTop = pref(key, 0);
    });
    return () => {
      remember(key, el.scrollTop);
    };
  }, [m.id]);
  const pos = body.search(
    /\n(?:-- \r?\n|On .{1,160}wrote:|[-—]+ ?原始邮件|[- ]+Original Message[- ]+|From: .+<[^>]+>)/i,
  );
  const [theme, paint] = useState(pref("readingTheme", "")),
    [height, line] = useState(pref("leading", 1.9)),
    [hit, focus] = useState(0);
  const sections = useMemo(() => {
    const text = pos > 0 ? body.slice(0, pos) : body;
    return (text.match(/(?:^>.*(?:\r?\n|$))+|^(?!>).*(?:\r?\n|$)/gm) || [text])
      .filter(Boolean)
      .flatMap((line: string) =>
        line.startsWith(">") ? [line] : line.match(/[\s\S]{1,700}/g) || [],
      );
  }, [body, pos]);
  const voice = useRef(0);
  const [speaking, speak] = useState(false);
  const [paragraph, locate] = useState<number>();
  function readAloud() {
    const seq = ++voice.current;
    speechSynthesis.cancel();
    if (speaking) {
      speak(false);
      return;
    }
    const start = Array.from(
      reader.current?.querySelectorAll("span[id]") || [],
    ).find(
      (x) =>
        x.getBoundingClientRect().bottom >=
        (reader.current?.getBoundingClientRect().top || 0),
    );
    let i = paragraph ?? Number(start?.id.slice(5) || 0);
    function next() {
      if (voice.current !== seq) return;
      while (
        i < sections.length &&
        (!sections[i].trim() || sections[i].startsWith(">"))
      )
        i++;
      if (i >= sections.length) {
        speak(false);
        locate(undefined);
        return;
      }
      const node = reader.current?.querySelector("#part-" + i);
      if (node && reader.current)
        reader.current.scrollTop +=
          node.getBoundingClientRect().top -
          reader.current.getBoundingClientRect().top -
          10;
      const utterance = new SpeechSynthesisUtterance(sections[i]);
      locate(i);
      speak(true);
      i++;
      utterance.onend = next;
      utterance.onerror = () => {
        if (voice.current === seq) speak(false);
      };
      speechSynthesis.speak(utterance);
    }
    next();
  }
  const matches = useMemo(
    () =>
      query ? body.toLowerCase().split(query.toLowerCase()).length - 1 : 0,
    [query, body],
  );
  useLayoutEffect(() => {
    const el = reader.current;
    if (!el || !query) return;
    const node = el.querySelectorAll("mark")[hit];
    if (node) {
      node.classList.add("current");
      el.scrollTop +=
        node.getBoundingClientRect().top - el.getBoundingClientRect().top - 38;
    }
    return () => node?.classList.remove("current");
  }, [hit, query, size, height]);
  function render(s: string) {
    if (!query) return s;
    const parts = s.split(
      new RegExp(
        "(" + query.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&") + ")",
        "ig",
      ),
    );
    return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p));
  }
  useEffect(() => {
    visit(d.epoch, "阅读", m as any);
    return () => {
      voice.current++;
      window.speechSynthesis?.cancel();
    };
  }, [m.id]);
  return (
    <>
      <div
        ref={reader}
        className={"body readerText " + theme}
        style={{ fontSize: size, lineHeight: height }}
        onPointerUp={(e) => {
          const selection = window.getSelection();
          if (
            selection &&
            e.currentTarget.contains(selection.anchorNode) &&
            e.currentTarget.contains(selection.focusNode)
          )
            select(selection.toString().slice(0, 5000));
        }}
      >
        {query
          ? render(body)
          : sections.map((s: string, i: number) =>
              s.startsWith(">") ? (
                <details key={i} id={"part-" + i}>
                  <summary>展开引用 · {s.trim().split("\n").length} 行</summary>
                  {s}
                </details>
              ) : (
                <span
                  key={i}
                  className={paragraph === i ? "spoken" : ""}
                  id={"part-" + i}
                >
                  {s}
                </span>
              ),
            )}
        {pos > 0 && !query && (
          <details>
            <summary>展开签名与引用</summary>
            {body.slice(pos)}
          </details>
        )}
      </div>
      {quote && (
        <button
          className="blue"
          onClick={() =>
            compose(
              m,
              "\n\n—— 节选自：" +
                m.subject +
                " · " +
                m.address +
                " · " +
                stamp(m.date).replace("T", " ") +
                " ——\n> " +
                quote.split("\n").join("\n> "),
            )
          }
        >
          引用所选 {quote.length} 字回复
        </button>
      )}
      <details className="kit">
        <summary>阅读工具、标签与原始邮件头</summary>
        <div className="stack">
          {sections.length > 1 && !query && (
            <select
              aria-label="正文目录"
              value=""
              onChange={(e) => {
                const el = reader.current,
                  node = el?.querySelector("#part-" + e.target.value);
                if (node instanceof HTMLDetailsElement) node.open = true;
                if (el && node)
                  el.scrollTop +=
                    node.getBoundingClientRect().top -
                    el.getBoundingClientRect().top;
              }}
            >
              <option disabled value="">
                正文目录 · {sections.length} 段
              </option>
              {sections.map((s: string, i: number) => (
                <option key={i} value={i}>
                  {i + 1} · {s.trim().slice(0, 22)}
                </option>
              ))}
            </select>
          )}
          <div className="row wrap">
            <select
              className="draftSwitch"
              aria-label="阅读主题"
              value={theme}
              onChange={(e) => {
                paint(e.target.value);
                remember("readingTheme", e.target.value);
              }}
            >
              <option value="">默认主题</option>
              <option value="paper">暖纸</option>
              <option value="night">夜间</option>
            </select>
            <select
              className="draftSwitch"
              aria-label="行距"
              value={height}
              onChange={(e) => {
                line(+e.target.value);
                remember("leading", +e.target.value);
              }}
            >
              {[1.4, 1.6, 1.9, 2.2].map((n) => (
                <option key={n} value={n}>
                  {n} 倍行距
                </option>
              ))}
            </select>
          </div>
          <input
            type="search"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              focus(0);
            }}
            placeholder="在正文中查找并高亮"
          />
          {query && (
            <div className="row wrap">
              <small>
                {matches ? hit + 1 : 0} / {matches}
              </small>
              <button
                className="btn"
                disabled={!matches}
                onClick={() => focus((hit - 1 + matches) % matches)}
              >
                上一处
              </button>
              <button
                className="btn"
                disabled={!matches}
                onClick={() => focus((hit + 1) % matches)}
              >
                下一处
              </button>
            </div>
          )}
          <div className="row wrap">
            {[13, 15, 18, 21].map((n) => (
              <button
                key={n}
                className={n === size ? "btn on" : "btn"}
                onClick={() => {
                  zoom(n);
                  remember("textSize", n);
                }}
              >
                {n} px
              </button>
            ))}
            {"speechSynthesis" in window && (
              <button
                className="btn"
                disabled={!!query && !speaking}
                onClick={readAloud}
              >
                {speaking
                  ? "停止朗读"
                  : paragraph !== undefined
                    ? "从本段继续朗读"
                    : "朗读正文"}
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                run(async () =>
                  load(
                    headers.length
                      ? []
                      : await api("/mail/" + m.id + "/headers"),
                  ),
                )
              }
            >
              邮件头
            </button>
          </div>
          {!!headers.length && (
            <div className="body">
              {headers.map(([k, v], i) => (
                <p key={i}>
                  <b>{k}：</b>
                  {v}
                </p>
              ))}
            </div>
          )}
          <div className="row wrap">
            {tagsOf(tag).map((t) => (
              <button
                key={t}
                className="btn"
                aria-label={"移除标签 " + t}
                onClick={() =>
                  tags(
                    tagsOf(tag)
                      .filter((x) => x !== t)
                      .join("，"),
                  )
                }
              >
                {t} ×
              </button>
            ))}
          </div>
          <div className="row">
            <input
              value={tag}
              onChange={(e) => tags(e.target.value)}
              placeholder="多个标签用逗号分隔"
            />
            <button
              className="btn"
              onClick={() =>
                save({ ...m, tags: tagsOf(tag).join("，") }, "标签已保存")
              }
            >
              保存标签
            </button>
          </div>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                open(
                  "task",
                  fresh("task", {
                    title: "回电脑处理：" + m.subject,
                    source: m.id,
                    lane: "desktop",
                    deskDevice: "browser",
                    deskFile:
                      m.files.length === 1 ? "0:" + m.files[0].hash : "",
                    done: false,
                  }),
                )
              }
            >
              回电脑处理
            </button>
          </div>
        </div>
      </details>
    </>
  );
}
