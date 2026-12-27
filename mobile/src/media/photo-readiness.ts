import { STANDARD_COLLECTIONS_SQL } from "../local-memory/sections";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { fingerprintExtractionSource } from "../local-memory/extractions";
import { readyNativeVisionModel83 } from "./vision-native-model";

const PHOTO_INDEX_SCOPE83 = `e.record_status='active' AND e.domain='notes'
          AND e.sensitivity IN ('standard','inherit') AND e.collection_id IN ${STANDARD_COLLECTIONS_SQL}
          AND a.mime IN ('image/jpeg','image/png','image/webp')`;
function guard(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("vision_index_cancelled");
  if (!localMemorySessionUnlocked()) throw new Error("application_locked");
}

/** Bounded metadata-only readiness. A larger library keeps coverage unknown. */
export async function photoSearchReadiness83(profile: string, signal?: AbortSignal, forRetry=false): Promise<
  "model_missing" | "empty" | "unprepared" | "partial" | "ready" | "unknown"
> {
  guard(signal);
  const model = await readyNativeVisionModel83();
  guard(signal);
  if (!model) return "model_missing";
  const state = await withLocalMemoryDatabase(profile, async db => {
    const rows = await db.getAllAsync<{attachmentId:string; indexedVersion:string|null}>(
      `SELECT a.id AS attachmentId, v.source_version AS indexedVersion
       FROM memory_attachments a
       JOIN memory_entities e ON e.id=a.entity_id
       JOIN memory_collections c ON c.id=e.collection_id
       LEFT JOIN memory_attachment_vectors v ON v.attachment_id=a.id AND v.model=?
       WHERE ${PHOTO_INDEX_SCOPE83}
       ORDER BY ${forRetry ? "(v.source_version IS NOT NULL) DESC, " : ""}a.id LIMIT 5`, [model.modelSpace]);
    if (!rows.length) return "empty" as const;
    // No inference, bytes, counts or full-library scan for a readiness message.
    if (rows.length > 4 && !forRetry) return "unknown" as const;
    let current = 0;
    for (const row of rows) {
      guard(signal);
      if (row.indexedVersion && row.indexedVersion === await fingerprintExtractionSource(db, row.attachmentId)) current++;
    }
    if (!current) return "unprepared" as const;
    if(rows.length>4)return "partial" as const;
    return current === rows.length ? "ready" as const : "partial" as const;
  });
  guard(signal);
  const latest = await readyNativeVisionModel83();
  guard(signal);
  if (latest?.modelSpace !== model.modelSpace) throw new Error("vision_model_changed");
  return state;
}
