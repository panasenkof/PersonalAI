/** The assistant's only memory-writing tool: it proposes one record, which is
 * saved only after the user confirms it. Pure: no storage imports. */
import { SECTIONS, sectionBySlug, collectionPath } from "../local-memory/sections";
import { MAX_NOTE_BODY_CHARS } from "../local-memory/note-limits";
import { isMemoryKind, normalizeAlias } from "../local-memory/search-index";
import type { MemoryKind } from "../local-memory/search-index";
import type { CollectionRecord } from "../local-memory/types";

/** Only restored chat drafts may carry old placement metadata. */
export type NoteProposal = {
  title: string; body: string; section?: string; newSection?: string;
  kind?: ProposableKind; person?: string; date?: string;
  /** What the person was called in the chat, when `person` is their recorded name. */
  personAlias?: string;
  /** The hidden title may no longer match the text the owner edited. */
  titleCheck?: true;
  /** The model or the owner marked the note as private. */
  private?: true;
};
/** Section metadata for separately authorized organization. */
export type MemorySection = { slug: string; name: string; path?: string; hint?: string; own?: boolean };

/** «Документ» is never proposed: documents are entered by the user only. */
export const PROPOSABLE_KINDS = ["fact", "person", "event", "preference", "note"] as const;
export type ProposableKind = typeof PROPOSABLE_KINDS[number];
export const KIND_NAMES: Record<MemoryKind, string> = {
  fact: "Факт", person: "Человек", event: "Событие", preference: "Предпочтение", document: "Документ", note: "Заметка",
};
export const FACT_TOOL_NAME = "draft_memory_fact";
/** Never silently trim a proposed note. */
export { MAX_NOTE_BODY_CHARS };
export const FACT_TOOL_DESCRIPTION = "Создать редактируемый черновик одной заметки или записи в памяти. " +
  "Для просьб сохранить, записать или запомнить, когда записи об этом ещё нет. Один материал — одна заметка, разделяй только по явной просьбе. " +
  "Готовый текст копируй через copyFrom, не переписывай в body. Запись сохраняется после подтверждения пользователя.";

/** Built-in sections without «Документы»: used before the user's list is known. */
export const DEFAULT_SECTIONS: MemorySection[] = SECTIONS.filter(s => s.slug !== "documents")
  .map(s => ({ slug: s.slug, name: s.name, hint: s.hint }));
/** Sections a manual classification may use: built-in and the user's own, ordinary or
 * personal, but never «Документы» and never secret or unclassified ones. */
export function proposableSections(collections: CollectionRecord[]): MemorySection[] {
  const byId = new Map(collections.map(c => [c.id,c]));
  const permitted = (c: CollectionRecord) => {
    const seen = new Set<string>();
    let parent: CollectionRecord | undefined = c;
    while (parent && !seen.has(parent.id)) {
      if (parent.slug === "documents" || parent.sensitivity === "secret" ||
          parent.sensitivity === "unclassified") return false;
      seen.add(parent.id);
      parent = parent.parent_id ? byId.get(parent.parent_id) : undefined;
    }
    return !parent;
  };
  return collections.filter(c => permitted(c) && (c.sensitivity === "standard" || c.sensitivity === "sensitive"))
    .map(c => {
      const builtin = sectionBySlug(c.slug);
      return { slug: c.slug, name: c.name.slice(0, 60), path: collectionPath(c, collections), ...(builtin ? { hint: builtin.hint } : { own: true, ...(c.description ? { hint: c.description.slice(0, 120) } : {}) }) };
    });
}

/** Ordinary drafts contain the substance of the note, never a storage destination. */
export const FACT_TOOL_PARAMETERS = {
  type: "object",
  properties: {
      title: { type: "string", description: "Коротко, о чём запись. Пользователь его не видит" },
      body: { type: "string", description: "Содержание записи, составленное тобой, или короткая подпись пользователя. Текст должен быть понятен без title. При копировании — пустая строка" },
      copyFrom: { type: ["string", "null"], description: "Чтобы сохранить готовый текст пользователя без изменений: первые 3–10 слов нужного фрагмента дословно, без самой просьбы. Приложение скопирует оригинал из сообщения или текстового вложения. Иначе null" },
      copyTo: { type: ["string", "null"], description: "Последние 3–10 слов копируемого фрагмента дословно. null — до конца сообщения или файла" },
      kind: { type: "string", enum: PROPOSABLE_KINDS, description: "fact — факт о пользователе; person — запись о человеке; event — событие или дата; preference — что нравится или как отвечать; note — остальное" },
      person: { type: ["string", "null"], description: "Имя человека, о котором факт, если он не о самом пользователе; иначе null. Если этот человек уже записан в памяти под другим именем, передай имя из памяти" },
      personAlias: { type: ["string", "null"], description: "Как человека назвали в разговоре, если в памяти он записан иначе: person — «Александр», personAlias — «Санёк». Решай по памяти и разговору. Иначе null" },
      private: { type: "boolean", description: "true — личная запись: ты больше не найдёшь и не прочитаешь её, даже когда пользователь о ней спросит, её файлы читает только телефон. Реши сам: true, если пользователь просит скрыть запись или раскрытие её содержания может ему навредить, иначе false. Перед сохранением он видит отметку и может её изменить" },
      date: { type: ["string", "null"], description: "Дата события в виде ГГГГ-ММ-ДД, если она есть; иначе null" },
  },
  required: ["title", "body", "copyFrom", "copyTo", "kind", "person", "personAlias", "date", "private"], additionalProperties: false,
};

