import type { SQLiteDatabase } from "expo-sqlite";
import { withUnlockedTransaction } from "./transaction";
import type { NoteSelection } from "./note-actions";

type ReadSql = Pick<SQLiteDatabase, "execAsync" | "getAllAsync" | "getFirstAsync">;
/** "trash" takes only trashed notes; "all" takes every record in any status. */
export type PurgeScope = "trash" | "all";
const confirmedBy = "SELECT 1 FROM memory_relation_evidence w JOIN memory_entities e ON e.id=w.evidence_entity_id " +
  "WHERE w.relation_id=r.id AND w.state='confirmed' AND ";
export type PurgeSnapshot = {
  /** Never expose record bodies, titles, file names or source quotes in this inventory. */
  items: NoteSelection[];
  originalCount: number;
  affectedRelationCount: number;
};

/** One frozen set of IDs and CAS versions; no OFFSET pagination against a
 * changing trash and no accidental inclusion of other domains/profiles. */
export async function readPurgeSnapshot(db: ReadSql, scope: PurgeScope): Promise<PurgeSnapshot> {
  let snapshot: PurgeSnapshot | null = null;
  const scoped = scope === "all" ? "1=1" : "e.domain='notes' AND e.record_status='trashed'";
  await withUnlockedTransaction(db, async tx => {
    const items = await tx.getAllAsync<NoteSelection>(
      "SELECT e.id,e.record_version FROM memory_entities e WHERE " + scoped + " ORDER BY e.created_at,e.id");
    const files = await tx.getFirstAsync<{ total: number }>(
      "SELECT COUNT(*) AS total FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id WHERE " + scoped);
    // Exactly what purgeNotes removes: links of these records, and links between
    // surviving records that lose their only confirmation.
    const relations = await tx.getFirstAsync<{ total: number }>(
      "SELECT COUNT(*) AS total FROM memory_relations r WHERE EXISTS (SELECT 1 FROM memory_entities e " +
      "WHERE e.id IN (r.source_entity_id,r.target_entity_id) AND (" + scoped + ")) OR (" +
      "EXISTS (" + confirmedBy + "(" + scoped + ")) AND NOT EXISTS (" + confirmedBy + "NOT (" + scoped + ")))");
    snapshot = {
      items: items.map(row => ({ id: row.id, record_version: row.record_version })),
      originalCount: files?.total ?? 0,
      affectedRelationCount: relations?.total ?? 0,
    };
  });
  if (!snapshot) throw new Error("trash_preview_missing");
  return snapshot;
}

/** The canonical purgeNotes writer is capped at 100 per transaction.
 * Every chunk is drawn exclusively from the user's confirmed snapshot;
 * do not issue fresh searches or OFFSET while deleting. */
export function trashPurgeBatches(items: readonly NoteSelection[]): NoteSelection[][] {
  if (new Set(items.map(item => item.id)).size !== items.length ||
      items.some(item => typeof item.id !== "string" || !item.id ||
        !Number.isSafeInteger(item.record_version) || item.record_version < 1))
    throw new Error("trash_preview_invalid");
  const batches: NoteSelection[][] = [];
  for (let offset = 0; offset < items.length; offset += 100) {
    batches.push(items.slice(offset, offset + 100).map(item => ({ ...item })));
  }
  return batches;
}

export function trashPurgeCountLabel(n: number): string {
  const mod100 = n % 100, mod10 = n % 10;
  return n + " " + (mod100 >= 11 && mod100 <= 14 ? "записей" :
    mod10 === 1 ? "запись" : mod10 >= 2 && mod10 <= 4 ? "записи" : "записей");
}

/** A one-way runner: never searches for new items, never auto-retries a failed
 * transaction. The UI must take a NEW reviewed snapshot after interruption. */
export async function purgeConfirmedTrash(
  items: readonly NoteSelection[],
  writer: (batch: NoteSelection[]) => Promise<void>,
  stillAllowed: () => boolean,
  onProgress?: (count: number) => void,
): Promise<{ total: number; confirmed: number; error: unknown | null }> {
  const batches = trashPurgeBatches(items);
  let confirmed = 0;
  try {
    for (const batch of batches) {
      if (!stillAllowed()) throw new Error("trash_purge_session_changed");
      await writer(batch);
      confirmed += batch.length;
      onProgress?.(confirmed);
    }
    return { total: items.length, confirmed, error: null };
  } catch (error) {
    // An interrupted call might have committed just before the bridge failed:
    // do not claim the current batch succeeded or retry it without inspection.
    return { total: items.length, confirmed, error };
  }
}
