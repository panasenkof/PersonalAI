/** ARCH-6c: canonical entity, metadata and revision operations.
 * Original SQL/CAS/ACL checks and transaction boundaries; SQLCipher connection
 * provided by the same localMemoryRepository facade. No new writer or reader.
 */
import { changedUse, restrictedPassages, unrestrictedSQL, withdrawalReason, type PassageTarget, type WithdrawalReceipt } from "../passage-use";
import { STANDARD_COLLECTIONS_SQL } from "../sections";
import { withUnlockedTransaction } from "../transaction";
import { defaultKind, indexEntity, isMemoryKind, normalizeAlias } from "../search-index";
import type { MemoryKind } from "../search-index";
import { ftsPhrase } from "../query";
import { changeNotes } from "../note-actions";
import { observation } from "./observations";
import { clone, safeReason, validPayload } from "./record-core";
import { checkedTerms, replaceIndexTerms } from "./index-terms";
import { now, uid, TEXT, type SQL, type Row } from "./shared";
import { MemoryAccessError, MemoryConflictError, type CollectionRecord, type EntityRecord, type MemoryPage, type NewEntity, type RevisionRecord, type RecordSensitivity } from "../types";

export const entityFrom = (row: Row): EntityRecord => ({
  id: String(row.id), collection_id: String(row.collection_id),
  domain: String(row.domain), schema_version: String(row.schema_version),
  payload: JSON.parse(String(row.payload_json)), title: TEXT(row.title),
  record_status: row.record_status as EntityRecord["record_status"],
  sensitivity: row.sensitivity as RecordSensitivity, source_kind: TEXT(row.source_kind),
  source_ref: TEXT(row.source_ref), valid_from: TEXT(row.valid_from),
  valid_until: TEXT(row.valid_until), created_at: String(row.created_at),
  updated_at: String(row.updated_at), record_version: Number(row.record_version),
  kind: isMemoryKind(row.kind) ? row.kind : "note",
});
const page = <T>(items: T[], limit: number, offset: number): MemoryPage<T> => ({
  items: items.slice(0, limit), next_offset: items.length > limit ? offset + limit : null,
});
const bounds = (limit = 50, offset = 0): [number, number] => [
  Math.min(100, Math.max(1, Math.trunc(limit))), Math.max(0, Math.trunc(offset)),
];
function checkedKind(kind: unknown): MemoryKind {
  if (!isMemoryKind(kind)) throw new Error("invalid_memory_kind");
  return kind;
}
/** User-authored names and search words are durable card data, NOT a derived index.
 * Save them in the same SQLCipher transaction and revision as the edited record. */
export type NoteCardFields = { kind: MemoryKind; aliases: string[]; userTerms: string[] };
/** One validation contract for the card editor and standalone name writer. */
function prepareAliases(aliases: string[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const raw of aliases) {
    const alias = String(raw).replace(/\s+/g, " ").trim();
    if (!alias) continue;
    if (alias.length > 80) throw new Error("invalid_memory_alias");
    const normalized = normalizeAlias(alias);
    if (!names.has(normalized)) names.set(normalized, alias);
  }
  if (names.size > 20) throw new Error("too_many_memory_aliases");
  return names;
}
/** These are user-owned rows, never a disposable FTS or vector projection.
 * Call only from an unlocked transaction and rebuild FTS before committing. */
async function replaceAliases(tx: SQL, entityId: string, names: ReadonlyMap<string, string>): Promise<void> {
  await tx.runAsync("DELETE FROM memory_aliases WHERE entity_id=?", [entityId]);
  for (const [normalized, alias] of names) {
    await tx.runAsync("INSERT INTO memory_aliases(entity_id,alias,normalized) VALUES (?,?,?)", [entityId, alias, normalized]);
  }
}
function prepareNoteCard(fields: NoteCardFields) {
  return { kind: checkedKind(fields.kind), names: prepareAliases(fields.aliases), words: checkedTerms(fields.userTerms) };
}
async function writeNoteCardFields(db: SQL, entityId: string, fields: ReturnType<typeof prepareNoteCard>, timestamp: string) {
  await replaceAliases(db, entityId, fields.names);
  await replaceIndexTerms(db, entityId, fields.words, "user", timestamp);
}
export async function entity(db: SQL, id: string): Promise<EntityRecord | null> {
    const row = await db.getFirstAsync<Row>("SELECT * FROM memory_entities WHERE id = ?", [id]);
    return row ? entityFrom(row) : null;
  }

