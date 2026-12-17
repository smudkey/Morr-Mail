/// <reference types="vite/client" />
import { Capacitor, registerPlugin } from "@capacitor/core";
export const standalone =
  import.meta.env.MODE === "morr" || Capacitor.getPlatform() === "android";
export const product = standalone ? "Morr Mail" : "NAS Mail";
export const platformName = standalone ? "本机" : "NAS";
export const filePrefix = product.replace(" ", "-");
export const mobileEngine = standalone && Capacitor.getPlatform() === "android";

const bridge = registerPlugin<{
  request(args: {
    method: string;
    path: string;
    type: string;
    body: string;
  }): Promise<{ status: number; type: string; body: string }>;
}>("MorrEngine");
async function dataOf(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export async function nativeRequest(
  path: string,
  method: string,
  body: BodyInit | undefined,
  contentType: string,
) {
  const input = new Request(location.origin + "/api/v1" + path, {
    method,
    body,
    headers: contentType ? { "Content-Type": contentType } : {},
  });
  const result = await bridge.request({
    path,
    method,
    type: input.headers.get("content-type") || "",
    body: body ? await dataOf(await input.blob()) : "",
  });
  const raw = atob(result.body);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Response(result.status === 204 ? null : bytes, {
    status: result.status,
    headers: { "Content-Type": result.type },
  });
}
