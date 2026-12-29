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

export type PhotoReadiness = {
  state: "model_missing" | "empty" | "unprepared" | "partial" | "ready";
  /** Open photos in memory and how many of them the search can compare. */
  total: number; ready: number;
};
/** How many source versions are re-derived here. Saved originals are never
 * rewritten in place, and the search checks the version of every match itself. */
const VERSION_CHECKS = 4;

/** Metadata only, no inference and no image bytes: every open photo is counted,
 * whatever the size of the library. */
export async function photoSearchReadiness83(profile: string, signal?: AbortSignal): Promise<PhotoReadiness> {
  guard(signal);
  const model = await readyNativeVisionModel83();
  guard(signal);
  if (!model) return {state:"model_missing", total:0, ready:0};
  const found = await withLocalMemoryDatabase(profile, async db => {
    const rows = await db.getAllAsync<{attachmentId:string; indexedVersion:string|null}>(
      `SELECT a.id AS attachmentId, v.source_version AS indexedVersion
       FROM memory_attachments a
       JOIN memory_entities e ON e.id=a.entity_id
       JOIN memory_collections c ON c.id=e.collection_id
       LEFT JOIN memory_attachment_vectors v ON v.attachment_id=a.id AND v.model=?
       WHERE ${PHOTO_INDEX_SCOPE83}
       ORDER BY a.id`, [model.modelSpace]);
    const indexed = rows.filter(row => row.indexedVersion);
    let ready = indexed.length;
    for (const row of indexed.slice(0, VERSION_CHECKS)) {
      guard(signal);
      if (row.indexedVersion !== await fingerprintExtractionSource(db, row.attachmentId)) ready--;
    }
    return {total:rows.length, ready};
  });
  guard(signal);
  const latest = await readyNativeVisionModel83();
  guard(signal);
  if (latest?.modelSpace !== model.modelSpace) throw new Error("vision_model_changed");
  const {total, ready} = found;
  return {...found, state: !total ? "empty" : !ready ? "unprepared" : ready < total ? "partial" : "ready"};
}
