import { CURRENT_MODEL_TERMS } from "../local-memory/enrichment-policy";

type Row = Record<string, unknown>;
/** Links that memory search may use for this record: confirmed ones and those the
 * background request made for the current text. */
export async function relationsOf(repo: object, id: string) {
  const db = (repo as { db: { getAllAsync: (sql: string, params: unknown[]) => Promise<Row[]> } }).db;
  const rows = await db.getAllAsync(
    `SELECT r.* FROM memory_relations r JOIN memory_entities e ON e.id=r.source_entity_id
     JOIN memory_collections c ON c.id=e.collection_id
     LEFT JOIN memory_index_terms t ON t.entity_id=e.id AND t.source='model:auto'
     WHERE (r.source_entity_id=? OR r.target_entity_id=?)
       AND (r.source_kind IS NULL OR r.source_kind<>'model:auto' OR
         (r.source_ref=CAST(e.record_version AS TEXT) AND ${CURRENT_MODEL_TERMS}))
     ORDER BY r.created_at, r.id`, [id, id]);
  return rows.map(({ source_entity_id, target_entity_id, kind }) => ({ source_entity_id, target_entity_id, kind }));
}
