import { Item, fresh, api, fmt } from "./data";
import { useApp } from "./ui";

export type Claim = {
  kind: string;
  index: number;
  text: string;
  quote: string;
  verified: boolean;
  context: string;
};
type Difference = {
  label: string;
  rows: { value: string; index: number; quote: string; date: number }[];
};
export type Findings = {
  claims?: Claim[];
  cached?: boolean;
  contrasts?: Difference[];
};

export function Evidence({
  result,
  documents,
}: {
  result: Findings;
  documents: Item[];
}) {
  const { open, run, d } = useApp();
  function source(i: number) {
    const row = documents[i - 1];
    if (row)
      run(async () =>
        open(
          "read",
          d.mail.find((m) => m.id === row.id) || (await api("/mail/" + row.id)),
        ),
      );
  }
  return (
    <div className="stack evidence">
      {result.cached && <small>已复用本日结果 · 未增加调用次数</small>}
      {result.contrasts?.map((x, i) => (
        <div key={i} className="notice stack">
          <b>{x.label}有不同表述 · 需核对生效版本</b>
          {x.rows.map((r, j) => (
            <button
              key={j}
              className="line wrap"
              onClick={() => source(r.index)}
            >
              <span className="entry">
                <b>
                  [{r.index}] {fmt(r.date)} · {r.value}
                </b>
                <small>{r.quote}</small>
              </span>
            </button>
          ))}
        </div>
      ))}
      {result.claims?.map((x, i) => {
        const at = x.context.indexOf(x.quote);
        return (
          <section className="kit" key={i}>
            <b>
              {x.kind} · {x.verified ? "引文已匹配" : "待核对"}
            </b>
            <p>{x.text}</p>
            {x.verified ? (
              <details>
                <summary>
                  查看依据{documents.length > 1 ? " [" + x.index + "]" : ""}
                </summary>
                <div className="body">
                  {x.context.slice(0, at)}
                  <mark>{x.quote}</mark>
                  {x.context.slice(at + x.quote.length)}
                </div>
                {documents.length > 1 && (
                  <button className="blue" onClick={() => source(x.index)}>
                    查看原信
                  </button>
                )}
              </details>
            ) : (
              <small>引文、数字或否定表述未通过核对，请以原信为准。</small>
            )}
            {x.kind === "待办" && x.verified && documents.length === 1 && (
              <button
                className="btn"
                onClick={() =>
                  open(
                    "task",
                    fresh("task", {
                      title: x.text,
                      source: documents[0].id,
                      done: false,
                    }),
                  )
                }
              >
                预览跟进
              </button>
            )}
          </section>
        );
      })}
      <small>逐字匹配只验证引文存在，结论和适用条件仍需核对。</small>
    </div>
  );
}
