import { api, Item } from "./data";
import { useApp } from "./ui";

export function Mailboxes({ send = false }: { send?: boolean }) {
  const { d } = useApp();
  const groups = new Map<string, Item[]>();
  for (const a of d.account) {
    const key = a.accountGroup || "未分组";
    groups.set(key, [...(groups.get(key) || []), a]);
  }
  return (
    <>
      {[...groups].map(([key, accounts]) => (
        <optgroup key={key} label={key}>
          {accounts.map((a) => (
            <option value={a.id} key={a.id} disabled={send && a.disabled}>
              {a.address}
              {a.signedOut
                ? " · 已退出"
                : send
                  ? a.id === "local"
                    ? " · 仅本地"
                    : a.canSend
                      ? ""
                      : " · 只读"
                  : ""}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}
export function Identity({
  m,
  change,
}: {
  m: Item;
  change: (patch: object) => void;
}) {
  const { d, online, run } = useApp();
  const a = d.account.find((x) => x.id === m.account);
  const to = (m.to || "").trim().toLowerCase();
  if (!a || !/^[^\s,，;；<>@]+@[^\s,，;；<>@]+$/.test(to)) return null;
  const current = m.senderAlias || a.address;
  const saved = a.preferredFrom?.[to];
  const options = d.account
    .flatMap((x) => {
      if (!x.canSend || x.disabled) return [];
      const pref = x.preferredFrom?.[to];
      const latest = d.mail.find(
        (r) =>
          r.box === "sent" &&
          r.account === x.id &&
          r.toList?.some((t: string) => t.toLowerCase() === to),
      );
      const identity = pref || latest?.address;
      if (!identity || ![x.address, x.alias].includes(identity)) return [];
      return [{ account: x, identity, pref }];
    })
    .sort((x, y) => Number(!!y.pref) - Number(!!x.pref));
  const remember = (identity: string) =>
    run(
      () =>
        api("/accounts/" + a.id + "/identities", {
          rev: a.rev,
          recipient: to,
          identity,
        }),
      identity ? "已记住常用发件身份" : "已取消偏好",
    );
  return (
    <section className="kit stack identities">
      <small>
        给 {to} 写信 · 当前分组：{a.accountGroup || "未分组"}
      </small>
      {options.map(({ account: x, identity, pref }) => (
        <button
          key={x.id}
          className="line wrap"
          disabled={x.id === a.id && current === identity}
          onClick={() =>
            change({
              account: x.id,
              senderAlias: identity === x.address ? "" : identity,
              signature: x.signature || "",
            })
          }
        >
          <span className="entry">
            <b>{identity}</b>
            <small>
              {x.accountGroup || "未分组"} · {pref ? "常用身份" : "最近寄出"}
            </small>
          </span>
          <span className="blue">
            {x.id === a.id && current === identity ? "使用中" : "切换"}
          </span>
        </button>
      ))}
      {online && a.canSend && (
        <button
          className="blue"
          onClick={() => remember(saved === current ? "" : current)}
        >
          {saved === current ? "取消此邮箱的常用身份" : "记住当前身份"}
        </button>
      )}
    </section>
  );
}