export async function entities(db: SQL, options: { collection_id?: string; domain?: string; kind?: MemoryKind; limit?: number; offset?: number } = {}): Promise<MemoryPage<EntityRecord>> {
    const [limit, offset] = bounds(options.limit, options.offset);
    const filters: string[] = [];
    const params: string[] = [];
    if (options.collection_id) { filters.push("collection_id = ?"); params.push(options.collection_id); }
    if (options.domain) { filters.push("domain = ?"); params.push(options.domain); }
    if (options.kind) { filters.push("kind = ?"); params.push(checkedKind(options.kind)); }
    const sql = `SELECT * FROM memory_entities${filters.length ? " WHERE " + filters.join(" AND ") : ""}
      ORDER BY created_at DESC, id LIMIT ? OFFSET ?`;
    const rows = await db.getAllAsync<Row>(sql, [...params, limit + 1, offset]);
    return page(rows.map(entityFrom), limit, offset);
  }

export async function createEntity(db: SQL, item: NewEntity, writeAttachment?: (tx: SQL, entityId: string) => Promise<void>, cardFields?: NoteCardFields): Promise<EntityRecord> {
    let saved!: EntityRecord;
    await withUnlockedTransaction(db, async tx => {
      saved = await insertEntity(tx, item, writeAttachment, cardFields);
    });
    return saved;
}

