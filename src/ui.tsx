import { visit, Origin } from "./recent";
import { createContext, useContext, useEffect, useState } from "react";
import { FileText, Download } from "lucide-react";
import { Data, Item, FileRef, cachedFile, download, put } from "./data";
export type Panel = { type: string; obj?: Item };
export type UI = {
  d: Data;
  now: number;
  online: boolean;
  open: (type: string, obj?: Item) => void;
  close: () => void;
  go: (page: string, q?: string) => void;
  toast: (s: string) => void;
  refresh: () => Promise<void>;
  run: (job: () => Promise<any>, msg?: string) => Promise<boolean>;
  queue: import("./sync").Op[];
  publish: (r: import("./sync").Replica) => void;
  stage: (
    changes: import("./sync").DraftChange[],
    msg?: string,
  ) => Promise<boolean>;
  save: (o: Item, msg?: string, before?: Item) => Promise<boolean>;
  compose: (
    m?: Item,
    text?: string,
    forward?: boolean,
    replyAll?: boolean,
  ) => void;
};
export const Context = createContext<UI>(null!);
export const useApp = () => useContext(Context);
export function Avatar({ m }: { m: Item }) {
  return m.photo ? (
    <img alt="" className="av" src={"/" + m.photo + ".jpg"} />
  ) : (
    <b className="av">{(m.sender || m.to || "邮").slice(0, 1)}</b>
  );
}
export function FileButton({
  file,
  preview = false,
  source,
}: {
  file: FileRef;
  preview?: boolean;
  source?: Origin;
}) {
  const { run, d } = useApp();
  const [url, set] = useState("");
  useEffect(() => {
    let alive = true,
      src = "";
    if (preview && /\.(jpe?g|png|webp|gif)$/i.test(file.name))
      cachedFile(source ? { ...file, originId: source.id } : file)
        .then((b) => {
          if (alive)
            set(
              (src = URL.createObjectURL(
                b.slice(
                  0,
                  b.size,
                  "image/" + file.name.split(".").pop()!.replace("jpg", "jpeg"),
                ),
              )),
            );
        })
        .catch(() => {});
    return () => {
      alive = false;
      URL.revokeObjectURL(src);
    };
  }, [file.hash, source?.id, preview]);
  return (
    <button
      className={url ? "picture" : "file"}
      title={"下载 " + file.name}
      onClick={() =>
        run(async () => {
          await download(
            await cachedFile(source ? { ...file, originId: source.id } : file),
            file.name,
          );
          if (source) visit(d.epoch, "下载", source, file);
        })
      }
    >
      {url ? (
        <>
          <img src={url} alt="" />
          <span>{file.name.replace(/\.\w+$/, "")}</span>
        </>
      ) : (
        <>
          <FileText />
          {file.name}
          <Download />
        </>
      )}
    </button>
  );
}
export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function Files({ m }: { m: Item }) {
  const { open } = useApp();
  if (!m.files?.length) return null;
  return (
    <div className="pictures">
      {m.files.map((f: FileRef, i: number) =>
        /\.pdf$/i.test(f.name) ? (
          <button
            key={i}
            className="btn file"
            onClick={() => open("attachment", { ...m, file: f })}
          >
            预览 {f.name}
          </button>
        ) : (
          <FileButton key={i} file={f} source={m as any} preview />
        ),
      )}
    </div>
  );
}
