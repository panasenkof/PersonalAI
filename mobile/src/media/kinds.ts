export const MAX_ORIGINALS_PER_NOTE = 10;
export type ImportFile = { uri: string; name: string; mimeType?: string | null; size?: number; duration?: number };
export type MediaKind = "image" | "audio" | "video" | "text" | "document";
export function mediaKind(file: ImportFile): MediaKind {
  const mime = file.mimeType || "";
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (mime === "application/pdf" || ext === "pdf") return "document";
  if (mime.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif"].includes(ext || "")) return "image";
  if (mime.startsWith("audio/") || ["mp3", "m4a", "wav", "ogg", "flac", "aac"].includes(ext || "")) return "audio";
  if (mime.startsWith("video/") || ["mp4", "mov", "webm", "mkv"].includes(ext || "")) return "video";
  if (mime.startsWith("text/") || ["txt", "md", "csv", "json", "log", "srt", "vtt"].includes(ext || "")) return "text";
  throw new Error("Выберите изображение, PDF, аудио или текстовый файл.");
}

/** Video is not accepted anywhere for now. Videos saved earlier still open. */
export const ORIGINAL_TYPES = ["image/*", "audio/*", "text/*", "application/json", "application/pdf"];
export class VideoNotAccepted extends Error {
  constructor() { super("Видео пока не добавляется. Выберите фото, PDF, аудио или текстовый файл."); }
}
export function newOriginalKind(file: ImportFile): Exclude<MediaKind, "video"> {
  const kind = mediaKind(file);
  if (kind === "video") throw new VideoNotAccepted();
  return kind;
}

/** Picker/share providers sometimes expose a MediaStore row number in place of
 * the original name. Keep a supplied name and never resolve a URL to find one. */
export function incomingName(name:string | null | undefined,mime:string | null | undefined,index:number,origin:"display"|"uri"="display") {
  const given=name?.trim();
  if (given && !(origin==="uri" && /^\d{10,}(?:\.[a-z0-9]{1,8})?$/i.test(given)) && !/[\\/\x00-\x1f]|^(?:file|content):/i.test(given)) return given;
  const type=mime?.split("/")[0];
  const label=type==="image" ? "Фото" : type==="audio" ? "Аудио" : type==="video" ? "Видео" : "Файл";
  const suffix=given?.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? "";
  return label+" "+(index+1)+suffix;
}