/** Shared insert for owners of an existing SQLCipher transaction. */
export async function insertEntity(tx: SQL, item: NewEntity, writeAttachment?: (tx: SQL, entityId: string) => Promise<void>, cardFields?: NoteCardFields, id = uid()): Promise<EntityRecord> {
    const card = cardFields ? prepareNoteCard(cardFields) : null;
    const collection = await tx.getFirstAsync<Row>(
      "SELECT id, slug FROM memory_collections WHERE id = ?", [item.collection_id],
    );
    if (!collection) throw new MemoryAccessError("collection_not_found");
    const kind = card?.kind ?? (item.kind === undefined ? defaultKind(TEXT(collection.slug)) : checkedKind(item.kind));
    const timestamp = now();
    const payload = clone(item.payload);
    const record: EntityRecord = {
      id, collection_id: item.collection_id, domain: item.domain,
      schema_version: item.schema_version ?? "1", payload,
      title: item.title ?? (typeof payload.title === "string" ? payload.title : null),
      record_status: "active", sensitivity: item.sensitivity ?? "inherit",
      source_kind: item.source_kind ?? null, source_ref: item.source_ref ?? null,
      valid_from: item.valid_from && Number.isFinite(Date.parse(item.valid_from)) ? item.valid_from : null, valid_until: null,
      created_at: timestamp, updated_at: timestamp, record_version: 1, kind,
    };
    await tx.runAsync(
      `INSERT INTO memory_entities(id, collection_id, domain, schema_version, title, payload_json,
        record_status, sensitivity, source_kind, source_ref, valid_from, valid_until,
        created_at, updated_at, record_version, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, record.collection_id, record.domain, record.schema_version, record.title,
        validPayload(payload), record.record_status, record.sensitivity,
        record.source_kind, record.source_ref, record.valid_from, null, timestamp, timestamp, 1, kind],
    );
    if (writeAttachment) await writeAttachment(tx, id);
    if (card) await writeNoteCardFields(tx, id, card, timestamp);
    await indexEntity(tx, id, timestamp);
    return record;
  }

export type NoteCorrection={id:string;version:number;collectionId:string} & (
  {startChar:number;endChar:number;original:string;replacement:string;left:string;right:string} |
  {undoRevision:string}
);
const correctionReason="Исправлен фрагмент заметки";

async function correctedBody(tx:SQL,before:EntityRecord,request:NoteCorrection):Promise<string>{
  const body=before.payload.body;
  if(typeof body!=="string" || before.collection_id!==request.collectionId)
    throw new MemoryConflictError("stale_memory_version");
  if("undoRevision" in request){
    const row=await tx.getFirstAsync<Row>(
      "SELECT before_json,after_json FROM memory_revisions WHERE id=? AND entity_id=? AND version=? "+
      "AND record_type='entity' AND actor_kind='user' AND reason=?",
      [request.undoRevision,before.id,before.record_version,correctionReason]);
    if(!row)throw new MemoryConflictError("stale_memory_version");
    const prior=JSON.parse(String(row.before_json)),after=JSON.parse(String(row.after_json));
    if(prior.id!==before.id || prior.record_version!==before.record_version-1 ||
       prior.collection_id!==before.collection_id || prior.sensitivity!==before.sensitivity ||
       prior.record_status!==before.record_status || typeof prior.payload?.body!=="string" ||
       after.id!==before.id || after.record_version!==before.record_version ||
       JSON.stringify(after.payload)!==JSON.stringify(before.payload) ||
       JSON.stringify({...prior.payload,body})!==JSON.stringify(before.payload))
      throw new MemoryConflictError("stale_memory_version");
    return prior.payload.body;
  }
  const {startChar:start,endChar:end,original,replacement,left,right}=request;
  if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<=start || end>body.length ||
     typeof replacement!=="string" || !replacement.trim() || replacement===original ||
     /[\ud800-\udfff]/u.test(replacement) || /[\udc00-\udfff]/.test(body.charAt(start)) ||
     /[\ud800-\udbff]/.test(body.charAt(end-1)) || body.slice(start,end)!==original ||
     body.slice(Math.max(0,start-24),start)!==left || body.slice(end,end+24)!==right)
    throw new MemoryConflictError("invalid_note_passage");
  return body.slice(0,start)+replacement+body.slice(end);
}

/** Only a locally reviewed body passage. Never update access, aliases or an extraction. */
export async function correctNote(db:SQL,request:NoteCorrection,active:()=>boolean,current?:()=>Promise<boolean>){
  const change={...request};
  const fields="undoRevision" in change?["undoRevision"]:["startChar","endChar","original","replacement","left","right"];
  const allowed=["id","version","collectionId",...fields];
  if(!change.id || !change.collectionId || !Number.isSafeInteger(change.version) ||
     Object.keys(change).length!==allowed.length || Object.keys(change).some(k=>!allowed.includes(k)))
    throw new MemoryConflictError("invalid_note_passage");
  const revisionId=uid();
  const entity=await commitRevision(db,change.id,change.version,
    "undoRevision" in change?"Отменено исправление фрагмента":correctionReason,
    {change,active,current,revisionId});
  return {...entity,revisionId};
}

export async function reviseEntity(db: SQL, id: string, expectedVersion: number, payload: Record<string, unknown>, reason: string, collectionId?: string, allowAgent = false, writeAttachment?: (tx: SQL, entityId: string) => Promise<void>, cardFields?: NoteCardFields,
    guard?:{active:()=>boolean;current?:()=>Promise<boolean>}): Promise<EntityRecord> {
    return commitRevision(db,id,expectedVersion,reason,{payload,collectionId,allowAgent,writeAttachment,cardFields,
      active:guard?.active,current:guard?.current});
}

/** One SQLCipher transaction owns all participants, including revisions and
 * both FTS and chunk invalidation. The receipt contains no text. */
export async function changePassageUse(db:SQL,request:{targets:readonly PassageTarget[]}|{receipt:WithdrawalReceipt},active:()=>boolean){
  const undo="receipt" in request;
  const decisionId=undo?request.receipt.decisionId:uid();
  const records=undo?request.receipt.records:request.targets;
  if(!Array.isArray(records) || !records.length || records.length>24 ||
     new Set(records.map(r=>r.id)).size!==records.length ||
     records.some(r=>typeof r.id!=="string" || !r.id || typeof r.collectionId!=="string" || !r.collectionId ||
       !Number.isSafeInteger(r.version) || Object.keys(r).length!==(undo?3:4) ||
       (undo?"spans" in r:!("spans" in r) || !Array.isArray(r.spans))))
    throw new MemoryConflictError("invalid_note_passage");
  const pending=records.map((r,index)=>({id:r.id,collectionId:r.collectionId,version:r.version,
    spans:undo?undefined:request.targets[index].spans.map(s=>({...s}))}));
  const receipt:WithdrawalReceipt={decisionId,records:[]};
  await withUnlockedTransaction(db,async tx=>{
    for(const record of pending){
      const result=await commitRevision(tx,record.id,record.version,undo?"Отменён отзыв фрагментов":withdrawalReason,
        {active,usage:(db,before)=>changedUse(db,before,record,decisionId,pending.length,record.spans)});
      receipt.records.push({id:result.id,collectionId:result.collection_id,version:result.record_version});
    }
    if(!active())throw new MemoryAccessError("correction_cancelled");
  });
  return receipt;
}

async function commitRevision(db:SQL,id:string,expectedVersion:number,reason:string,input:
  {usage:(tx:SQL,before:EntityRecord)=>Promise<Record<string,unknown>>;active:()=>boolean;current?:never} |
  {change:NoteCorrection;active:()=>boolean;current?:()=>Promise<boolean>;revisionId:string} |
  {payload:Record<string,unknown>;collectionId?:string;allowAgent:boolean;active?:()=>boolean;current?:()=>Promise<boolean>;
    writeAttachment?:(tx:SQL,entityId:string)=>Promise<void>;cardFields?:NoteCardFields}):Promise<EntityRecord>{
    const {collectionId,allowAgent,writeAttachment,cardFields}="payload" in input?input:
      {collectionId:undefined,allowAgent:false,writeAttachment:undefined,cardFields:undefined};
    safeReason(reason);
    const card = cardFields ? prepareNoteCard(cardFields) : null;
    if (expectedVersion < 1) throw new Error("invalid_expected_version");
    const review="change" in input?input:undefined;
    const snapshot="payload" in input?validPayload(input.payload):undefined;
    const available=()=>{if(input.active && !input.active())throw new MemoryAccessError("correction_cancelled");};
    const usage="usage" in input?input.usage:undefined;
    const scope=review || usage?" AND domain='notes' AND record_status='active' "+
      "AND sensitivity IN ('inherit','standard') AND collection_id IN "+STANDARD_COLLECTIONS_SQL:"";
    let updated: EntityRecord | null = null;
    const apply=async(tx:SQL)=>{
      available();
      if(input.current && !await input.current())throw new MemoryConflictError("stale_memory_version");
      const row = await tx.getFirstAsync<Row>("SELECT * FROM memory_entities WHERE id=?"+scope, [id]);
      if (!row) throw new MemoryAccessError("entity_not_found");
      const before = entityFrom(row);
      if (before.record_version !== expectedVersion) throw new MemoryConflictError("stale_memory_version");
      const data=usage?validPayload(await usage(tx,before)):review?validPayload({...before.payload,body:await correctedBody(tx,before,review.change)}):snapshot!;
      const payload=JSON.parse(data) as Record<string,unknown>;
      if(!usage && (restrictedPassages(before.payload)||restrictedPassages(payload)) &&
         (review || allowAgent || !restrictedPassages(payload) ||
          JSON.stringify(before.payload.persai_passage_use)!==JSON.stringify(payload.persai_passage_use)))
        throw new MemoryConflictError("invalid_note_passage");
      const collection = collectionId || before.collection_id;
      if (!await tx.getFirstAsync<Row>("SELECT id FROM memory_collections WHERE id=?", [collection])) throw new MemoryAccessError("collection_not_found");
      let sensitivity = before.sensitivity;
      if (collection !== before.collection_id) {
        const previousCollection = await tx.getFirstAsync<Row>("SELECT sensitivity FROM memory_collections WHERE id=?", [before.collection_id]);
        // Moving a record must preserve its previous effective classification.
        // In particular, inherit must not promote private content to ordinary.
        const previousLevel = previousCollection?.sensitivity;
        if (previousLevel === "secret" || previousLevel === "unclassified") sensitivity = "secret";
        else if (previousLevel === "sensitive" && sensitivity !== "secret") sensitivity = "sensitive";
      }
      if (allowAgent) {
        const target = await tx.getFirstAsync<Row>("SELECT sensitivity FROM memory_collections WHERE id=?", [collection]);
        if (target?.sensitivity !== "standard") throw new MemoryAccessError("collection_not_standard");
        sensitivity = "standard";
      }
      const title = !review && !usage && typeof payload.title === "string" &&
        (!input.active || before.payload.title!==payload.title) ? payload.title : before.title;
      const kind = card?.kind ?? before.kind;
      const timestamp = now();
      const result = await tx.runAsync(
        `UPDATE memory_entities SET payload_json=?, title=?, kind=?, collection_id=?, sensitivity=?, record_version=record_version+1,
          updated_at=? WHERE id=? AND record_version=?`,
        [data, title, kind, collection, sensitivity, timestamp, id, expectedVersion],
      );
      if (result.changes !== 1) throw new MemoryConflictError("stale_memory_version");
      const after = { ...before, payload, title, kind, collection_id: collection, sensitivity, record_version: expectedVersion + 1, updated_at: timestamp };
      await tx.runAsync(
        `INSERT INTO memory_revisions(id,record_type,entity_id,observation_id,version,
          reason,actor_kind,before_json,after_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [review?.revisionId ?? uid(), "entity", id, null, after.record_version, reason.trim(), "user",
          JSON.stringify(before), JSON.stringify(after), timestamp],
      );
      if (writeAttachment) await writeAttachment(tx, id);
      if (card) await writeNoteCardFields(tx, id, card, timestamp);
      await indexEntity(tx, id, timestamp);
      if(input.active){
        const stored=await tx.getFirstAsync<Row>("SELECT payload_json,record_version FROM memory_entities WHERE id=?"+scope,[id]);
        if(stored?.record_version!==after.record_version || stored.payload_json!==data)
          throw new MemoryConflictError("revision_not_committed");
        available();
      }
      updated = after;
    };
    if(usage)await apply(db); // changePassageUse already owns the transaction.
    else await withUnlockedTransaction(db,apply);
    if (!updated) throw new Error("revision_not_committed");
    return updated;
  }

  /** Compatibility entry used by card/other clients; the only archive writer
   * is changeNotes, which also records a durable, CAS-protected undo token. */
