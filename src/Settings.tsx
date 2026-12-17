import { services } from "./providers";
import { Bot } from "lucide-react";
import { IncomingSettings, clearNotices } from "./NoticeLink";
import { WebPush, unsubscribe } from "./WebPush";
import { CacheSettings } from "./CacheSettings";
import { Lab } from "./Lab";
import { Resources } from "./Resources";
import { OnDevice } from "./OnDevice";
import { EdgeModel } from "./EdgeModel";
import { standalone, product } from "./platform";
import { Connect, Migration } from "./Connections";
import { Personal, Devices, Rules } from "./Control";
import { AccountStatus } from "./AccountStatus";
import { useState } from "react";
import { useApp } from "./ui";
import {
  actions,
  modelLabel,
  api,
  native,
  base,
  prefix,
  reminders,
  active,
  Item,
} from "./data";
import { DeviceLock } from "./DeviceLock";
import { clear, storeToken, protection } from "./localStore";
async function wipe() {
  await unsubscribe().catch(() => {});
  await clearNotices().catch(() => {});
  if (native) {
    await reminders([]).catch(() => {});
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const dirs = await Filesystem.readdir({
      directory: Directory.Cache,
      path: "",
    });
    if (dirs.files.some((f) => f.name === "exports"))
      await Filesystem.rmdir({
        directory: Directory.Cache,
        path: "exports",
        recursive: true,
      });
  }
  await clear();
  location.reload();
}
export function Login() {
  const [url, set] = useState(base),
    [token, key] = useState(""),
    [error, fail] = useState("");
  return (
    <form
      className="card login stack"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const server = url.trim().replace(/\/+$/, "");
          if (native && !/^https:\/\/[^/]+$/i.test(server))
            throw Error("请输入 HTTPS 域名");
          const r = await fetch(server + "/api/v1/devices/pair", {
            method: "POST",
            body: JSON.stringify({
              name: native ? "移动客户端" : "桌面浏览器",
            }),
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + token.trim(),
            },
          });
          if (!r.ok) throw Error("配对失败，请检查配对码和地址");
          await storeToken((await r.json()).token);
          localStorage.removeItem("revoked");
          localStorage.setItem("nas", server);
          location.reload();
        } catch (e) {
          fail(String(e));
        }
      }}
    >
      <img width={72} src="/orb.webp" />
      <h2>连接 {product}</h2>
      {native && (
        <input
          type="url"
          required
          placeholder="https://mail.example.com"
          value={url}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <input
        type="password"
        autoComplete="current-password"
        placeholder="NAS 配对码"
        required
        value={token}
        onChange={(e) => key(e.target.value)}
      />
      {error && <p>{error}</p>}
      <button className="primary">连接</button>
      {localStorage.getItem("revoked") && (
        <>
          <small>
            设备尚未授权或配对已失效。重新配对后可继续使用本机草稿。
          </small>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (confirm("清除所有本机草稿、未同步修改和离线资料并重新连接？"))
                wipe().catch(() => fail("清理失败，请检查存储权限"));
            }}
          >
            清理本机并重新连接
          </button>
          {!native && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  const response = await fetch("/api/v1/devices");
                  if (!response.ok) throw Error();
                  localStorage.removeItem("revoked");
                  await storeToken("");
                  location.reload();
                } catch {
                  fail("当前服务需要配对，请输入配对码");
                }
              }}
            >
              重试本机免配对连接
            </button>
          )}
        </>
      )}
    </form>
  );
}
function Account() {
  const { d, run } = useApp();
  const [editing, edit] = useState<Item>();
  return (
    <div className="stack">
      <Connect
        key={editing?.id || "new"}
        editing={editing}
        done={() => edit(undefined)}
      />
      {standalone && (
        <small>
          本机独立运行。邮件、日程和附件保存在这台设备上，添加邮箱后直接与邮箱服务商同步。
        </small>
      )}
      {d.account.some((x) => x.id !== "local") && <b>我的邮箱</b>}
      {d.account.map((x) => (
        <AccountStatus a={x} key={x.id} edit={() => edit(x)} />
      ))}
      <Resources />
      <Migration />
      {!d.account.some((a) => a.demoSteps) && d.mail.some((x) => x.sample) && (
        <button
          className="btn"
          onClick={() => {
            if (confirm("移除示例日程和示例跟进，将示例邮件移至垃圾箱？"))
              run(() => api("/samples/clear", {}), "示例内容已移除");
          }}
        >
          移除示例内容
        </button>
      )}
      <small>
        默认只同步收件箱。展开账号可选择其他目录，移动和已读操作只修改 NAS
        副本。
      </small>
    </div>
  );
}

