import { STANDARD_COLLECTIONS_SQL } from "../local-memory/sections";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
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

/** Metadata only, no inference and no image bytes: every open photo is counted,
 * whatever the size of the library. A saved original is never rewritten in
 * place, and the search itself checks the source version of each match. */
export async function photoSearchReadiness83(profile: string, signal?: AbortSignal): Promise<PhotoReadiness> {
  guard(signal);
  const model = await readyNativeVisionModel83();
  guard(signal);
  if (!model) return {state:"model_missing", total:0, ready:0};
  const found = await withLocalMemoryDatabase(profile, async db => {
    const [row] = await db.getAllAsync<{total:number; ready:number}>(
      `SELECT count(*) AS total, count(v.attachment_id) AS ready
       FROM memory_attachments a
       JOIN memory_entities e ON e.id=a.entity_id
       JOIN memory_collections c ON c.id=e.collection_id
       LEFT JOIN memory_attachment_vectors v ON v.attachment_id=a.id AND v.model=?
       WHERE ${PHOTO_INDEX_SCOPE83}`, [model.modelSpace]);
    return {total:row.total, ready:row.ready};
  });
  guard(signal);
  const latest = await readyNativeVisionModel83();
  guard(signal);
  if (latest?.modelSpace !== model.modelSpace) throw new Error("vision_model_changed");
  const {total, ready} = found;
  return {...found, state: !total ? "empty" : !ready ? "unprepared" : ready < total ? "partial" : "ready"};
}