export async function setEntityStatus(db: SQL, id: string, expectedVersion: number, status: "active" | "archived"): Promise<EntityRecord> {
    if (status !== "active" && status !== "archived") throw new Error("invalid_record_status");
    await changeNotes(db,status === "archived" ? "archive" : "unarchive", [{ id, record_version: expectedVersion }]);
    const updated = await entity(db,id);
    if (!updated) throw new MemoryAccessError("entity_not_found");
    return updated;
  }

export async function revisions(db: SQL, type: "entity" | "observation", id: string): Promise<RevisionRecord[]> {
    const parent = type === "entity" ? await entity(db,id) : await observation(db,id);
    if (!parent) return [];
    const column = type === "entity" ? "entity_id" : "observation_id";
    const rows = await db.getAllAsync<Row>(
      `SELECT * FROM memory_revisions WHERE record_type=? AND ${column}=? ORDER BY version`,
      [type, id],
    );
    return rows.map(r => ({
      id: String(r.id), record_type: type, record_id: id,
      version: Number(r.version), reason: String(r.reason), actor_kind: String(r.actor_kind),
      before_state: JSON.parse(String(r.before_json)), after_state: JSON.parse(String(r.after_json)),
      created_at: String(r.created_at),
    }));
  }

  /** Changes the record's type (fact, person, event…) with a revision. */
