import { fetch as nativeFetch } from "expo/fetch";
import { File, FileMode } from "expo-file-system";
import { diskToken, rejectDiskToken } from "./account";
import { DiskError } from "./errors";

/** The only place that talks to Yandex Disk. */
const API = "https://cloud-api.yandex.net/v1/disk/";
const REQUEST_MS = 30_000, TRANSFER_MS = 5 * 60_000;
const PAGE = 1000;
/** Enough for a personal Disk. The answer always says when the view stopped here. */
export const MAX_LISTED = 10_000;
const ITEM = "name,path,type,size,modified,mime_type,media_type,md5";

export type DiskItem = { path: string; name: string; type: "file" | "folder"; size?: number;
  modified?: string; mime?: string; media?: string; md5?: string };
export type DiskOriginal = DiskItem & { type:"file"; size:number; md5:string };
export type DiskListing = { items: DiskItem[]; complete: boolean };

const yandexHost = (raw: string) => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      /(^|\.)yandex\.(net|ru)$/.test(url.hostname);
  } catch { return false; }
};
/** Stops the work on a timeout, the caller's cancel or a lock behind the same signal. */
async function bounded<T>(ms: number, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw new Error("aborted");
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, ms);
  try { return await work(controller.signal); }
  catch (error) {
    if (signal?.aborted) throw new Error("aborted");
    throw error instanceof DiskError ? error : new DiskError("offline");
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
}
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function failure(status: number): DiskError {
  return new DiskError(status === 404 ? "not_found" : status === 409 ? "name_taken" :
    status === 413 ? "too_large" : status === 507 ? "no_space" : "disk_unavailable");
}
async function call(profile: string, path: string, query: Record<string, string>, signal?: AbortSignal): Promise<any> {
  const token = await diskToken(profile);
  const url = API + path + "?" + Object.entries(query).map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&");
  for (let attempt = 0; ; attempt++) {
    const reply = await bounded(REQUEST_MS, signal, async inner => {
      const response = await nativeFetch(url, { signal: inner, credentials: "omit", redirect: "error",
        headers: { Accept: "application/json", Authorization: "OAuth " + token } });
      return { status: response.status, ok: response.ok, body: response.ok ? await response.json() : undefined };
    });
    if (reply.ok) return reply.body;
    if (reply.status === 401) { await rejectDiskToken(profile, token); throw new DiskError("sign_in_again"); }
    if (attempt || (reply.status !== 429 && reply.status !== 503)) throw failure(reply.status);
    await pause(1500);
  }
}

function item(raw: any): DiskItem | undefined {
  if (typeof raw?.path !== "string" || typeof raw.name !== "string" || !raw.path.startsWith("disk:/") ||
      (raw.type !== "file" && raw.type !== "dir")) return;
  const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
  return { path: raw.path, name: raw.name, type: raw.type === "dir" ? "folder" : "file",
    ...(Number.isSafeInteger(raw.size) && raw.size >= 0 ? { size: raw.size } : {}),
    modified: text(raw.modified), mime: text(raw.mime_type), media: text(raw.media_type), md5: text(raw.md5)?.toLowerCase() };
}
const nested = (prefix: string) => ITEM.split(",").map(name => prefix + name).join(",");

/** One folder, or every file of the Disk when `folder` is null. */
export async function listDisk(profile: string, folder: string | null, signal?: AbortSignal): Promise<DiskListing> {
  const found = new Map<string, DiskItem>();
  for (let offset = 0; offset < MAX_LISTED;) {
    const page = { limit: String(PAGE), offset: String(offset) };
    const body = folder === null
      ? await call(profile, "resources/files", { ...page, fields: "limit," + nested("items.") }, signal)
      : (await call(profile, "resources", { ...page, path: folder,
        fields: "type,_embedded.total,_embedded.limit," + nested("_embedded.items.") }, signal))?._embedded;
    if (!Array.isArray(body?.items)) throw new DiskError(folder === null ? "disk_unavailable" : "not_found");
    for (const raw of body.items) { const known = item(raw); if (known) found.set(known.path, known); }
    offset += body.items.length;
    // The service may lower the page size, so a short page alone proves nothing.
    const limit = Number.isSafeInteger(body.limit) && body.limit > 0 ? body.limit : 0;
    if (!body.items.length || (limit && body.items.length < limit) || (Number.isSafeInteger(body.total) && offset >= body.total))
      return { items: [...found.values()], complete: true };
  }
  return { items: [...found.values()], complete: false };
}

