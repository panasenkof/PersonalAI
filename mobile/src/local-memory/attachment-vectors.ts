import { STANDARD_COLLECTIONS_SQL } from "./sections";
/** #83.2 Derived *visual* embeddings share the EXISTING SQLCipher memory.
 * This is a storage adapter for the existing repository.searchMemory entrypoint,
 * not a parallel search engine, model runner or a second user-data database.
 * Actual source bytes are only opened by the existing attachments materializer.
 */
import type * as SQLite from "expo-sqlite";
import { withUnlockedTransaction } from "./transaction";
import { fingerprintExtractionSource } from "./extractions";
import { cosine, fromBlob, toBlob } from "./vectors";

type SQL = Pick<SQLite.SQLiteDatabase, "getFirstAsync" | "getAllAsync" | "runAsync" | "execAsync">;
export const IMAGE_VECTOR_DIM = 768;
const MODEL = /^eg2\|vision\|768\|sha256:[a-f0-9]{64}$/;
type ModelSpace = { model: string; values: Float32Array };
export type ImageVectorHit = {
  entityId: string; attachmentId: string; name: string; mime: string;
  size: number; recordVersion: number; similarity: number;
  /** When the photo was added to the note. */
  addedAt: string;
};
function validateSpace(input: ModelSpace): void {
  if (!MODEL.test(input.model) ||
      !(input.values instanceof Float32Array) ||
      input.values.length !== IMAGE_VECTOR_DIM ||
      !input.values.every(Number.isFinite)) throw new Error("invalid_vision_vector_space");
}
const legalImage = (mime: string) => /^image\/(jpeg|png|webp|heic|heif)$/.test(mime);

/** Called ONLY after native inference, with the unmodified model digest.
 * Write is compare-and-set against original's source-part manifest while
 * holding an encrypted transaction. Edits/deletes cannot race the write.
 */
export async function saveAttachmentImageVector(db: SQL, input: ModelSpace & {
  attachmentId: string; sourceVersion: string;
}): Promise<boolean> {
  validateSpace(input);
  if (!/^[a-f0-9]{64}$/.test(input.sourceVersion)) throw new Error("invalid_vision_source_version");
  let stored = false;
  await withUnlockedTransaction(db, async tx => {
    const row = await tx.getFirstAsync<{ mime: string; status: string; domain: string;
      sensitivity: string; collectionSensitivity: string }>(
      `SELECT a.mime,e.record_status AS status,e.domain,e.sensitivity,
              c.sensitivity AS collectionSensitivity
         FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id
         JOIN memory_collections c ON c.id=e.collection_id WHERE a.id=?`, [input.attachmentId]);
    // Match the source materializer and visual reader's standard-only ACL.
    // Never create new visual vectors for sensitive or secret notes.
    if (!row || !legalImage(row.mime) || row.status !== "active" ||
        row.domain !== "notes" || !["standard","inherit"].includes(row.sensitivity) ||
        row.collectionSensitivity !== "standard") return;
    const source = await fingerprintExtractionSource(tx, input.attachmentId);
    // Original might change after the model decoded it. Never stamp an old
    // embedding with the *new* source revision.
    if (source !== input.sourceVersion) return;
    await tx.runAsync(
      `INSERT OR REPLACE INTO memory_attachment_vectors
       (attachment_id,model,dim,vector,source_version,created_at) VALUES (?,?,?,?,?,?)`,
      [input.attachmentId,input.model,IMAGE_VECTOR_DIM,toBlob(input.values),source,new Date().toISOString()]);
    stored = true;
  });
  return stored;
}

/** Paged exhaustive candidate retrieval. No default similarity threshold: users of this
 * adapter can opt into a mode-specific provisional gate backed by device QA.
 * Filters are the SAME scope as searchMemory.
 * A stale image fingerprint or damaged byte/part manifest is never returned.
 * No image bytes or original path leave this adapter.
 */