export async function setEntityKind(db: SQL, id: string, expectedVersion: number, kind: MemoryKind): Promise<EntityRecord> {
    const next = checkedKind(kind);
    let updated: EntityRecord | null = null;
    await withUnlockedTransaction(db, async tx => {
      const row = await tx.getFirstAsync<Row>("SELECT * FROM memory_entities WHERE id=?", [id]);
      if (!row) throw new MemoryAccessError("entity_not_found");
      const before = entityFrom(row);
      if (before.record_version !== expectedVersion) throw new MemoryConflictError("stale_memory_version");
      const timestamp = now();
      const result = await tx.runAsync(
        "UPDATE memory_entities SET kind=?,record_version=record_version+1,updated_at=? WHERE id=? AND record_version=?",
        [next, timestamp, id, expectedVersion],
      );
      if (result.changes !== 1) throw new MemoryConflictError("stale_memory_version");
      const after = { ...before, kind: next, record_version: before.record_version + 1, updated_at: timestamp };
      await tx.runAsync(
        `INSERT INTO memory_revisions(id,record_type,entity_id,observation_id,version,reason,actor_kind,before_json,after_json,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [uid(), "entity", id, null, after.record_version, "Смена типа записи", "user", JSON.stringify(before), JSON.stringify(after), timestamp],
      );
      updated = after;
    });
    if (!updated) throw new Error("revision_not_committed");
    return updated;
  }

  /** Names and nicknames a record is also found by («Маша», «Мария Петровна»). */
export async function aliases(db: SQL, entityId: string): Promise<string[]> {
    const rows = await db.getAllAsync<Row>("SELECT alias FROM memory_aliases WHERE entity_id=? ORDER BY normalized", [entityId]);
    return rows.map(r => String(r.alias));
  }

  /** Replaces the record's names; up to 20, each up to 80 characters. */
export async function setAliases(db: SQL, entityId: string, aliases: string[]): Promise<string[]> {
    let saved!:string[];
    await withUnlockedTransaction(db, async tx => { saved=await writeAliases(tx,entityId,aliases); });
    return saved;
}

export async function writeAliases(tx:SQL,entityId:string,aliases:string[]) {
    const names = prepareAliases(aliases);
    if (!await tx.getFirstAsync<Row>("SELECT id FROM memory_entities WHERE id=?", [entityId])) throw new MemoryAccessError("entity_not_found");
    await replaceAliases(tx, entityId, names);
    await indexEntity(tx, entityId);
    return [...names.values()];
  }

  /** Records with exactly this name or title, e.g. the person a fact is about.
   * SQLite lower() is ASCII-only, so titles are matched through the index and
   * compared here. */
export async function entitiesByAlias(db: SQL, name: string, kind?: MemoryKind): Promise<EntityRecord[]> {
    const normalized = normalizeAlias(name);
    if (!normalized) return [];
    // A masked title is absent from FTS. For identity decisions only, keep
    // a local blocker so an old name cannot be mistaken for a new person.
    // Never index or return these titles to an assistant.
    let blocked:string|null=null;
    if(kind==="person"){
      let last:number|undefined;
      for(;;){
        const page:{pos:number;id:string;title:string}[]=await db.getAllAsync(
          `SELECT e.rowid AS pos,e.id,e.title FROM memory_entities e
           WHERE e.kind='person' AND e.record_status='active' AND e.title IS NOT NULL
           AND NOT ${unrestrictedSQL()} ${last===undefined?"":"AND e.rowid>?"}
           ORDER BY e.rowid LIMIT 64`,last===undefined?[]:[last]);
        blocked=page.find(row=>normalizeAlias(row.title)===normalized)?.id??null;
        if(blocked || page.length<64)break;
        last=page[page.length-1].pos;
      }
    }
    const rows = await db.getAllAsync<Row>(
      `WITH named AS (SELECT entity_id FROM memory_aliases WHERE normalized=?)
       SELECT e.*, e.id IN named AS matched_alias FROM memory_entities e
       WHERE e.record_status='active' ${kind ? "AND e.kind=?" : ""}
       AND (e.id=? OR e.id IN named
         OR e.id IN (SELECT entity_id FROM memory_search_fts WHERE memory_search_fts MATCH ?))
       ORDER BY (e.id=?) DESC,matched_alias DESC,e.updated_at DESC,e.id LIMIT 50`,
      [normalized,...(kind ? [checkedKind(kind)] : []),blocked,"title : " + ftsPhrase(normalized),blocked],
    );
    return rows.filter(r => r.matched_alias || normalizeAlias(String(r.title ?? "")) === normalized).slice(0, 20).map(entityFrom);
  }