export const validDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().startsWith(value);
const text = (value: unknown, cap: number) => typeof value === "string" ? value.slice(0, cap).trim() : "";
function optional(args: Record<string, unknown>) {
  const name = (value: unknown) => {
    const found = text(value, 80).replace(/\s+/g, " ");
    return found.toLowerCase() === "null" ? "" : found;
  };
  const person = name(args.person), alias = name(args.personAlias);
  return {
    ...(isMemoryKind(args.kind) && (PROPOSABLE_KINDS as readonly string[]).includes(args.kind) ? { kind: args.kind as ProposableKind } : {}),
    ...(person ? { person } : {}),
    ...(person && alias && normalizeAlias(alias) !== normalizeAlias(person) ? { personAlias: alias } : {}),
    ...(validDate(args.date) ? { date: args.date } : {}),
    ...(args.private === true ? { private: true as const } : {}),
  };
}

/** Arguments of `draft_memory_fact` (or the older `draft_local_note`) from a
 * model; anything unexpected is dropped, never trusted. «Документы» are never
 * a target, even if a model names them. */
export function factProposal(args: Record<string, unknown>): NoteProposal {
  const title = text(args.title, 160);
  const body = typeof args.body === "string" ? args.body.trim() : "";
  if (body.length > MAX_NOTE_BODY_CHARS) throw new Error("note_body_too_long");
  if (!title && !body) throw new Error("empty_note");
  return { title, body, ...optional(args) };
}

/** Two matches suffice to reject an ambiguous boundary. A lookahead also
 * catches overlapping quotes. Only whitespace can vary, never punctuation. */
function places(source: string, quote: string, minEnd = 0) {
  const words = quote.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const found: { start: number; end: number }[] = [];
  for (const match of source.matchAll(new RegExp("(?=(" + words.join("\\s+") + "))", "gu"))) {
    const end = match.index + match[1].length;
    if (end < minEnd) continue;
    found.push({ start: match.index, end });
    if (found.length === 2) break;
  }
  return found;
}

/** A quoted title can occur in the request and in several files. Resolve
 * both boundaries in one source and never use order to break a tie. */
export function copiedBody(args: Record<string, unknown>, sources: readonly string[]):
  { body: string } | { error: string; hint: string } | undefined {
  const { copyFrom, copyTo } = args;
  const missingStart = { error: "copy_start_not_found", hint: "Укажи в copyFrom первые слова фрагмента точно как в сообщении пользователя." };
  const missingEnd = { error: "copy_end_not_found", hint: "Укажи в copyTo последние слова фрагмента точно как в исходном тексте или null, если нужен текст до конца." };
  if (typeof copyFrom !== "string" || !copyFrom.trim())
    return (copyFrom == null || typeof copyFrom === "string") && (copyTo == null || copyTo === "") ? undefined : missingStart;
  if (copyTo != null && typeof copyTo !== "string") return missingEnd;
  if (typeof args.body === "string" && args.body.trim())
    return { error: "body_and_copy", hint: "Заполни что-то одно: copyFrom для копирования или body для своего текста." };
  let sawStart = false;
  let body: string | undefined;
  for (const source of sources) {
    const starts = places(source, copyFrom);
    if (!starts.length) continue;
    sawStart = true;
    const ends = copyTo?.trim() ? places(source, copyTo, starts[0].end) : undefined;
    if (ends && !ends.length) continue;
    if (body !== undefined || starts.length > 1) return { error: "copy_start_not_unique", hint: "Эти слова встречаются несколько раз. Укажи больше слов в copyFrom или уточни конец в copyTo." };
    if (ends && ends.length > 1) return { error: "copy_end_not_unique", hint: "Эти слова встречаются несколько раз. Укажи в copyTo больше слов подряд." };
    body = source.slice(starts[0].start, ends?.[0].end).trim();
  }
  return body !== undefined ? { body } : sawStart ? missingEnd : missingStart;
}

/** Keep legacy destinations local. Unknown ones require protected storage. */
export function restoredProposal(value: Record<string, unknown>): Omit<NoteProposal, "title" | "body"> {
  const section = typeof value.section === "string" && /^[a-z0-9-]{1,80}$/.test(value.section) ? value.section : undefined;
  const newSection = text(value.newSection, 2048) || (!section ? text(value.section, 80) : "");
  return { ...(section ? { section } : {}), ...(newSection ? { newSection } : {}), ...optional(value) };
}
