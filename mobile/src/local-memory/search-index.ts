/** Derived search data of a record: its text split into chunks and one row per
 * chunk in `memory_search_fts`. It is always rebuilt from the record, its names
 * and index words, in the same transaction as the change, so search never
 * shows a stale version. Backups carry the records; the index is rebuilt. */
import { allowedPassages, restrictedPassages } from "./passage-use";
import type * as SQLite from "expo-sqlite";
import { contentHash, foldText } from "./query";
import { CURRENT_MODEL_TERMS } from "./enrichment-policy";
import { markEntityVectorsDirty } from "./vector-jobs";

type SQL = Pick<SQLite.SQLiteDatabase, "getAllAsync" | "getFirstAsync" | "runAsync">;
type Row = Record<string, unknown>;
// Pre-v20 enrichment flattened suggestions and labels into one inseparable
// model:auto source. Do not mask user terms or schedule a new provider call.
export const LEGACY_MIXED_TERMS = `(COALESCE(json_array_length(e.payload_json,'$.model_search.tags'),0)>0
  OR COALESCE(json_extract(e.payload_json,'$.model_search.tagOverride'),0)=1)`;

export const MEMORY_KINDS = ["fact", "person", "event", "preference", "document", "note"] as const;
export type MemoryKind = typeof MEMORY_KINDS[number];
export const isMemoryKind = (value: unknown): value is MemoryKind =>
  typeof value === "string" && (MEMORY_KINDS as readonly string[]).includes(value);

/** A new record's type when none is given, from its section. */
export function defaultKind(sectionSlug: string | null | undefined): MemoryKind {
  switch (sectionSlug) {
    case "people": return "person";
    case "dates": return "event";
    case "preferences": return "preference";
    case "documents": return "document";
    case "about": return "fact";
    default: return "note";
  }
}

/** About a screen of text: big enough to keep a thought whole, small enough
 * that five chunks fit in the model's context. */
export const CHUNK_LIMIT = 700;

/** Paragraphs are kept together up to the limit; a longer paragraph is split
 * at sentence ends, and only a sentence longer than the limit is cut. */
export function chunkText(text: string, limit = CHUNK_LIMIT): string[] {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const pieces: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= limit) { pieces.push(paragraph); continue; }
    for (const sentence of paragraph.match(/[^.!?…]+(?:[.!?…]+|$)\s*/g) || [paragraph]) {
      for (let i = 0; i < sentence.length; i += limit) pieces.push(sentence.slice(i, i + limit).trim());
    }
  }
  const chunks: string[] = [];
  for (const piece of pieces.filter(Boolean)) {
    const last = chunks.length - 1;
    if (last >= 0 && chunks[last].length + piece.length + 2 <= limit) chunks[last] += "\n\n" + piece;
    else chunks.push(piece);
  }
  return chunks;
}

/** «  Маша  Петрова » → «маша петрова»; «ё» counts as «е». */
export const normalizeAlias = (alias: string): string =>
  foldText(alias.normalize("NFC")).toLowerCase().replace(/\s+/g, " ").trim();

const chunkId = (entityId: string, ord: number) => entityId + ":" + ord;

/** Keep the same UTF-16 projection for search, reading and historical links.
 * The generated URL suffix identifies a source, never its contents. */
export function memoryTextParts(payload: Record<string, unknown>) {
  if(restrictedPassages(payload))return {fields:[],text:""};
  const fields = [payload.body, payload.extracted_text]
    .filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
  const content = fields.join("\n\n");
  const source = typeof payload.source_url === "string" ? "Источник: " + payload.source_url : "";
  return { fields, text: source ? (content ? content + "\n\n" + source : source) : content };
}

export function memoryText(payload: Record<string, unknown>): string {
  return memoryTextParts(payload).text;
}

/** Explicit allowlist: never index an arbitrary payload JSON or diagnostic
 * metadata into human/agent search. Source file labels are user-owned data. */
export function searchableStructuredText(payload: Record<string, unknown>): string {
  if(restrictedPassages(payload))return "";
  const allowed = ["city", "date", "location", "source_file", "source_files"] as const;
  const structured = allowed.flatMap(key => {
    const value = payload[key];
    const parts = typeof value === "string" ? [value] :
      Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : [];
    return parts.filter(s => s.trim()).slice(0, 20).map(s => s.slice(0, 240));
  });
  return structured.join("\n");
}

/** Rebuilds the chunks and search rows of one record. Vectors of chunks whose
 * text changed are dropped (memory_vectors cascades) and rebuilt later. */
