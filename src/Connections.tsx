import { product, standalone } from "./platform";
import { useEffect, useRef, useState } from "react";
import { api, Item, stamp } from "./data";
import { useApp } from "./ui";

import { identify, mailboxes } from "./providers";
import { MailPlus, ShieldCheck } from "lucide-react";

export function Connect({
  editing,
  done,
}: {
  editing?: Item;
  done: () => void;
}) {
  const { online, toast, refresh } = useApp();
  const ref = useRef<HTMLFieldSetElement>(null);
  const [address, type] = useState<string>(editing?.address || "");
  const [choice, choose] = useState<string>(
    editing?.oauth === "google"
      ? "gmail"
      : editing?.oauth || (editing ? "custom" : ""),
  );
  const [options, set] = useState<Item[]>([]),
    [loading, load] = useState(true),
    [error, fail] = useState("");
  const [busy, lock] = useState(false),
    [inFlow, freeze] = useState(false);
  const [google, authorize] = useState(true);
  const auto = identify(address),
    valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.trim());
  const enterprise = valid && !choice && !auto;
  const selected =
    choice ||
    auto ||
    (enterprise && options.some((item) => item.id === "microsoft" && item.ready)
      ? "microsoft"
      : valid
        ? "custom"
        : "");
  const preset = mailboxes[selected];
  const googleReady = options.some((x) => x.id === "google" && x.ready);
  const provider =
    selected === "gmail" && googleReady && google ? "google" : selected;
  const oauth = ["outlook", "microsoft", "google"].includes(provider);
  async function reload() {
    fail("");
    try {
      set(await api("/oauth"));
    } catch (e) {
      fail(String(e));
    } finally {
      load(false);
    }
  }
  useEffect(() => {
    if (online) void reload();
  }, [online]);
  useEffect(() => {
    if (editing) ref.current?.scrollIntoView({ block: "center" });
  }, []);
  function reset() {
    type("");
    choose("");
    authorize(true);
    freeze(false);
    done();
  }
  async function saved(result: Item) {
    reset();
    await refresh();
    toast(
      result.canSend
        ? "已连接，正在同步收件箱"
        : "已连接收件箱，发件权限未通过，请检查 SMTP 设置",
    );
  }
  return (
    <fieldset ref={ref} className="kit stack setup" disabled={!online || busy}>
      <div className="row">
        <MailPlus size={19} />
        <b>{editing ? "修改邮箱连接" : "添加邮箱"}</b>
        {editing && (
          <button className="end" onClick={reset}>
            取消修改
          </button>
        )}
      </div>
      <label>
        邮箱地址
        <input
          type="email"
          autoComplete="email"
          spellCheck={false}
          readOnly={!!editing || inFlow}
          placeholder="name@example.com"
          value={address}
          onChange={(e) => type(e.target.value)}
        />
      </label>
      <label>
        邮箱服务
        <select
          aria-label="邮箱服务"
          value={choice}
          disabled={inFlow}
          onChange={(e) => {
            choose(e.target.value);
            authorize(true);
          }}
        >
          <option value="">
            {auto ? "自动识别 · " + mailboxes[auto].label : "自动识别"}
          </option>
          {Object.entries(mailboxes).map(([id, p]) => (
            <option key={id} value={id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      {!selected && (
        <small>输入邮箱地址即可匹配常用服务。企业邮箱可直接选择服务商。</small>
      )}
      {enterprise && !inFlow && (
        <div className="row wrap">
          {selected === "custom" ? (
            <button className="btn" onClick={() => choose("microsoft")}>
              企业邮箱 · Microsoft 365
            </button>
          ) : (
            <button className="btn" onClick={() => choose("custom")}>
              手动设置 IMAP / SMTP
            </button>
          )}
          <small>其他企业邮箱请在上方选择服务商。</small>
        </div>
      )}
      {selected === "gmail" && googleReady && (
        <label>
          登录方式
          <select
            disabled={inFlow}
            value={google ? "oauth" : "code"}
            onChange={(e) => authorize(e.target.value === "oauth")}
          >
            <option value="oauth">Google 授权</option>
            <option value="code">应用专用密码</option>
          </select>
        </label>
      )}
      {oauth ? (
        error ? (
          <div className="warn">
            {error} <button onClick={reload}>重试</button>
          </div>
        ) : loading ? (
          <small>正在读取授权设置…</small>
        ) : (
          <Authorize
            key={provider}
            {...{
              address: address.trim(),
              provider,
              cfg: options.find((x) => x.id === provider),
              reload,
              saved,
              lock,
              freeze,
              valid,
            }}
          />
        )
      ) : (
        preset && (
          <PasswordAccount
            key={selected}
            {...{
              address: address.trim(),
              selected,
              editing: choice === "custom" ? editing : undefined,
              saved,
              lock,
              valid,
            }}
          />
        )
      )}
    </fieldset>
  );
}

type FormProps = {
  address: string;
  valid: boolean;
  saved: (a: Item) => Promise<void>;
  lock: (b: boolean) => void;
};
function PasswordAccount({
  address,
  selected,
  editing,
  saved,
  lock,
  valid,
}: FormProps & { selected: string; editing?: Item }) {
  const p = mailboxes[selected];
  const [config, set] = useState<Record<string, any>>({
    imap: editing?.imap ?? p.imap,
    smtp: editing?.smtp ?? p.smtp,
    imapPort: editing?.imapPort ?? p.imapPort,
    smtpPort: editing?.smtpPort ?? p.smtpPort,
    imapSecurity: editing?.imapSecurity || p.imapSecurity,
    smtpSecurity:
      editing?.smtpSecurity ||
      (editing
        ? editing.smtpPort === 465
          ? "tls"
          : "starttls"
        : p.smtpSecurity),
    username: editing?.username || "",
    password: "",
  });
  const [message, show] = useState(""),
    [working, mark] = useState(false);
  function change(patch: Record<string, any>) {
    set((previous) => ({ ...previous, ...patch }));
    show("");
  }
  const ready =
    valid && config.imap.trim() && config.smtp.trim() && config.password;
  async function submit(test: boolean) {
    lock(true);
    mark(true);
    show("");
    try {
      const result = await api(test ? "/accounts/test" : "/accounts", {
        ...config,
        address,
        username: config.username.trim(),
      });
      if (test)
        show(
          "收件：" +
            (result.imap ? "正常" : "失败") +
            " · 发件：" +
            (result.smtp ? "正常" : "失败") +
            (result.imap && result.smtp ? "" : "。请核对授权码、协议和端口。"),
        );
      else {
        change({ password: "" });
        await saved(result);
      }
    } catch (e) {
      show(String(e));
    } finally {
      lock(false);
      mark(false);
    }
  }
  return (
    <>
      <small>{p.hint}</small>
      <details
        open={selected === "custom" || undefined}
        className="serverFields"
      >
        <summary>服务器设置{config.imap && " · " + config.imap}</summary>
        <div className="stack">
          {["imap", "smtp"].map((k) => {
            const title = k === "imap" ? "收件" : "发件";
            return (
              <div key={k} className="serverGroup">
                <label>
                  {title}服务器 · {k.toUpperCase()}
                  <input
                    spellCheck={false}
                    value={config[k]}
                    onChange={(e) =>
                      change({ [k]: e.target.value, password: "" })
                    }
                  />
                </label>
                <label>
                  {title}加密
                  <select
                    value={config[k + "Security"]}
                    onChange={(e) => {
                      const tls = e.target.value === "tls";
                      change({
                        [k + "Security"]: e.target.value,
                        [k + "Port"]:
                          k === "imap" ? (tls ? 993 : 143) : tls ? 465 : 587,
                      });
                    }}
                  >
                    <option value="tls">SSL/TLS</option>
                    <option value="starttls">STARTTLS</option>
                  </select>
                </label>
                <label>
                  {title}端口
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={config[k + "Port"] || ""}
                    onChange={(e) => change({ [k + "Port"]: +e.target.value })}
                  />
                </label>
              </div>
            );
          })}
          <label>
            登录名（可选）
            <input
              value={config.username}
              placeholder="默认使用完整邮箱地址"
              onChange={(e) => change({ username: e.target.value })}
            />
          </label>
        </div>
      </details>
      <label>
        授权码或应用专用密码
        <input
          type="password"
          autoComplete="new-password"
          value={config.password}
          onChange={(e) => change({ password: e.target.value })}
        />
      </label>
      {message && <div role="status">{message}</div>}
      <div className="row wrap">
        <button
          className="primary"
          disabled={!ready}
          onClick={() => submit(false)}
        >
          <ShieldCheck size={16} />
          {working ? "正在连接…" : "验证并连接"}
        </button>
        <button className="btn" disabled={!ready} onClick={() => submit(true)}>
          仅测试
        </button>
      </div>
    </>
  );
}
function Authorize({
  address,
  valid,
  saved,
  lock,
  freeze,
  provider,
  cfg,
  reload,
}: FormProps & {
  freeze: (b: boolean) => void;
  provider: string;
  cfg?: Item;
  reload: () => Promise<void>;
}) {
  const { toast } = useApp();
  type Flow = { state: string; proof: string; url: string };
  const [flow, update] = useState<Flow>(),
    [busy, working] = useState(false),
    [clientId, setClientId] = useState(""),
    [error, fail] = useState("");
  const microsoft = provider !== "google";
  const label = microsoft
    ? provider === "microsoft"
      ? "Microsoft 365"
      : "Microsoft"
    : "Google";
  const current = useRef<Flow | undefined>(undefined);
  const finishRef = useRef(saved);
  useEffect(() => {
    finishRef.current = saved;
  }, [saved]);
  function progress(value: boolean) {
    lock(value);
    working(value);
  }
  function reset() {
    current.current = undefined;
    update(undefined);
    freeze(false);
  }
  useEffect(() => {
    if (!flow) return;
    const { state, proof } = flow;
    let closed = false,
      timer: number,
      checking = false;
    async function poll() {
      if (closed || checking || current.current !== flow || document.hidden)
        return;
      checking = true;
      window.clearTimeout(timer);
      try {
        const status = await api("/oauth/status", { state, proof });
        if (closed || current.current !== flow) return;
        if (!status.ready) {
          timer = window.setTimeout(poll, 1800);
          return;
        }
        progress(true);
        document.removeEventListener("visibilitychange", poll);
        const result = await api("/oauth/finish", { state, proof });
        if (!closed) {
          progress(false);
          reset();
          await finishRef.current(result);
        }
      } catch (e) {
        if (!closed && current.current === flow) {
          reset();
          fail(e instanceof Error ? e.message : String(e));
        }
      } finally {
        checking = false;
        if (!closed || !current.current) progress(false);
      }
    }
    timer = window.setTimeout(poll, 1200);
    document.addEventListener("visibilitychange", poll);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [flow]);
  async function perform(
    action: "configure" | "discover" | "start" | "cancel",
  ) {
    progress(true);
    fail("");
    let tab: Window | null = null;
    try {
      if (action === "configure" || action === "discover") {
        if (action === "configure")
          await api(
            "/oauth/microsoft/app",
            { clientId: clientId.trim() },
            "PUT",
          );
        else await api("/oauth/microsoft/discover", { provider });
        await reload();
        setClientId("");
        toast(
          action === "configure"
            ? "已保存本机 Microsoft 应用 ID"
            : "已自动匹配 Morr Mail 应用 ID",
        );
      } else if (action === "start") {
        if (!standalone) {
          tab = window.open("about:blank", "_blank");
          if (tab) tab.opener = null;
        }
        const next: Flow = await api("/oauth/start", { provider, address });
        current.current = next;
        update(next);
        freeze(true);
        if (standalone) window.location.assign(next.url);
        else if (tab) tab.location.replace(next.url);
      } else if (flow) {
        reset();
        await api("/oauth/status", {
          state: flow.state,
          proof: flow.proof,
          cancel: true,
        });
      }
    } catch (e) {
      tab?.close();
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      progress(false);
    }
  }
  return (
    <>
      {!cfg && <small>当前服务暂未提供此授权方式，请检查服务版本。</small>}
      {cfg?.error && <p className="warn">{cfg.error}</p>}
      {cfg?.ready && !flow && (
        <>
          <button
            className="primary"
            disabled={!valid}
            onClick={() => perform("start")}
          >
            使用 {label} 登录
          </button>
          <small>
            在{microsoft ? " Microsoft 或公司" : " Google "}
            登录页完成验证，返回后自动连接邮箱。请使用上方邮箱对应的账号。
          </small>
        </>
      )}
      {flow && (
        <>
          <div role="status">
            等待 {label} 授权，完成后请返回 {product}。本次登录 10 分钟内有效。
          </div>
          <div className="row wrap">
            <a className="btn" href={flow.url} target="_blank" rel="noreferrer">
              重新打开登录页
            </a>
            <button onClick={() => perform("cancel")}>取消登录</button>
          </div>
        </>
      )}
      {cfg?.desktopApp && !flow && (
        <>
          {!cfg.ready && (
            <>
              <small>
                本机尚未配置 Morr Mail 的 Microsoft 应用
                ID。它由应用开发者或公司 IT 提供，不能从邮箱地址生成。
              </small>
              {cfg.canDiscover && (
                <>
                  <button
                    className="primary"
                    onClick={() => perform("discover")}
                  >
                    自动查找应用 ID
                  </button>
                  <small>
                    通过本机已登录的 Azure CLI 匹配你拥有的 Morr Mail 注册。
                  </small>
                </>
              )}
            </>
          )}
          <details className="kit" key={cfg.ready ? "ready" : "needed"}>
            <summary>
              {cfg.ready
                ? "高级设置 · Microsoft 应用"
                : "使用公司提供的应用 ID"}
            </summary>
            <p>
              需在 Microsoft Entra 注册“移动和桌面应用程序”，允许 IMAP、SMTP
              委托访问。回调地址：
            </p>
            <code>{cfg.callback}</code>
            <label>
              应用程序（客户端）ID
              <input
                type="text"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </label>
            <button
              className="btn"
              disabled={!clientId.trim()}
              onClick={() => perform("configure")}
            >
              保存应用 ID
            </button>
          </details>
        </>
      )}
      {cfg && !cfg.desktopApp && !cfg.ready && !cfg.error && (
        <p>
          请在 NAS 上配置{microsoft ? " Microsoft " : " Google "}应用 ID
          和密钥。注册 Web 应用时使用回调地址：<code>{cfg.callback}</code>
        </p>
      )}
      {busy && <small>正在处理…</small>}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
const names: Record<string, string> = {
  inbox: "收件箱",
  archive: "归档",
  sent: "已发送",
};
export function Migration() {
  const { d, online, toast, refresh } = useApp();
  const targets = d.account.filter((x) => x.id !== "local" && !x.disabled);
  const [source, from] = useState("local"),
    [target, to] = useState(targets[0]?.id || ""),
    [folder, path] = useState("INBOX"),
    [box, role] = useState("inbox"),
    [q, filter] = useState("");
  const [jobs, load] = useState<Item[]>([]),
    [current, choose] = useState(""),
    [busy, lock] = useState(false);
  const a = targets.find((x) => x.id === target);
  const j = jobs.find((x) => x.id === current);
  const reload = () => api("/copies").then(load);
  useEffect(() => {
    if (online) reload().catch((e) => toast(String(e)));
  }, [online]);

  async function request(action: string) {
    const confirmed = action !== "preview";
    if (
      confirmed &&
      !confirm(
        action === "forget"
          ? "仅移除任务记录？已复制邮件保留。"
          : (action === "retry" ? "确认已在服务商核实上次写入没有成功？" : "") +
              "将向 " +
              j!.address +
              " 的 " +
              (j!.folderLabel || j!.folder) +
              " 实际写入最多 10 封原信（含原始邮件头和附件），保留来源。继续？",
      )
    )
      return;
    lock(true);
    try {
      const r =
        action === "preview"
          ? await api("/copies", { source, target, folder, box, q })
          : action === "forget"
            ? await api("/copies/" + j!.id, undefined, "DELETE")
            : await api("/copies/" + j!.id + "/step", {
                confirmed,
                rev: j!.rev,
                verifiedMissing: action === "retry",
              });
      choose(r.id || "");
    } catch (e) {
      toast(String(e));
    } finally {
      await Promise.allSettled([reload(), refresh()]);
      lock(false);
    }
  }
  return (
    <details className="kit">
      <summary>跨邮箱复制 · IMAP</summary>
      <fieldset className="stack" disabled={busy || !online}>
        {j ? (
          <>
            <button className="blue" onClick={() => choose("")}>
              返回任务列表
            </button>
            <b>
              {d.account.find((x) => x.id === j.source)?.address} ·{" "}
              {names[j.box]} → {j.address} · {j.folderLabel || j.folder}
            </b>
            <progress max={j.entries.length} value={j.cursor} />
            <small>
              {j.cursor} / {j.entries.length} 封 · 已复制 {j.copied} · 已有副本{" "}
              {j.skipped}
            </small>
            <details>
              <summary>核对原信和日期</summary>
              <div className="deskHits">
                {j.entries.map((m: Item, i: number) => (
                  <p key={m.id}>
                    {i + 1} · {stamp(m.date).replace("T", " ")} · {m.subject}
                  </p>
                ))}
              </div>
            </details>
            {j.waiting && (
              <>
                <p className="warn">
                  上次写入待核对：{j.entries[j.cursor]?.subject}
                  。请先核对目标邮箱，确认不存在时才重试。
                </p>
                <button className="btn" onClick={() => request("retry")}>
                  已核实缺失，允许重试
                </button>
              </>
            )}
            {j.state !== "done" && (
              <button className="primary" onClick={() => request("copy")}>
                {busy
                  ? "正在处理…"
                  : j.waiting
                    ? "核对副本并继续"
                    : "确认复制下一批"}
              </button>
            )}
            <button onClick={() => request("forget")}>移除任务记录</button>
          </>
        ) : (
          <>
            <small>
              从 NAS 已同步的邮件中筛选，最多 500
              封。预览不会写入外部邮箱。每批需确认，重复核对依据本应用的迁移标识。
            </small>
            {targets.length ? (
              <>
                <label>
                  来源邮箱
                  <select value={source} onChange={(e) => from(e.target.value)}>
                    {d.account
                      .filter((x) => !x.disabled)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.address}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  来源目录
                  <select value={box} onChange={(e) => role(e.target.value)}>
                    {Object.entries(names).map(([v, n]) => (
                      <option key={v} value={v}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  type="search"
                  placeholder="筛选邮件（可选）"
                  value={q}
                  onChange={(e) => filter(e.target.value)}
                />
                <label>
                  目标邮箱
                  <select
                    value={target}
                    onChange={(e) => {
                      to(e.target.value);
                      path("INBOX");
                    }}
                  >
                    <option value="">选择目标</option>
                    {targets.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.address}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  目标目录
                  <select value={folder} onChange={(e) => path(e.target.value)}>
                    {(a?.catalog?.length
                      ? a.catalog
                      : [{ wire: "INBOX", label: "INBOX" }]
                    ).map((f: Item) => (
                      <option key={f.wire} value={f.wire}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="btn"
                  disabled={
                    !a ||
                    target === source ||
                    (a.catalog?.length > 0 &&
                      !a.catalog.some((f: Item) => f.wire === folder))
                  }
                  onClick={() => request("preview")}
                >
                  预览复制范围
                </button>
              </>
            ) : (
              <small>请先接入目标邮箱。</small>
            )}
            {jobs.map((x) => (
              <button
                key={x.id}
                className="line wrap"
                onClick={() => choose(x.id)}
              >
                {x.address} · {x.folderLabel || x.folder} · {x.cursor}/
                {x.entries.length} ·{" "}
                {x.waiting ? "待核对" : x.state === "done" ? "完成" : "查看"}
              </button>
            ))}
          </>
        )}
      </fieldset>
    </details>
  );
}