/** Writes the file to `target`. The caller owns the copy and deletes it. */
export async function downloadFromDisk(profile: string, source: DiskItem, target: File, max: number, signal?: AbortSignal): Promise<void> {
  const link = await call(profile, "resources/download", { path: source.path, fields: "href,method,templated" }, signal);
  let url: string = link?.href;
  let token: string | undefined = await diskToken(profile);
  await bounded(TRANSFER_MS, signal, async inner => {
    for (let hop = 0; ; hop++) {
      if (hop > 5 || typeof url !== "string" || !yandexHost(url)) throw new DiskError("disk_unavailable");
      const response = await nativeFetch(url, { signal: inner, credentials: "omit", redirect: "manual",
        ...(token ? { headers: { Authorization: "OAuth " + token } } : {}) });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        await response.body?.cancel().catch(() => {});
        if (!next) throw new DiskError("disk_unavailable");
        url = new URL(next, url).toString();
        // Yandex asks for the token at the first address only. It never follows a redirect.
        token = undefined;
        continue;
      }
      if (!response.ok) throw failure(response.status);
      const reader = response.body?.getReader();
      if (!reader) throw new DiskError("disk_unavailable");
      target.create();
      const output = target.open(FileMode.WriteOnly);
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > max) throw new DiskError("too_large");
          if (inner.aborted) throw new DiskError("offline");
          output.writeBytes(value);
        }
      } finally { output.close(); await reader.cancel().catch(() => {}); }
      return;
    }
  });
  if ((source.size !== undefined && target.size !== source.size) ||
      (source.md5 && target.md5?.toLowerCase() !== source.md5)) throw new DiskError("file_changed");
}

const UPLOAD_MS = 30 * 60_000; // The address Yandex gives for an upload lives this long.
const NAMES = 20;
/** Keeps the name readable and valid as one path part. */
const partName = (name: string, n: number) => {
  const clean = name.replace(/[\u0000-\u001f/\\:]/g, "_").trim().replace(/^\.+$/, "") || "Файл";
  const dot = clean.lastIndexOf("."), at = dot > 0 && clean.length - dot <= 12 ? dot : clean.length;
  // Yandex allows 255 characters in a name.
  return clean.slice(0, Math.min(at, 230)) + (n > 1 ? " (" + n + ")" : "") + clean.slice(at);
};
/** A new file in the app's own folder. Nothing on the Disk is replaced, and
 * success is reported only when Yandex shows the same size and checksum. */
export async function saveToDisk(profile: string, file: File, name: string, signal?: AbortSignal): Promise<void> {
  const size = file.size, md5 = file.md5?.toLowerCase();
  if (!size || !md5) throw new Error("Файл пуст или недоступен.");
  let path = "", href: unknown;
  for (let n = 1; ; n++) {
    path = "app:/" + partName(name, n);
    try { href = (await call(profile, "resources/upload", { path, overwrite: "false", fields: "href,method,templated" }, signal))?.href; break; }
    catch (error) { if (!(error instanceof DiskError) || error.code !== "name_taken" || n >= NAMES) throw error; }
  }
  if (typeof href !== "string" || !yandexHost(href)) throw new DiskError("disk_unavailable");
  const { createUploadTask, FileSystemUploadType }: typeof import("expo-file-system/legacy") = require("expo-file-system/legacy");
  const task = createUploadTask(href, file.uri, { httpMethod: "PUT", uploadType: FileSystemUploadType.BINARY_CONTENT });
  let status: number | undefined;
  try {
    status = await bounded(UPLOAD_MS, signal, inner => {
      inner.addEventListener("abort", () => { void task.cancelAsync().catch(() => {}); }, { once: true });
      return task.uploadAsync().then(result => result?.status);
    });
  } catch (error) { if (signal?.aborted) throw error; }
  if (status !== undefined && status !== 201 && status !== 202) throw failure(status);
  // 202 means Yandex has the bytes and is still moving them. After a lost
  // connection the file may be there too. It is never sent again by itself.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await pause(2000);
    try {
      const saved = await call(profile, "resources", { path, fields: "size,md5" }, signal);
      if (saved?.size === size && saved.md5?.toLowerCase() === md5) return;
    } catch (error) { if (signal?.aborted) throw error; }
  }
  throw new DiskError("not_verified");
}
