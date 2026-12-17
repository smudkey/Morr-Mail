import { useState } from "react";
import { HardDrive, LogOut } from "lucide-react";
import { api, bytes, Item, prefix } from "./data";
import { keys, delMany } from "./localStore";
import { standalone } from "./platform";
import { visits, historyWrite } from "./recent";
import {
  archiveCandidates,
  localReferences,
  pruneArchive,
  readReplica,
  restoreSnapshot,
} from "./sync";
import { useApp } from "./ui";

type Plan = {
  count: number;
  protected: number;
  bytes: number;
  version?: string;
  rows?: Item[];
};
type ExitPlan = { holds: number; blocked: number; version: string };

async function cacheMap() {
  const map = new Map<string, string[]>();
  for (const key of (await keys()).map(String)) {
    if (!key.startsWith(prefix)) continue;
    const parts = key.slice(prefix.length).split(":");
    const ref =
      parts[0] === "preview"
        ? parts[2]?.split("/")[0]
        : ["translation", "file", "partial"].includes(parts[0])
          ? parts[1]
          : undefined;
    if (ref) map.set(ref, [...(map.get(ref) || []), key]);
  }
  return map;
}

export function MailboxActions({ a }: { a: Item }) {
  const { online, queue, open, publish, run, toast, d } = useApp();
  const [exit, setExit] = useState<ExitPlan>(),
    [plan, setPlan] = useState<Plan>(),
    [days, age] = useState(0),
    [busy, lock] = useState(false);
  const path = "/accounts/" + a.id;
  const endpoint = path + "/downloads";
  function reset() {
    setExit(undefined);
    setPlan(undefined);
  }
  async function preview(next: number) {
    reset();
    age(next);
    lock(true);
    try {
      if (standalone) {
        setPlan(
          await api(endpoint, {
            days: next,
            keep: [...(await localReferences())],
          }),
        );
      } else {
        const state = await readReplica();
        const matches = (m: Item) =>
          m.account === a.id &&
          (!next || m.date < Date.now() - next * 86400000);
        const rows = (await archiveCandidates(state, a.id, true)).filter(
          matches,
        );
        setPlan({
          rows,
          count: rows.length,
          protected: state.snapshot.mail.filter(matches).length - rows.length,
          bytes: new Blob(rows.map((m) => JSON.stringify(m))).size,
        });
      }
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  async function clean() {
    if (
      !plan ||
      !plan.count ||
      queue.length ||
      !confirm(
        "确认清理 " +
          a.address +
          " 的 " +
          plan.count +
          " 封" +
          (standalone
            ? "本地已下载邮件？邮箱服务商上的邮件不变。"
            : "浏览器缓存？NAS 原信保留。"),
      )
    )
      return;
    lock(true);
    let changed = false;
    try {
      const state = await readReplica();
      if (state.queue.length || state.snapshot.epoch !== d.epoch)
        throw Error("请先完成同步，再重新预览");
      const cache = await cacheMap();
      const recent = visits(d.epoch);
      let discard: string[];
      if (standalone) {
        const result = await api(endpoint, {
          confirm: true,
          days,
          version: plan.version,
          keep: [...(await localReferences())],
          cached: [...new Set([...cache.keys(), ...recent.map((x) => x.id)])],
        });
        changed = true;
        discard = result.discard;
        publish(await restoreSnapshot());
      } else {
        publish(await pruneArchive(a.id, plan.rows!, d.epoch, true));
        changed = true;
        discard = plan.rows!.map((m) => m.id);
      }
      const removed = new Set(discard);
      historyWrite(
        d.epoch,
        recent.filter((x) => !removed.has(x.id)),
      );
      const extra = discard.flatMap((id) => cache.get(id) || []);
      if (extra.length) await delMany(extra);
      toast(
        "已清理 " +
          plan.count +
          " 封" +
          (standalone ? "本地邮件" : "浏览器缓存邮件"),
      );
    } catch (e) {
      toast(changed ? "邮件已清理，部分界面缓存未更新，请刷新" : String(e));
    } finally {
      lock(false);
      reset();
    }
  }
  async function logout(confirm = false) {
    lock(true);
    try {
      if (!confirm) {
        reset();
        setExit(await api(path + "/logout", {}));
      } else {
        await run(
          () =>
            api(path + "/logout", { confirm: true, version: exit?.version }),
          "已退出 " + a.address,
        );
        reset();
      }
    } catch (e) {
      toast(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset className="stack" disabled={busy}>
      <div className="row wrap">
        {!a.disabled && (
          <button
            className="btn danger"
            disabled={!online}
            onClick={() => logout()}
          >
            <LogOut />
            退出邮箱
          </button>
        )}
        <button
          className="btn"
          disabled={standalone && !online}
          onClick={() => preview(0)}
        >
          <HardDrive />
          {standalone ? "清理本地已下载邮件" : "清理本机邮件缓存"}
        </button>
        {standalone && a.clearedDownloads && !a.disabled && (
          <button
            className="blue"
            disabled={!online}
            onClick={() => {
              if (
                confirm(
                  "允许重新下载 " +
                    a.address +
                    " 已清理的历史邮件？将从下次同步开始分批下载。",
                )
              ) {
                reset();
                void run(
                  () => api(endpoint, { restore: true }),
                  "已允许重新下载，按同步策略逐批处理",
                );
              }
            }}
          >
            允许重新下载历史邮件
          </button>
        )}
      </div>
      {busy && <small role="status">正在核对本机数据…</small>}
      {exit && !a.disabled && (
        <div className="kit stack">
          <b>退出 {a.address}？</b>
          <small>
            {standalone
              ? "仅退出这台设备的邮箱。"
              : "此邮箱将在 NAS 上退出，影响连接此 NAS 的设备。"}
            移除已保存的邮箱凭据，停止收发。历史邮件正文和草稿仍可查看，未固定的附件需重新登录后读取。
          </small>
          {!!exit.holds && (
            <p className="warn">
              同时撤销 {exit.holds}{" "}
              项待发送，普通邮件退回草稿。会议答复需重新操作。
            </p>
          )}
          <div className="row wrap">
            {exit.blocked ? (
              <button className="blue" onClick={() => open("out")}>
                有 {exit.blocked} 项发送中或结果待核对，前往发件箱
              </button>
            ) : (
              <button
                className="btn danger"
                disabled={!online}
                onClick={() => logout(true)}
              >
                确认退出
              </button>
            )}
            <button className="btn" onClick={reset}>
              取消
            </button>
          </div>
        </div>
      )}
      {plan && (
        <div className="kit stack">
          <b>
            {standalone ? "清理本地已下载邮件" : "仅清理当前浏览器的邮件快照"} ·{" "}
            {a.address}
          </b>
          <label>
            清理范围
            <select value={days} onChange={(e) => preview(+e.target.value)}>
              <option value={0}>全部可清理邮件</option>
              <option value={30}>30 天前</option>
              <option value={90}>90 天前</option>
            </select>
          </label>
          <b>
            可清理 {plan.count} 封
            {plan.count ? " · 约 " + bytes(plan.bytes) : ""}，已保护{" "}
            {plan.protected} 封
          </b>
          <small>
            {standalone
              ? "只清理此设备的下载副本、搜索索引及未共用附件。服务商原信不变。若服务商已删除原信，将无法恢复。清理后本机已读等状态会丢失。大小含共享文件，数据库空间将留作复用。"
              : "只清理本机近期快照，NAS 上的邮件、附件和其他设备不受影响。仍可在线搜索。"}
            保留草稿、关联事项、星标、备注、标签和固定资料。
          </small>
          {queue.length > 0 && (
            <button className="blue" onClick={() => open("sync")}>
              请先处理 {queue.length} 项未同步修改
            </button>
          )}
          <div className="row wrap">
            <button
              className="btn danger"
              disabled={!plan.count || !!queue.length}
              onClick={clean}
            >
              确认清理
            </button>
            <button className="btn" onClick={reset}>
              取消
            </button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
