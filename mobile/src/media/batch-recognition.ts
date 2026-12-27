import { mediaKind } from "./kinds";
import { titleFromText } from "../local-memory/note-text";
import type { EntityRecord } from "../local-memory/types";
import type { ExtractionSegmentInput } from "../local-memory/extractions";
import type { PdfPageCoverage } from "./pdf-pages";

export type FileRecognition = {
  index: number;
  name: string;
  status: "success" | "error";
  text?: string;
  /** Who read the file, see producers.ts. */
  producer?: string;
  /** Source-provided audio intervals only; absent for local Whisper. */
  segments?: ExtractionSegmentInput[];
  /** Native-reported page count, never inferred from flattened text. */
  pdfCoverage?: PdfPageCoverage;
  error?: string;
};

/** A single searchable note, with a clear source header for every successful
 * file when multiple originals were supplied. Failed recognitions are UI state,
 * never represented as factual extracted content. */
export function combinedRecognitionText(results: FileRecognition[], total: number): string {
  const blocks = results.filter(r => r.status === "success" && r.text)
    .map(r => total === 1 ? r.text! : "Файл " + (r.index + 1) + ": " + r.name + "\n" + r.text!);
  const combined = blocks.join("\n\n");
  if (combined.length > 60_000) throw new Error("Общий распознанный текст превышает 60 000 символов. Обработайте меньше файлов или сократите текст.");
  return combined;
}

/** Index in the original selection, even if the UI lists files in another order.
 * Legacy notes can only identify a file by a unique name. */
export function attachmentSourceIndex(payload:Record<string,unknown>, file:{id:string;name:string}) {
  const names=payload.source_files, ids=payload.source_attachment_ids;
  if (!Array.isArray(names)) return 0;
  if (Array.isArray(ids)) {
    const index=ids.indexOf(file.id);
    return index>=0 && ids.lastIndexOf(file.id)===index && names[index]===file.name ? index : -1;
  }
  const index=names.indexOf(file.name);
  return names.lastIndexOf(file.name)===index ? index : -1;
}

// Imported notes have one editable text field. Replace only a uniquely located
// file block. If its boundaries were edited, preserve the draft and original.
export function replaceFileText(current: string, names: string[], index: number, replacement: string, unread: number[] = []): string {
  if (names.length <= 1) return replacement;
  const headers = names.map((name, i) => "Файл " + (i + 1) + ": " + name + "\n");
  const header = headers[index];
  if (!header) throw new Error("Не удалось определить исходный файл.");
  // The first file was read while it was the only one: its text got no header.
  if (index === 0 && !unread.includes(0) && !current.includes(header)) current = header + current;
  const position = current.indexOf(header);
  if (position < 0 && unread.includes(index)) {
    // First successful read. Insert without replacing any owner-authored text.
    const following=headers.slice(index+1).map(h=>current.indexOf(h)).filter(i=>i>=0);
    const before=following.length ? Math.min(...following) : current.length;
    const prefix=current.slice(0,before);
    const result=prefix+(prefix && !prefix.endsWith("\n\n") ? "\n\n" : "")+
      header+replacement+(before<current.length ? "\n\n"+current.slice(before) : "");
    if (result.length>60_000) throw new Error("Результат превышает 60 000 символов.");
    return result;
  }
  if (unread.includes(index) || position < 0 || position !== current.lastIndexOf(header) ||
      (position > 0 && !current.slice(0, position).endsWith("\n\n")))
    throw new Error("Заголовки файлов изменились. Текущий текст сохранён.");
  const start = position + header.length;
  // A missing or edited following header could make a neighbour look like
  // part of this file. Refuse automatic replacement in that case.
  let end = current.length;
  const following=headers.findIndex((_,i)=>i>index && !unread.includes(i));
  if (following >= 0) {
    const next = "\n\n" + headers[following];
    end = current.indexOf(next, start);
    if (end < 0 || end !== current.lastIndexOf(next))
      throw new Error("Не удалось отделить соседний файл. Текущий текст сохранён.");
  }
  const analysis = current.indexOf("\n\nСовместный анализ материалов:\n", start);
  if (analysis >= 0) end = Math.min(end, analysis);
  if (headers.some(h=>current.slice(start,end).includes(h)))
    throw new Error("Не удалось отделить соседний файл. Текущий текст сохранён.");
  const updated = current.slice(0, start) + replacement + current.slice(end);
  if (updated.length > 60_000) throw new Error("Результат превышает 60 000 символов.");
  return updated;
}

