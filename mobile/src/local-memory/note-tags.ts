/** Compatibility for merging notes from older encrypted profiles only. */
export const MAX_NOTE_TAGS = 12;
export const MAX_NOTE_TAG_LENGTH = 32;
const VALID_TAG = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;

function canonicalTag(raw: string): string {
  return raw.trim().replace(/^#/, "").normalize("NFC").toLocaleLowerCase("ru-RU");
}

/** Decode the original stored representation during a merge. */
function checkedNoteTags(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_NOTE_TAGS ||
      value.some(x => typeof x !== "string" || !x || x.length > MAX_NOTE_TAG_LENGTH + 1))
    throw new Error("Неверные теги заметки.");
  const normalized = value.map(x => canonicalTag(x as string));
  if (normalized.some(t => !t || t.length > MAX_NOTE_TAG_LENGTH || !VALID_TAG.test(t)))
    throw new Error("Неверные теги заметки.");
  return [...new Set(normalized)].sort();
}

/** Malformed legacy/user-restored data must never be fed into FTS. */
export function noteTagsFromPayload(value: unknown): string[] {
  try { return checkedNoteTags(value); }
  catch { return []; }
}
