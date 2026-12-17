import { localSave, localValue } from "./localStore";
import { prefix, FileRef } from "./data";
export type Origin = {
  id: string;
  account: string;
  subject: string;
  sender: string;
  date: number;
  box?: string;
};
export type FileRow = Origin & { file: FileRef; indexed?: boolean };
export type RecordKind = "阅读" | "下载" | "预览" | "关闭标签" | "寄出";
export type Visit = Origin & {
  type: RecordKind;
  file?: FileRef;
  at: number;
  page?: number;
  count?: number;
  address?: string;
};
const historyKey = (epoch?: string) => prefix + "visits:" + epoch;
export function visits(epoch?: string): Visit[] {
  try {
    const items = JSON.parse(localValue(historyKey(epoch)) || "[]");
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}
export function historyWrite(epoch: string | undefined, items: Visit[]) {
  try {
    localSave(historyKey(epoch), JSON.stringify(items.slice(0, 120)));
  } catch {}
}
export function visit(
  epoch: string | undefined,
  type: RecordKind,
  m: Origin & { address?: string },
  file?: FileRef,
  page?: number,
) {
  const old = visits(epoch);
  const ref = old.find(
    (x) => x.type === type && x.id === m.id && x.file?.hash === file?.hash,
  );
  const item: Visit = {
    id: m.id,
    account: m.account,
    subject: m.subject,
    sender: m.sender,
    date: m.date,
    box: m.box,
    address: m.address,
    type,
    at: Date.now(),
    count: (ref?.count || (ref ? 1 : 0)) + 1,
    file,
    page,
  };
  historyWrite(epoch, [item, ...old.filter((x) => x !== ref)]);
}
export function pageOf(epoch: string | undefined, m: FileRow) {
  return (
    visits(epoch).find(
      (x) => x.type === "预览" && x.id === m.id && x.file?.hash === m.file.hash,
    )?.page || 0
  );
}