/** The common text without one file, with the other files numbered anew.
 * Undefined when the text of that file cannot be told apart. */
function withoutFileText(current: string, names: string[], index: number, unread: number[]): string | undefined {
  let text = current;
  if (text && !unread.includes(index)) {
    if (names.length <= 1) return "";
    try { text = replaceFileText(text, names, index, "", unread); } catch { return undefined; }
    const header = "Файл " + (index + 1) + ": " + names[index] + "\n", at = text.indexOf(header);
    const before = text.slice(0, at), after = text.slice(at + header.length);
    text = after ? before + after.replace(/^\n\n/, "") : before.replace(/\n\n$/, "");
  }
  for (let i = index + 1; i < names.length; i++)
    text = text.replace("Файл " + (i + 1) + ": " + names[i] + "\n", () => "Файл " + i + ": " + names[i] + "\n");
  const left = names.filter((_, i) => i !== index);
  const only = "Файл 1: " + left[0] + "\n";
  return left.length === 1 && text.startsWith(only) ? text.slice(only.length) : text;
}

type SavedFile = { id: string; name: string; mime: string };
/** What the note becomes without one of its files. `text` tells what happens to the text read from it. */
export function noteWithoutFile(note: Pick<EntityRecord, "title" | "payload">, files: SavedFile[], file: SavedFile):
  { payload: Record<string, unknown>; text: "none" | "removed" | "kept" } {
  const payload = { ...note.payload }, rest = files.filter(item => item.id !== file.id);
  const listed = Array.isArray(payload.source_files);
  const names = listed ? (payload.source_files as unknown[]).map(String) : [String(payload.source_file || file.name)];
  // A merged note lists only the files of its first note; the others have no place here.
  const index = listed ? attachmentSourceIndex(payload, file) : !rest.length || names[0] === file.name ? 0 : -1;
  const unread: number[] = Array.isArray(payload.source_unread_files) ? payload.source_unread_files : [];
  const current = String(payload.extracted_text || "");
  const text = index < 0 ? undefined : withoutFileText(current, names, index, unread);
  if (text !== undefined && current) payload.extracted_text = text;
  if (!rest.length) {
    for (const key of ["source_file", "source_media", "source_files", "source_attachment_ids", "source_media_types",
      "source_unread_files", "source_pdf_coverage"]) delete payload[key];
  } else if (index >= 0) {
    for (const key of ["source_files", "source_attachment_ids", "source_media_types"])
      if (Array.isArray(payload[key]) && payload[key].length === names.length)
        payload[key] = payload[key].filter((_: unknown, i: number) => i !== index);
    const first = names.find((_, i) => i !== index) ?? rest[0].name;
    const saved = rest.find(item => item.name === first) ?? rest[0];
    payload.source_file = first;
    payload.source_media = mediaKind({ uri: "", name: saved.name, mimeType: saved.mime });
    const moved = (i: number) => i > index ? i - 1 : i;
    if (unread.length) payload.source_unread_files = unread.filter(i => i !== index).map(moved);
    if (Array.isArray(payload.source_pdf_coverage)) payload.source_pdf_coverage = payload.source_pdf_coverage
      .filter(row => row?.index !== index).map(row => ({ ...row, index: moved(row?.index) }));
  }
  // The name of a file that is gone must not surface as the words of the note.
  if (note.title?.trim() === file.name.trim()) payload.title = titleFromText(String(payload.body || "")) ||
    String(payload.source_file || "") || titleFromText(String(payload.extracted_text || "")) || "Без названия";
  return { payload, text: !current.trim() || unread.includes(index) ? "none" : text === undefined ? "kept" : "removed" };
}
