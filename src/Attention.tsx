import { api, Data, Item, fmt } from "./data";
import { useApp } from "./ui";
import { compareFacts } from "./Review";

export async function attention(snapshot: Data, local: Item[]) {
  const drafts: { id: string; source: string; cursor: number }[] = [];
  const seen = new Set<string>();
  for (const x of [...local, ...snapshot.draft].sort(
    (a, b) =>
      Number(!!b.review) - Number(!!a.review) ||
      (b.edited || b.updated) - (a.edited || a.updated),
  )) {
    if (!x.source || x.rsvp || seen.has(x.id)) continue;
    seen.add(x.id);
    drafts.push({ id: x.id, source: x.source, cursor: x.contextCursor ?? 0 });
    if (drafts.length >= 12) break;
  }
  const events = snapshot.event
    .filter((e) => !e.cancelled && e.end > Date.now())
    .sort((a, b) => a.start - b.start)
    .slice(0, 30)
    .map(({ id, rev }) => ({ id, rev }));
  if (!drafts.length && !events.length) return [];
  const result = await api("/sync/attention", {
    epoch: snapshot.epoch,
    drafts,
    events,
  });
  return result.changes as Item[];
}
export function Attention({
  rows,
  drafts,
  clear,
  busy,
}: {
  rows: Item[];
  drafts: Item[];
  clear: () => void;
  busy: boolean;
}) {
  const { d, open } = useApp();
  if (!rows.length) return null;
  return (
    <section className="kit stack">
      <div className="row">
        <b>重连时发现的变化 · {rows.length}</b>
        <button className="blue end" onClick={clear}>
          收起记录
        </button>
      </div>
      <small>
        优先核对最近 12 份关联草稿和未来 30
        项日程，不下载附件。请在打开后核实最新内容。
      </small>
      {rows.map((r, i) => {
        const draft = r.kind === "draft";
        const target = draft
          ? [...drafts, ...d.draft].find(
              (x) => x.id === r.draft && x.source === r.id && !x.locked,
            )
          : d.event.find((x) => x.id === r.id);
        return (
          <div key={i} className="line wrap">
            <span className="entry">
              <b>
                {draft ? "草稿" : "日程"} · {r.state} ·{" "}
                {r.title ||
                  target?.title ||
                  target?.subject ||
                  r.latest?.subject ||
                  "来源已移除"}
              </b>
              {r.latest && (
                <>
                  <small>
                    {fmt(r.latest.date)} · {r.latest.subject}
                  </small>
                  {compareFacts(r.latest, r.original, "新信").map((s) => (
                    <small className="warn" key={s}>
                      {s}
                    </small>
                  ))}
                </>
              )}
              {r.start && (
                <small>
                  {fmt(r.start)} · {r.place}
                </small>
              )}
            </span>
            {target && r.state !== "已移除" && (
              <button
                disabled={busy}
                className="blue"
                onClick={() =>
                  open(
                    draft
                      ? "compose"
                      : target.cancelled && !target.calUid
                        ? "brief"
                        : "event",
                    target,
                  )
                }
              >
                核对
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