export async function attachmentImageMatches(db: SQL, input: ModelSpace & {
  collectionIds?: string[]; sensitivities?: string[]; limit?: number;
  /** Provisional device-evaluated cosine gate for a specific query mode. */
  minSimilarity?: number;
}): Promise<ImageVectorHit[]> {
  validateSpace(input);
  if (input.minSimilarity !== undefined && (!Number.isFinite(input.minSimilarity) || input.minSimilarity < 0 || input.minSimilarity > 1))
    throw new Error("invalid_vision_min_similarity");
  if (input.collectionIds?.length === 0 || input.sensitivities?.length === 0) return [];
  const filters = ["e.domain='notes'", "e.record_status='active'",
    "e.sensitivity IN ('standard','inherit')", "e.collection_id IN "+STANDARD_COLLECTIONS_SQL,
    "a.mime IN ('image/jpeg','image/png','image/webp','image/heic','image/heif')",
    "v.model=?", "v.dim=?", "length(v.vector)=?"];
  const params: SQLite.SQLiteBindValue[] = [input.model,IMAGE_VECTOR_DIM,IMAGE_VECTOR_DIM*4];
  if (input.collectionIds) {
    filters.push("e.collection_id IN ("+input.collectionIds.map(()=>"?").join(",")+")");
    params.push(...input.collectionIds);
  }
  if (input.sensitivities) {
    filters.push("e.sensitivity IN ("+input.sensitivities.map(()=>"?").join(",")+")");
    params.push(...input.sensitivities);
  }
  // Keyset scan ALL authorized visual vectors, including images after ID 5,000.
  // Bound native SQLCipher row materialization and retain only ranked metadata,
  // never thousands of full 768-dimension vectors in JS at once.
  const PAGE_SIZE = 256;
  type Row = {
    entityId:string;attachmentId:string;name:string;mime:string;size:number;
    recordVersion:number;vector:Uint8Array;sourceVersion:string;addedAt:string;
  };
  const candidates: Array<{row:Omit<Row,"vector">;similarity:number}> = [];
  let afterId = "";
  while (true) {
    const rows = await db.getAllAsync<Row>(`SELECT e.id AS entityId,a.id AS attachmentId,a.name,a.mime,a.size,
         e.record_version AS recordVersion,v.vector,v.source_version AS sourceVersion,a.created_at AS addedAt
      FROM memory_attachment_vectors v JOIN memory_attachments a ON a.id=v.attachment_id
      JOIN memory_entities e ON e.id=a.entity_id
      JOIN memory_collections c ON c.id=e.collection_id
      WHERE ${filters.join(" AND ")} AND a.id>?
      ORDER BY a.id LIMIT ?`, [...params,afterId,PAGE_SIZE]);
    if (!rows.length) break;
    for (const row of rows) {
      const vector = fromBlob(row.vector);
      if (!vector || vector.length!==IMAGE_VECTOR_DIM || !vector.every(Number.isFinite)) continue;
      const similarity=cosine(input.values,vector);
      if (!Number.isFinite(similarity) ||
          (input.minSimilarity !== undefined && similarity < input.minSimilarity)) continue;
      const {vector: _vector, ...metadata} = row;
      candidates.push({row:metadata,similarity});
    }
    afterId=rows[rows.length-1].attachmentId;
    if (rows.length<PAGE_SIZE) break;
  }
  candidates.sort((a,b)=>b.similarity-a.similarity||a.row.attachmentId.localeCompare(b.row.attachmentId));
  const limit = Math.min(20,Math.max(1,Math.trunc(input.limit??8)));
  const out:ImageVectorHit[] = [];
  for (const {row,similarity} of candidates) {
    if (out.length>=limit) break;
    try {
      if (row.sourceVersion!==await fingerprintExtractionSource(db,row.attachmentId)) continue;
    } catch { continue; }
    out.push({entityId:row.entityId,attachmentId:row.attachmentId,name:row.name,
      mime:row.mime,size:row.size,recordVersion:Number(row.recordVersion),similarity,addedAt:row.addedAt});
  }
  return out;
}
