import type { EntityRecord } from "./types";
import { MAX_NOTE_TITLE_CHARS } from "./note-limits";

/** The person edits one text. The title stays in memory for search, the model
 * and lists. These rules never read meaning: they compare stored strings only. */
type NoteParts = Pick<EntityRecord, "title" | "payload"> & { kind?: EntityRecord["kind"] };
export type NoteText = { text: string; /** The title was added as the first line. */ titleShown: boolean };

const plain = (s: string) => s.replace(/\s+/g, " ").trim();
const firstLine = (text: string) => text.split("\n").find(line => line.trim())?.trim() ?? "";
/** The title of a note whose text is all there is to name it by. */
export const titleFromText = (text: string) => firstLine(text).slice(0, 80).trim();

/** Names the app gave by itself: a file name or an old import caption. */
const generated = (note: NoteParts, title: string) => ["Фото без подписи", "Распознанный текст", "Снимок", "Полученные материалы", note.payload.source_file,
  ...(Array.isArray(note.payload.source_files) ? note.payload.source_files : [])].includes(title);

/** What the person sees and edits. A title nobody can keep up to date for them,
 * a person's name and the only words of a note are shown as its first line. */
export function noteText(note: NoteParts, modelKeepsTitle: boolean): NoteText {
  const body = typeof note.payload.body === "string" ? note.payload.body : "";
  const title = note.title?.trim() ?? "";
  if (!title || generated(note, title)) return { text: body, titleShown: false };
  const first = plain(firstLine(body)), name = plain(title);
  const present = note.kind === "person" ? first === name : first.startsWith(name);
  if (present || (note.kind !== "person" && modelKeepsTitle && body.trim())) return { text: body, titleShown: false };
  return { text: body ? title + "\n" + body : title, titleShown: true };
}

/** Title and body for an edited text. `check` asks the background request to
 * compare the kept title with the new text. */
export function splitNoteText(text: string, note: NoteParts, shown: NoteText, modelKeepsTitle: boolean):
  { title: string; body: string; check: boolean } {
  const old = note.title?.trim() ?? "";
  if (note.kind === "person") {
    const name = firstLine(text).slice(0, MAX_NOTE_TITLE_CHARS).trim();
    if (!shown.titleShown) return { title: name || old, body: text, check: false };
    const rest = text.trimStart(), end = rest.indexOf("\n");
    return { title: name, body: end < 0 ? "" : rest.slice(end + 1), check: false };
  }
  const file = note.payload.source_file;
  if (!text.trim()) return { title: typeof file === "string" && file ? file : old, body: text, check: false };
  const followsText = shown.titleShown || !old || generated(note, old) || !modelKeepsTitle ||
    plain(firstLine(shown.text)).startsWith(plain(old));
  if (followsText) return { title: titleFromText(text), body: text, check: false };
  return { title: old, body: text, check: true };
}
