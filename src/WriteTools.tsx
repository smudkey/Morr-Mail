import { useState } from "react";
import { fresh, Item, FileRef } from "./data";
import { useApp } from "./ui";

type Props = { m: Item; change: (patch: object) => void };
const split = (s: string = "") =>
  s
    .split(/[,;，；\r\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
const destinations = { to: "收件人", cc: "抄送", bcc: "密送" };

export function RecipientGroups({ m, change }: Props) {
  const { d, online, save, toast } = useApp();
  const [edit, set] = useState<Item>(),
    [busy, lock] = useState(false);
  const groups = (d.recipientGroup || []).filter(
    (g) => g.account === m.account,
  );
  function add(group: Item, key: string) {
    const existing = new Set(
      Object.keys(destinations)
        .flatMap((k) => split(m[k]))
        .map((x) => x.toLowerCase()),
    );
    const added = group.addresses.filter(
      (x: string) => !existing.has(x.toLowerCase()),
    );
    if (!added.length) return toast("所有地址均已填写");
    change({ [key]: [...split(m[key]), ...added].join(", ") });
    toast(
      "已加入 " +
        added.length +
        " 个地址，跳过 " +
        (group.addresses.length - added.length) +
        " 个重复项",
    );
  }
  async function persist(row: Item) {
    lock(true);
    try {
      if (await save(row, row.delete ? "已移除群组" : "群组已保存"))
        set(undefined);
    } finally {
      lock(false);
    }
  }
  return (
    <details className="kit">
      <summary>收件人群组 · {groups.length}</summary>
      <fieldset disabled={busy} className="stack">
        <small>
          仅显示当前发件邮箱的群组。已在收件、抄送或密送中的地址会跳过。
        </small>
        {groups.map((g) => (
          <div key={g.id}>
            <b>
              {g.title} · {g.addresses.length} 人
            </b>
            <small style={{ display: "block", overflowWrap: "anywhere" }}>
              {g.addresses.join("、")}
            </small>
            <div className="row wrap">
              {Object.entries(destinations).map(([key, title]) => (
                <button key={key} className="blue" onClick={() => add(g, key)}>
                  加入{title}
                </button>
              ))}
              <button
                className="end"
                disabled={!online || !!edit}
                onClick={() => set({ ...g, text: g.addresses.join(", ") })}
              >
                编辑群组
              </button>
            </div>
          </div>
        ))}
        {!online && <small>联网后可管理群组</small>}
        {edit ? (
          <>
            <label>
              群组名称
              <input
                value={edit.title}
                maxLength={60}
                onChange={(e) => set({ ...edit, title: e.target.value })}
              />
            </label>
            <label>
              成员邮箱
              <textarea
                rows={3}
                value={edit.text}
                placeholder="用逗号或换行分隔，最多 100 个"
                onChange={(e) => set({ ...edit, text: e.target.value })}
              />
            </label>
            <div className="row wrap">
              <button
                className="btn"
                disabled={
                  !online || !edit.title.trim() || !split(edit.text).length
                }
                onClick={() =>
                  persist({ ...edit, addresses: split(edit.text) })
                }
              >
                保存群组
              </button>
              <button onClick={() => set(undefined)}>取消编辑</button>
              {!!edit.rev && (
                <button
                  className="danger end"
                  disabled={!online}
                  onClick={() => {
                    if (
                      confirm(
                        "移除群组「" +
                          edit.title +
                          "」？已填入的收件地址保留。",
                      )
                    )
                      void persist({ ...edit, delete: true });
                  }}
                >
                  移除群组
                </button>
              )}
            </div>
          </>
        ) : (
          <button
            className="blue"
            disabled={!online}
            onClick={() =>
              set(
                fresh("recipientGroup", {
                  title: "",
                  account: m.account,
                  text: m.to || "",
                }),
              )
            }
          >
            新建群组
          </button>
        )}
      </fieldset>
    </details>
  );
}

const terms: Record<string, string> = {
  teh: "the",
  recieve: "receive",
  recieved: "received",
  attachement: "attachment",
  attachements: "attachments",
  adress: "address",
  tommorrow: "tomorrow",
  seperate: "separate",
  definately: "definitely",
  reguards: "regards",
  metting: "meeting",
  请查数: "请查收",
  尽块: "尽快",
  以收到: "已收到",
  联糸: "联系",
  付件: "附件",
  确任: "确认",
  安祥: "安详",
  截止目前: "截至目前",
};
const pattern = new RegExp(
  Object.keys(terms)
    .map((x) => (/^[a-z]+$/.test(x) ? "\\b" + x + "\\b" : x))
    .join("|"),
  "gi",
);

export function ReviewText({ m, change }: Props) {
  const [active, toggle] = useState(false);
  const suggestions = active
    ? ["subject", "body"].flatMap((key) => {
        const source: string = m[key] || "";
        const hits = [];
        for (const match of source.matchAll(pattern)) {
          const start = match.index!,
            word = match[0],
            end = start + word.length;
          let fix = terms[word.toLowerCase()];
          if (/^[A-Z]/.test(word))
            fix =
              word === word.toUpperCase()
                ? fix.toUpperCase()
                : fix[0].toUpperCase() + fix.slice(1);
          hits.push(
            <div key={key + start} className="row wrap">
              <span>
                {key === "body" ? "正文" : "主题"}：
                {source.slice(Math.max(start - 10, 0), start)}
                <mark>{word}</mark>
                {source.slice(end, end + 10)}
              </span>
              <button
                className="blue end"
                onClick={() =>
                  change({
                    [key]: source.slice(0, start) + fix + source.slice(end),
                  })
                }
              >
                改为 {fix}
              </button>
            </div>,
          );
          if (hits.length === 10) break;
        }
        return hits;
      })
    : [];
  return (
    <details className="kit" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>本地拼写检查</summary>
      <small>
        按常见中英文错词提示，主题和正文各显示前 10 处，点击后逐处替换。
      </small>
      {suggestions.length ? suggestions : <p>未匹配到常见错词</p>}
    </details>
  );
}

export function Placeholder({ m, change, token }: Props & { token: string }) {
  const [value, set] = useState("");
  return (
    <div className="row notice">
      <input
        aria-label={"填写" + token}
        placeholder={"待填写：" + token}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <button
        className="blue"
        disabled={!value.trim()}
        onClick={() =>
          change({
            subject: (m.subject || "").replaceAll(token, () => value),
            body: (m.body || "").replaceAll(token, () => value),
          })
        }
      >
        填入全部
      </button>
    </div>
  );
}

function drawGrid(source: string) {
  const rows = source
    .replace(/\r\n?/g, "\n")
    .replace(/\n+$/, "")
    .split("\n")
    .map((line) => line.split("\t"));
  const cols = rows[0].length;
  if (
    !source.trim() ||
    cols < 2 ||
    cols > 8 ||
    rows.length > 40 ||
    rows.some((r) => r.length !== cols)
  )
    throw Error("请粘贴 2 至 8 列、最多 40 行的表格，每行列数须相同。");
  const canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d");
  if (!ctx) throw Error("当前设备无法绘制图片");
  const font = "26px sans-serif";
  ctx.font = font;
  const widths = rows[0].map((_, i) =>
    Math.max(
      136,
      ...rows.map((r) => Math.ceil(ctx.measureText(r[i]).width) + 48),
    ),
  );
  const total = widths.reduce((x, y) => x + y);
  if (total > 3840) throw Error("表格太宽，请减少列数或缩短单元格文字。");
  canvas.width = total;
  canvas.height = rows.length * 64;
  ctx.font = font;
  ctx.textBaseline = "middle";
  rows.forEach((row, i) => {
    let x = 0;
    row.forEach((cell, j) => {
      const y = i * 64;
      ctx.fillStyle = i === 0 ? "#23477a" : i % 2 ? "#ffffff" : "#f2f6fc";
      ctx.fillRect(x, y, widths[j], 64);
      ctx.strokeStyle = "#cbd8e9";
      ctx.strokeRect(x, y, widths[j], 64);
      ctx.fillStyle = i ? "#142951" : "white";
      ctx.fillText(cell, x + 24, y + 32);
      x += widths[j];
    });
  });
  return canvas;
}

export function TablePicture({ m, change }: Props) {
  const { toast } = useApp();
  const [source, set] = useState(""),
    [busy, lock] = useState(false),
    [picture, show] = useState<{ blob: Blob; url: string }>();
  async function preview() {
    lock(true);
    try {
      const canvas = drawGrid(source);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve),
      );
      if (!blob) throw Error("无法生成图片");
      show({ blob, url: canvas.toDataURL() });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      lock(false);
    }
  }
  function attach(blob: Blob) {
    if (
      m.files.reduce((sum: number, f: FileRef) => sum + f.size, blob.size) >
      25 * 1024 ** 2
    )
      return toast("附件合计超过 25MB");
    let name = "表格.png",
      i = 1;
    while (m.files.some((f: FileRef) => f.name === name))
      name = "表格-" + ++i + ".png";
    const pending = new File([blob], name, { type: "image/png" });
    change({
      files: [...m.files, { hash: "", name, size: blob.size, pending }],
    });
    set("");
    show(undefined);
    toast("表格已添加到附件");
  }
  return (
    <details className="kit">
      <summary>表格转图片</summary>
      <fieldset className="stack" disabled={busy}>
        <small>
          从电子表格复制单元格粘贴到下方，列间用制表符分隔。首行为表头，最多 40
          行、8 列。
        </small>
        <textarea
          aria-label="粘贴表格"
          rows={3}
          value={source}
          onChange={(e) => {
            set(e.target.value);
            show(undefined);
          }}
        />
        {picture ? (
          <>
            <div style={{ maxHeight: 300, overflow: "auto" }}>
              <img
                style={{ display: "block", maxWidth: "100%" }}
                src={picture.url}
                alt="表格图片预览"
              />
            </div>
            <button className="btn" onClick={() => attach(picture.blob)}>
              添加 PNG 附件
            </button>
          </>
        ) : (
          <button className="blue" disabled={!source.trim()} onClick={preview}>
            预览表格图片
          </button>
        )}
      </fieldset>
    </details>
  );
}
