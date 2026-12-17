import { standalone } from "./platform";
import { device, DirectItem } from "./DeviceMailbox";
import { Capacitor } from "@capacitor/core";
import { get, set, del, protection, update } from "./localStore";
import { prefix, fmt } from "./data";
import { useEffect, useState } from "react";
import { api, Item } from "./data";
import { useApp } from "./ui";

const android = Capacitor.getPlatform() === "android";
export function Direct({ a }: { a: Item }) {
  const { run, online, toast, d, open } = useApp();
  const [busy, lock] = useState(false),
    [items, show] = useState<DirectItem[]>(),
    [at, stamp] = useState(0);
  const own = !!a.directOwner && d.currentDevice === a.directOwner;
  const key =
    prefix + "direct-inbox:" + d.epoch + ":" + a.id + ":" + d.currentDevice;
  useEffect(() => {
    if (!android) return;
    let live = true;
    show(undefined);
    stamp(0);
    if (own && !a.disabled && protection()) {
      get(key)
        .then((x) => {
          if (live && x) {
            show(x.rows);
            stamp(x.at);
          }
        })
        .catch(() => {});
    } else if (!own || a.disabled) void del(key).catch(() => {});
    return () => {
      live = false;
    };
  }, [key, own, a.disabled]);
  if (standalone || a.oauth || a.disabled || (!android && !a.directOwner))
    return null;
  async function read() {
    lock(true);
    try {
      const r = await device.connect({
        host: a.imap,
        port: a.imapPort,
        address: a.address,
      });
      if (r.outcome === "read") {
        const updated = Date.now();
        show(r.items);
        stamp(updated);
        if (protection()) await set(key, { at: updated, rows: r.items });
      } else toast("未读取，请核对网络或授权码");
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="kit stack">
      <b>发送方 · {a.directOwner ? "指定 Android 设备" : "NAS"}</b>
      <small>
        交接前需处理所有在途投递。直连时由指定手机在发件箱手动领取，单封含编码不超过
        8 MB，不支持定时或会议通知。开启设备锁后，独立纯文本邮件可提前领取，12
        小时内手动直发一次。可直读最近 20 封标题和最新 5
        封的正文片段，跳过附件。
      </small>
      {!a.directOwner && !d.currentDevice && (
        <small>请使用已配对设备的登录码连接 NAS。</small>
      )}
      <button
        className="btn"
        disabled={
          !online ||
          busy ||
          (!a.directOwner && (!a.canSend || !d.currentDevice))
        }
        onClick={() => {
          if (
            confirm(
              a.directOwner
                ? "恢复由 NAS 发送？"
                : "将此邮箱的独占发送权交给本机？",
            )
          )
            run(
              () =>
                api("/direct/" + a.id + "/transfer", {
                  confirmed: true,
                  take: !a.directOwner,
                  rev: a.rev,
                }),
              "已切换发送方",
            );
        }}
      >
        {a.directOwner ? "交还 NAS 发送" : "由本机独占发送"}
      </button>
      {android && a.directOwner && a.directOwner === d.currentDevice && (
        <button className="blue" disabled={busy} onClick={read}>
          直读收件箱
        </button>
      )}
      {own && items && (
        <details open>
          <summary>
            本机直读 · {items.length} 封 · {fmt(at)}
          </summary>
          <small>
            {protection()
              ? "本机加密缓存，联网直读时刷新。"
              : "仅本次显示，启用设备锁后才会保存。"}
            不标记已读，不导入 NAS。
          </small>
          {items.map((x, i) => {
            const matches = x.messageId
              ? d.mail.filter(
                  (m) =>
                    m.account === a.id &&
                    m.messageId === x.messageId &&
                    m.subject === x.subject,
                )
              : [];
            return (
              <details key={x.uid ?? i} className="kit">
                <summary>{x.subject}</summary>
                <small>
                  {x.from} {x.date ? fmt(x.date) : ""}
                </small>
                <p className="body">
                  {x.preview ||
                    (i < 5 ? "正文不可预览，请同步后查看原信。" : "仅直读标题")}
                </p>
                {matches.length === 1 && (
                  <button
                    className="blue"
                    onClick={() => open("read", matches[0])}
                  >
                    打开 NAS 原信
                  </button>
                )}
              </details>
            );
          })}
          <button
            className="danger"
            onClick={async () => {
              await del(key);
              show(undefined);
              stamp(0);
            }}
          >
            清除直读记录
          </button>
        </details>
      )}
    </div>
  );
}

const receiptKey = (epoch: string | undefined, row: Item) =>
  prefix + "direct-receipt:" + epoch + ":" + row.directOwner + ":" + row.id;

export function PendingReceipt({ row }: { row: Item }) {
  const { online, d, run } = useApp();
  const [outcome, show] = useState(""),
    [busy, lock] = useState(false);
  const key = receiptKey(d.epoch, row);
  const [revision, tick] = useState(0);
  useEffect(() => {
    const update = () => tick((i) => i + 1);
    window.addEventListener("nas-direct-receipt", update);
    return () => window.removeEventListener("nas-direct-receipt", update);
  }, []);
  useEffect(() => {
    let live = true;
    if (d.currentDevice !== row.directOwner) return;
    if (row.state === "unknown") {
      void get<string>(key)
        .then((value) => {
          if (live && value) show(value);
        })
        .catch(() => {});
    } else if (["failed", "accepted", "reviewed"].includes(row.state))
      void get(key)
        .then((x) => x && del(key))
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, row.state, d.currentDevice, d.asof, revision]);
  if (
    !outcome ||
    row.state !== "unknown" ||
    d.currentDevice !== row.directOwner
  )
    return null;
  return (
    <div className="notice">
      手机记录：{outcome === "accepted" ? "已被邮件服务器接受" : "未提交成功"}
      。仅补传回执，不会再次发送邮件。
      <button
        className="btn"
        disabled={!online || busy}
        onClick={async () => {
          lock(true);
          await run(async () => {
            await api("/direct/" + row.id + "/receipt", { outcome });
            await del(key);
            show("");
          }, "投递结果已同步");
          lock(false);
        }}
      >
        补传手机回执
      </button>
    </div>
  );
}

export function SubmitLocal({ row }: { row: Item }) {
  const { online, now, run, toast, d } = useApp();
  const [busy, lock] = useState(false);
  if (!android || d.currentDevice !== row.directOwner)
    return <small>等待指定 Android 设备领取</small>;
  return (
    <button
      className="primary"
      disabled={!online || busy || row.due > now}
      onClick={async () => {
        if (
          !confirm(
            "领取并在此手机上发送「" +
              row.subject +
              "」？仅指定设备能领取一次。",
          )
        )
          return;
        lock(true);
        await run(async () => {
          const payload = await api("/direct/" + row.id + "/claim", {});
          const r = await device.connect({ ...payload, send: true });
          const key = receiptKey(d.epoch, row);
          if (["failed", "accepted"].includes(r.outcome)) {
            try {
              await set(key, r.outcome);
            } catch {
              toast("回执未能保存到本机，请核对发件结果");
            }
          }
          try {
            await api("/direct/" + row.id + "/receipt", { outcome: r.outcome });
          } catch {
            throw Error("NAS 尚未确认回执，请重连后到发件箱核对，不要重复发送");
          }
          await del(key).catch(() => {});
          toast(
            r.outcome === "accepted"
              ? "手机 SMTP 已接受"
              : r.outcome === "failed"
                ? "未提交，已恢复草稿"
                : "结果未知，请核对已发邮件",
          );
        });
        lock(false);
      }}
    >
      本机直发
    </button>
  );
}

type Reservation = {
  address: string;
  people: string[];
  mime: string;
  host: string;
  port: number;
  offlineUntil: number;
  claimedAt: number;
  state: "ready" | "consumed";
};
export function OfflineDelivery({ row }: { row: Item }) {
  const { d, online, toast, refresh, now } = useApp();
  const [stored, show] = useState<Reservation>(),
    [busy, wait] = useState(false);
  const key =
    prefix +
    "direct-reserved:" +
    d.epoch +
    ":" +
    row.directOwner +
    ":" +
    row.id;
  const active =
    android && !!row.directOwner && d.currentDevice === row.directOwner;
  useEffect(() => {
    let live = true;
    if (!active) return;
    void get<Reservation>(key)
      .then((r) => {
        if (!live || !r) return;
        if (!["hold", "unknown"].includes(row.state)) void del(key);
        else show(r);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, row.state, active]);
  if (!active || !["unknown", "hold"].includes(row.state)) return null;
  const draft = d.draft.find((x) => x.id === row.draft);
  const eligible =
    draft &&
    !draft.source &&
    !draft.expense &&
    !draft.files?.length &&
    !draft.citations?.length;
  async function reserve() {
    if (
      !confirm(
        "领取「" +
          row.subject +
          "」到本机，12 小时内可在 NAS 断开时手动发送一次。即使远程撤销设备，离线副本也须等到期才失效。未使用时可交还。",
      )
    )
      return;
    wait(true);
    try {
      const payload = await api("/direct/" + row.id + "/claim", {
        reserve: true,
      });
      if (!payload.offlineUntil) throw Error("请升级 NAS 后再使用离线领取");
      const reserved: Reservation = { ...payload, state: "ready" };
      await set(key, reserved);
      show(reserved);
      toast("已加密保存，请在有效期内手动提交");
    } catch (e) {
      toast(String(e));
    } finally {
      wait(false);
      void refresh();
    }
  }
  async function submit(returnOnly = false) {
    if (!stored || busy) return;
    if (
      !confirm(
        returnOnly
          ? "确认没有提交此邮件，交还发送权并恢复草稿？"
          : "通过本机发送给 " + stored.people.join("、") + "？仅尝试一次。",
      )
    )
      return;
    wait(true);
    try {
      let payload: Reservation | undefined;
      await update<Reservation>(key, (old) => {
        if (!old || old.state !== "ready")
          throw Error("此邮件已被处理，请核对回执");
        if (
          !returnOnly &&
          (Date.now() < old.claimedAt - 30000 ||
            Date.now() + 60000 >= old.offlineUntil)
        )
          throw Error("时钟偏差或领取已到期，请核对时间");
        payload = old;
        return { ...old, state: "consumed", mime: "" };
      });
      show({ ...stored, state: "consumed", mime: "" });
      const outcome = returnOnly
        ? "failed"
        : (await device.connect({ ...payload!, send: true })).outcome;
      if (!["accepted", "failed"].includes(outcome))
        throw Error("提交结果未知，请核对服务商已发件，不要重复提交");
      await set(receiptKey(d.epoch, row), outcome);
      await del(key);
      show(undefined);
      window.dispatchEvent(new Event("nas-direct-receipt"));
      toast(
        outcome === "accepted"
          ? "手机 SMTP 已接受，请联网补传回执"
          : "未提交，请联网补传结果以恢复草稿",
      );
      if (online) void refresh();
    } catch (e) {
      toast(String(e));
    } finally {
      wait(false);
    }
  }
  if (!stored)
    return row.state === "hold" && eligible && protection() ? (
      <button
        className="btn"
        disabled={!online || busy || row.due > now}
        onClick={reserve}
      >
        领取到本机稍后直发
      </button>
    ) : null;
  const expired = stored.offlineUntil <= now + 60000;
  return (
    <fieldset disabled={busy} className="kit stack">
      <b>本机已领取 · {fmt(stored.offlineUntil)} 到期</b>
      <small>
        {stored.address} → {stored.people.join("、")}
      </small>
      {stored.state === "ready" ? (
        <>
          <button
            disabled={expired || !protection()}
            className="primary"
            onClick={() => submit()}
          >
            {expired ? "已到期或即将到期" : "本机提交一次"}
          </button>
          <button className="btn" onClick={() => submit(true)}>
            未发送 · 交还并恢复草稿
          </button>
        </>
      ) : (
        <small>已用掉本次发送权，请核对投递结果。</small>
      )}
    </fieldset>
  );
}
