import type { EntityRecord } from "../types";
import { MemoryAccessError, MemoryConflictError } from "../types";
import { now, uid, type SQL, type Row } from "./shared";

type EntityLookup = (id: string) => Promise<EntityRecord | null>;

/** The only link between records: who a note is about. The model names the
 * person, the draft or the background request writes it. */
export async function linkToPerson(db: SQL, noteId: string, personId: string, lookupEntity: EntityLookup): Promise<void> {
    if (noteId === personId) throw new Error("self_relation_not_allowed");
    if (!(await lookupEntity(noteId)) || (await lookupEntity(personId))?.kind !== "person")
      throw new MemoryAccessError("entity_not_found");
    const existing = await db.getFirstAsync<Row>(
      "SELECT id FROM memory_relations WHERE source_entity_id=? AND target_entity_id=? AND kind='about'",
      [noteId, personId],
    );
    if (existing) throw new MemoryConflictError("relation_exists");
    await db.runAsync(
      `INSERT INTO memory_relations
      (id,source_entity_id,target_entity_id,kind,source_kind,source_ref,created_at)
      VALUES (?,?,?,'about',NULL,NULL,?)`,
      [uid(), noteId, personId, now()],
    );
  }