export async function indexEntity(db: SQL, entityId: string, timestamp = new Date().toISOString()): Promise<void> {
  const entity = await db.getFirstAsync<Row>("SELECT title, payload_json, record_version FROM memory_entities WHERE id=?", [entityId]);
  await db.runAsync("DELETE FROM memory_search_fts WHERE entity_id=?", [entityId]);
  if (!entity) { await db.runAsync("DELETE FROM memory_chunks WHERE entity_id=?", [entityId]); return; }
  let payload:Record<string,unknown>;
  try { payload=JSON.parse(String(entity.payload_json)); }
  catch { payload={persai_passage_use:null}; }
  const restricted=restrictedPassages(payload);
  const view=restricted ? await allowedPassages(db,entityId,Number(entity.record_version),payload) : payload;
  let body=view ? [memoryText(view),searchableStructuredText(view)].filter(Boolean).join("\n") : "";
  // Drop old chunks and their vectors irrespective of a derived content hash.
  if(restricted)await db.runAsync("DELETE FROM memory_chunks WHERE entity_id=?",[entityId]);
  // Only public/inherited observations enter the parent note's index; secret
  // observation text must never leak through a standard note's cloud scope.
  const observations = restricted ? [] : await db.getAllAsync<Row>(
    "SELECT payload_json FROM memory_observations WHERE entity_id=? AND sensitivity IN ('standard','inherit') ORDER BY occurred_at,id",
    [entityId]);
  const observationText = observations.flatMap(row => {
    try {
      const p = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
      return [p.text, p.body].filter((v): v is string => typeof v === "string").map(v => v.slice(0, 4000));
    } catch { return []; }
  }).join("\n");
  const files = restricted ? [] : await db.getAllAsync<Row>("SELECT name FROM memory_attachments WHERE entity_id=? ORDER BY created_at,id", [entityId]);
  body = [body, observationText, ...files.map(f => String(f.name).slice(0, 240))].filter(Boolean).join("\n");
  const title = restricted ? "" : foldText(String(entity.title ?? ""));
  const texts = chunkText(body);
  if (!texts.length) texts.push("");
  const old = new Map((await db.getAllAsync<Row>("SELECT id, content_hash FROM memory_chunks WHERE entity_id=?", [entityId]))
    .map(r => [String(r.id), String(r.content_hash)]));
  for (const [ord, text] of texts.entries()) {
    const id = chunkId(entityId, ord), hash = contentHash(text);
    if (old.get(id) !== hash) {
      if (old.has(id)) await db.runAsync("DELETE FROM memory_chunks WHERE id=?", [id]);
      await db.runAsync("INSERT INTO memory_chunks(id,entity_id,ord,text,content_hash,created_at) VALUES (?,?,?,?,?,?)",
        [id, entityId, ord, text, hash, timestamp]);
    }
    old.delete(id);
  }
  for (const id of old.keys()) await db.runAsync("DELETE FROM memory_chunks WHERE id=?", [id]);
  const terms = restricted ? "" : (await db.getAllAsync<Row>(
    `SELECT t.terms FROM memory_index_terms t JOIN memory_entities e ON e.id=t.entity_id
     JOIN memory_collections c ON c.id=e.collection_id
     WHERE t.entity_id=? AND (t.source NOT LIKE 'model:%' OR (${CURRENT_MODEL_TERMS}
       AND NOT (t.source='model:auto' AND ${LEGACY_MIXED_TERMS}))) ORDER BY t.source`, [entityId]))
    .map(r => String(r.terms)).join(" ");
  const aliases = restricted ? "" : (await db.getAllAsync<Row>("SELECT alias FROM memory_aliases WHERE entity_id=? ORDER BY normalized", [entityId]))
    .map(r => String(r.alias)).join("; ");
  for (const [ord, text] of texts.entries()) {
    await db.runAsync("INSERT INTO memory_search_fts(entity_id,chunk_id,title,body,terms,aliases) VALUES (?,?,?,?,?,?)",
      [entityId, chunkId(entityId, ord), title, foldText(text), foldText(terms), foldText(aliases)]);
  }
  // Durable invalidation is committed atomically with the original's FTS.
  await markEntityVectorsDirty(db, entityId, timestamp);
}

/** Indexes every record: the v3 upgrade and a restored backup. */
export async function reindexAll(db: SQL): Promise<number> {
  const rows = await db.getAllAsync<Row>("SELECT id FROM memory_entities ORDER BY created_at, id");
  const timestamp = new Date().toISOString();
  for (const row of rows) await indexEntity(db, String(row.id), timestamp);
  return rows.length;
}
