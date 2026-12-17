import { useState } from "react";
import { useApp } from "./ui";
import { api, Item, localDrafts, download } from "./data";

async function packageDrafts(list: Item[]) {
  const rows = [];
  for (const d of list) {
    const files = [];
    for (const f of d.files || []) {
      const { pending, ...meta } = f;
      if (pending instanceof Blob) {
        meta.localData = await new Promise((ok, fail) => {
          const reader = new FileReader();
          reader.onload = () => ok(reader.result);
          reader.onerror = () => fail(reader.error);
          reader.readAsDataURL(pending);
        });
      }
      files.push(meta);
    }
    rows.push({ ...d, files });
  }
  await download(
    new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
    "本机草稿与待复核.json",
  );
}

export function DisableMailbox({ a }: { a: Item }) {
  const { online, run, open, queue } = useApp();
  const [plan, show] = useState<any>(),
    [local, set] = useState<Item[]>([]),
    [busy, lock] = useState(false),
    [drop, change] = useState<string[]>([]);
  async function preview() {
    lock(true);
    show(undefined);
    change([]);
    await run(async () => {
      const [current, items] = await Promise.all([
        api("/accounts/" + a.id + "/impact"),
        localDrafts(),
      ]);
      set(items.filter((x) => x.account === a.id));
      show(current);
    });
    lock(false);
  }
  async function disable() {
    if (
      !confirm(
        "停用 " +
          a.address +
          " 并撤销 " +
          plan.holds +
          " 项待发送？" +
          (drop.length ? "勾选的资料会移除，无法撤销。" : "专属规则会停用。") +
          "原信和草稿保留。",
      )
    )
      return;
    lock(true);
    const ok = await run(
      () =>
        api("/accounts/" + a.id + "/manage", {
          action: "disable",
          rev: a.rev,
          version: plan.version,
          discard: drop,
        }),
      "已停用邮箱",
    );
    lock(false);
    if (!ok) show(undefined);
  }
  return (
    <fieldset className="stack" disabled={busy || !online}>
      <button className="danger" onClick={preview}>
        {plan ? "重新核对停用范围" : "停用邮箱"}
      </button>
      {plan && (
        <div className="kit stack">
          <b>停用前核对 · {a.address}</b>
          <small>
            保留 {plan.mail} 封历史邮件、{plan.notes} 条私人备注、{plan.draft}{" "}
            份 NAS 草稿。停用后关闭原信文件和 {plan.files}{" "}
            处附件的在线下载，已固定副本仍留在本机。
          </small>
          <small>
            移除邮箱连接凭据与模型授权，撤销 {plan.holds}{" "}
            项待发送。服务商原信不变。
          </small>
          <b>本机草稿及待复核 · {local.length} 份</b>
          {local.length > 0 && (
            <>
              <small>包含尚未上传的附件内容，NAS 附件只保留引用。</small>
              <button
                className="blue"
                onClick={() => run(() => packageDrafts(local))}
              >
                导出本机草稿
              </button>
            </>
          )}
          {!!queue.length && (
            <button className="blue" onClick={() => open("sync")}>
              本机共 {queue.length} 项未同步 · 查看或导出
            </button>
          )}
          {Object.entries({
            profile: "联系人档案",
            recipientGroup: "收件人群组",
            rule: "邮箱专属规则",
          }).map(([k, label]) => (
            <label key={k} className="row">
              <input
                type="checkbox"
                disabled={!plan[k]}
                checked={drop.includes(k)}
                onChange={(e) =>
                  change(
                    e.target.checked
                      ? [...drop, k]
                      : drop.filter((x) => x !== k),
                  )
                }
              />
              同时移除{label}（{plan[k]} 条）
            </label>
          ))}
          {plan.blocked > 0 ? (
            <button className="blue" onClick={() => open("out")}>
              有 {plan.blocked} 项发送中或结果待核对，前往发件箱
            </button>
          ) : (
            <button className="btn danger" onClick={disable}>
              确认停用
            </button>
          )}
          <button onClick={() => show(undefined)}>取消</button>
        </div>
      )}
    </fieldset>
  );
}