function Model({
  slot,
  preset,
  lock,
  onSaved,
}: {
  slot: string;
  preset: (typeof services)[number];
  lock: (busy: boolean) => void;
  onSaved: (m?: Item) => void;
}) {
  const { d, run } = useApp();
  const prev = d.model.find((x) => x.id === slot);
  const empty = {
    url: "",
    limit: 50,
    model: "",
    rev: d.modelVersions?.[slot] || 0,
  };
  const customized = prev && !services.some((s) => s.url === prev.url);
  const initial =
    prev && (prev.url === preset.url || (!preset.url && customized))
      ? prev
      : { ...(prev || empty), model: preset.model, url: preset.url };
  const [m, set] = useState<any>(initial),
    [busy, working] = useState(false),
    [message, show] = useState("");
  const [available, list] = useState<string[]>([]),
    [problem, fail] = useState("");
  function progress(value: boolean) {
    lock(value);
    working(value);
  }
  const update = (patch: Record<string, any>) => {
    if ("url" in patch || "key" in patch || "forget" in patch) list([]);
    set((previous: Item) => ({
      ...previous,
      ...("url" in patch ? { key: "" } : {}),
      ...patch,
    }));
    show("");
    fail("");
  };
  async function discover() {
    progress(true);
    fail("");
    show("");
    list([]);
    try {
      const result = await api("/models/" + slot + "/catalog", {
        url: m.url,
        key: m.key,
        forget: m.forget,
        rev: m.rev,
      });
      list(result.models);
      if (result.models.length === 1) update({ model: result.models[0] });
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      progress(false);
    }
  }
  const field = (k: string, s: string, type = "text") => (
    <label>
      {s}
      <input
        value={m[k] ?? ""}
        type={type}
        onChange={(e) => update({ [k]: e.target.value })}
      />
    </label>
  );
  const keyField = field(
    "key",
    prev?.hasKey && prev.url === m.url && !m.forget
      ? "API Key（留空沿用）"
      : "API Key（按需填写）",
    "password",
  );
  async function submit(action: string) {
    if (
      action === "remove" &&
      !confirm("删除此连接及保存的密钥，并关闭所有引用它的任务授权？")
    )
      return;
    progress(true);
    fail("");
    show("");
    let saved: Item | undefined;
    const ok = await run(async () => {
      const result = await api("/models/" + slot, {
        ...m,
        test: action === "test",
        remove: action === "remove",
      });
      if (action === "test") show("连接与结构化提取测试通过，未修改配置。");
      else if (action === "remove") {
        set({ ...empty, rev: result.rev });
        show("连接已移除");
      } else {
        saved = result;
        set(result);
        show("已保存连接");
      }
    });
    progress(false);
    if (ok && action !== "test") onSaved(saved);
  }
  return (
    <fieldset className="stack" disabled={busy}>
      {prev && (
        <details className="serverFields">
          <summary>用量与连接状态</summary>
          <section className="pack stack">
            <div className="row">
              <b>今日模型调用</b>
              <span className="end">
                {prev.used} / {prev.limit || "已暂停"}
              </span>
            </div>
            <progress
              value={prev.used}
              max={Math.max(1, prev.limit, prev.used)}
              style={{ width: "100%" }}
            />
            <small>
              按 NAS 本地日期计数，已发送的失败请求也计入。连接测试不计入。
            </small>

            <small>
              今日估算 ¥
              {(prev.meter || [])
                .reduce((n: number, r: Item) => n + r.price, 0)
                .toFixed(4)}{" "}
              · 根据各次请求当时的字符单价估算，不代表服务商账单。
            </small>
            {prev.health?.issue && (
              <div className="notice">
                {prev.health.detail} · 请复测后再使用
              </div>
            )}
            {prev.meter?.map((row: any) => (
              <div key={row.account + row.action}>
                <b>
                  {d.account.find((x) => x.id === row.account)?.address} ·{" "}
                  {actions[row.action]}
                </b>
                <small>
                  {row.requests} 次 · 失败 {row.failed} 次 · 附件{" "}
                  {row.attachments} 个
                </small>
                <small>
                  输入 {row.input_chars} 字符 / 输出 {row.output_chars} 字符 ·
                  复用 {row.hits || 0} 次 · 约 ¥{(row.price || 0).toFixed(4)}
                </small>
              </div>
            ))}
          </section>
        </details>
      )}
      {!preset.url || preset.local ? (
        field("url", "服务地址", "url")
      ) : (
        <small className="endpoint">{m.url}</small>
      )}
      {preset.local && (
        <small>
          默认地址指向运行邮件引擎的设备。使用其他设备的模型服务时，请改为对应地址。
        </small>
      )}
      {(!preset.local || prev?.hasKey) && keyField}
      <div className="modelChoice">
        <label>
          模型 ID
          <input
            placeholder="读取列表或手动输入"
            value={m.model}
            onChange={(e) => update({ model: e.target.value })}
          />
        </label>
        <button className="btn" disabled={!m.url.trim()} onClick={discover}>
          {busy ? "处理中…" : "读取模型列表"}
        </button>
      </div>
      {available.length > 0 && (
        <label>
          可用模型
          <select
            aria-label="可用模型"
            value={available.includes(m.model) ? m.model : ""}
            onChange={(e) => update({ model: e.target.value })}
          >
            <option disabled value="">
              选择模型（{available.length}）
            </option>
            {available.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {problem && (
        <div className="warn" role="alert">
          {problem}
        </div>
      )}
      <details className="serverFields">
        <summary>高级设置 · 每日上限 {m.limit || 0} 次</summary>
        <div className="stack">
          {preset.local && !prev?.hasKey && keyField}
          {prev?.hasKey && (
            <label className="row">
              <input
                type="checkbox"
                checked={!!m.forget}
                onChange={(e) => update({ forget: e.target.checked })}
              />
              不沿用旧密钥
            </label>
          )}
          <label className="row">
            <input
              type="checkbox"
              checked={!!m.autoProbe}
              onChange={(e) => update({ autoProbe: e.target.checked })}
            />
            网络或服务异常后自动复测
          </label>
          <small>
            每 5
            分钟使用合成文字检查连接，恢复即停止。服务商可能计费，不重试原邮件请求。
          </small>
          <details className="kit">
            <summary>可用于哪些任务</summary>
            <small>更改任务范围会清除相关邮箱授权，需要重新分配。</small>
            {Object.entries(actions).map(([k, label]) => {
              const values: string[] = m.capabilities || Object.keys(actions);
              return (
                <label key={k} className="row">
                  <input
                    type="checkbox"
                    checked={values.includes(k)}
                    onChange={(e) =>
                      update({
                        capabilities: e.target.checked
                          ? [...values, k]
                          : values.filter((v) => v !== k),
                      })
                    }
                  />
                  {label}
                </label>
              );
            })}
          </details>
          {field("inputRate", "每万输入字符估价（元）", "number")}
          {field("outputRate", "每万输出字符估价（元）", "number")}
          {field("limit", "每日调用上限 · 0 暂停，最高 10000", "number")}
          <small>
            单价留空按 0
            估算。当天同版本的单封摘要、翻译可复用，不含附件。变更地址、密钥或模型时，会用合成文本测试后再保存，并重置关联授权。只改上限保留授权。
          </small>
        </div>
      </details>
      {message && <div className="good">{message}</div>}
      <div className="row wrap">
        <button
          className="btn"
          disabled={!m.url.trim() || !m.model.trim()}
          onClick={() => submit("test")}
        >
          测试连接
        </button>
        <button
          className="primary"
          disabled={!m.url.trim() || !m.model.trim()}
          onClick={() => submit("save")}
        >
          {busy ? "正在处理…" : "验证并保存"}
        </button>
        {prev && (
          <button className="end danger" onClick={() => submit("remove")}>
            删除连接
          </button>
        )}
      </div>
    </fieldset>
  );
}
function Policy({ a }: { a: Item }) {
  const { d, save } = useApp();
  return (
    <div className="stack">
      <b>{a.address}</b>
      <label className="row">
        <input
          type="checkbox"
          checked={!!a.allowText}
          onChange={(e) =>
            save({ ...a, allowText: e.target.checked }, "附件授权已更新")
          }
        />
        允许逐次选择文本附件
      </label>
      <small>
        仅限 UTF-8 的 TXT、CSV、MD，每份 ≤ 64 KB；最多 4 份，每份提取前 2000
        字符。
      </small>
      <small>
        备选仅用于手动请求。成本优先按各一万输入、输出字符的单价之和比较，未填按
        0。更换主连接会清除该任务的备选。
      </small>
      {Object.entries(actions).map(([k, v]) => {
        const pool = d.model.filter(
          (x) => !x.capabilities || x.capabilities.includes(k),
        );
        const primary = a.routes?.[k] || "off",
          backup = a.backups?.[k];
        const backups = { ...a.backups };
        delete backups[k];
        function authorize(slot: string, mode: string) {
          const m = pool.find((x) => x.id === slot);
          if (
            m &&
            !confirm(
              "允许 " +
                a.address +
                " 的" +
                v +
                " 使用备选 " +
                modelLabel(m) +
                "（" +
                m.url +
                "）？每次使用前仍会确认。",
            )
          )
            return;
          if (m) backups[k] = { slot, mode };
          void save({ ...a, backups }, "备选授权已更新");
        }
        return (
          <section className="kit stack" key={k}>
            <label>
              {v}
              <select
                aria-label={v}
                value={primary}
                onChange={(e) =>
                  save(
                    {
                      ...a,
                      backups,
                      routes: { ...a.routes, [k]: e.target.value },
                    },
                    "已更新授权",
                  )
                }
              >
                <option value="off">关闭</option>
                {pool.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelLabel(m)}
                  </option>
                ))}
              </select>
            </label>
            {primary !== "off" && pool.length > 1 && (
              <label>
                备选连接
                <select
                  aria-label={v + "备选连接"}
                  value={backup?.slot || ""}
                  onChange={(e) => authorize(e.target.value, "limited")}
                >
                  <option value="">不使用备选</option>
                  {pool
                    .filter((m) => m.id !== primary)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {modelLabel(m)}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {backup && (
              <>
                <label>
                  选择策略
                  <select
                    aria-label={v + "选择策略"}
                    value={backup.mode}
                    onChange={(e) => authorize(backup.slot, e.target.value)}
                  >
                    <option value="limited">仅主连接不可用时建议</option>
                    <option value="cost">优先参考成本较低的连接</option>
                  </select>
                </label>
                {a.suggestions?.[k] && (
                  <small>建议使用备选：{a.suggestions[k].reason}</small>
                )}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Pool({ authorize }: { authorize: () => void }) {
  const { d } = useApp();
  const [selected, select] = useState(""),
    [service, pick] = useState(""),
    [busy, lock] = useState(false);
  const existing = d.model.find((x) => x.id === selected);
  const preset = services.find((x) => x.name === service);
  function free(local: boolean) {
    return ["", "2", "3"]
      .map((s) => (local ? "localModel" : "cloudModel") + s)
      .find((id) => !d.model.some((m) => m.id === id));
  }
  const slot = existing?.id || (preset && free(preset.local));
  function edit(m?: Item) {
    select(m?.id || "");
    if (!m) {
      pick("");
      return;
    }
    const group = services.filter(
      (s) => s.local === m.id.startsWith("localModel"),
    );
    pick(
      (group.find((s) => s.url === m.url) || group.find((s) => !s.url))!.name,
    );
  }
  return (
    <div className="stack">
      {d.model.length > 0 && (
        <fieldset className="stack savedModels" disabled={busy}>
          <div className="row">
            <b>已连接的模型</b>
            <button className="btn end" onClick={authorize}>
              分配任务授权
            </button>
          </div>
          {d.model.map((m) => (
            <button
              key={m.id}
              className="modelItem"
              aria-pressed={selected === m.id}
              onClick={() => edit(m)}
            >
              <span>
                {modelLabel(m)}
                <small>{m.url}</small>
              </span>
              <small>
                {m.health?.issue
                  ? "连接异常"
                  : !m.limit
                    ? "已暂停"
                    : "今日 " + m.used + " / " + m.limit}
              </small>
            </button>
          ))}
        </fieldset>
      )}
      <div className="kit stack setup">
        <div className="row">
          <Bot size={19} />
          <b>{existing ? "编辑模型" : "添加模型"}</b>
          {existing && (
            <button className="end btn" disabled={busy} onClick={() => edit()}>
              ＋ 新增连接
            </button>
          )}
        </div>
        {!existing && !free(true) && !free(false) ? (
          <small>本地和云端各可保存 3 个连接。请选择上方的模型进行编辑。</small>
        ) : (
          <>
            <label>
              模型服务
              <select
                aria-label="模型服务"
                disabled={busy}
                value={service}
                onChange={(e) => pick(e.target.value)}
              >
                <option value="" disabled>
                  选择本地或云端服务
                </option>
                {[true, false]
                  .filter(
                    (local) =>
                      !existing ||
                      existing.id.startsWith("localModel") === local,
                  )
                  .map((local) => (
                    <optgroup
                      key={String(local)}
                      label={local ? "本地服务" : "云端服务"}
                      disabled={!existing && !free(local)}
                    >
                      {services
                        .filter((s) => s.local === local)
                        .map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
              </select>
            </label>
            {!preset && (
              <small>
                本地可用 Ollama、LM Studio；云端可用
                DeepSeek、通义千问等。支持兼容 OpenAI 的 Chat Completions 接口。
              </small>
            )}
            {preset && slot && (
              <Model
                key={slot + ":" + preset.name}
                {...{ slot, preset, lock }}
                onSaved={edit}
              />
            )}
          </>
        )}
      </div>
      <small>
        保存连接后，在「任务授权」中为每个邮箱选择模型。未授权时仍可使用普通邮箱功能。
      </small>
    </div>
  );
}
export function Settings() {
  const { d, run, toast, queue, open } = useApp();
  const [tab, set] = useState(0);
  const [showDetails, reveal] = useState(
    localStorage.getItem(prefix + "showMeeting") === "yes",
  );
  return (
    <>
      <div className="tabs modelTabs">
        {["邮箱", "大模型", "任务授权", "设备", "偏好", "规则", "研究演练"].map(
          (s, i) => (
            <button
              key={i}
              className={tab === i ? "on" : ""}
              onClick={() => set(i)}
            >
              {s}
            </button>
          ),
        )}
      </div>
      {tab === 6 ? (
        <Lab />
      ) : tab === 4 ? (
        <Personal />
      ) : tab === 5 ? (
        <Rules />
      ) : tab === 0 ? (
        <Account />
      ) : tab === 1 ? (
        <Pool authorize={() => set(2)} />
      ) : tab === 2 ? (
        <div className="stack">
          <p>
            按邮箱授权。手动分析逐次确认；本地自动翻译需在规则中另行授权。默认只发送标题和正文，不发送私人备注、密送字段或附件原件。
          </p>
          {d.account
            .filter((a) => !a.disabled)
            .map((a) => (
              <Policy key={a.id} a={a} />
            ))}
        </div>
      ) : (
        <div className="stack">
          <p>
            {native ? "移动端本地日程提醒" : "网页打开时可接收提醒"} ·
            {standalone
              ? "本机邮箱保存已同步的邮件，工作台显示最近 500 封。更早的邮件可在邮件页搜索。"
              : "本机保存最近 500 封邮件和固定附件。"}
          </p>
          <button
            className="btn"
            onClick={() =>
              run(async () => {
                if (native) await reminders(active(d), true);
                else if (
                  !("Notification" in window) ||
                  (await Notification.requestPermission()) !== "granted"
                )
                  throw Error("浏览器未授权通知");
              }, "通知权限已开启")
            }
          >
            开启日程提醒
          </button>
          <label className="row">
            <input
              type="checkbox"
              checked={!protection() && showDetails}
              disabled={!!protection()}
              onChange={(ev) => {
                const show = ev.target.checked;
                localStorage.setItem(
                  prefix + "showMeeting",
                  show ? "yes" : "no",
                );
                reveal(show);
                if (native)
                  reminders(active(d)).catch(() =>
                    toast("未更新提醒，请检查系统通知权限"),
                  );
              }}
            />
            系统通知显示日程标题、时间和地点
          </label>
          <small>默认隐藏详情，包括锁屏通知。提醒中心仍可查看完整安排。</small>
          <IncomingSettings />
          {!standalone && <WebPush />}
          <DeviceLock />
          <CacheSettings />
          {queue.length > 0 && (
            <button className="notice" onClick={() => open("sync")}>
              尚有 {queue.length} 项未同步 · 核对或导出
            </button>
          )}
          <button
            className="btn"
            onClick={async () => {
              if (
                confirm(
                  standalone
                    ? "清除界面缓存和未同步的修改？已保存的邮箱和日程保留。"
                    : "退出并清除本机数据？未同步的操作、备注、会议纪要及本机草稿都会被清除。",
                )
              ) {
                await wipe().catch(() => toast("清理失败，请检查存储权限"));
              }
            }}
          >
            {standalone ? "清理界面缓存并重新载入" : "退出并清理本机"}
          </button>
          <EdgeModel />
          <OnDevice />
          {!standalone && <Devices />}
        </div>
      )}
    </>
  );
}
