/** ARCH-6c: canonical memory search on the SAME SQLCipher connection.
 * Retains every scope/ACL filter, exact evidence check, ranking formula,
 * verified relationship/attachment transaction and vector fusion.
 * No separate search engine, cache, index or import route.
 */
import type * as SQLite from "expo-sqlite";
import type { DirectPersonRelation } from "../relational-proof";
import { withUnlockedTransaction } from "../transaction";
import { findCurrentRelativeConversationPaths } from "../relation-evidence";
import { type ImageVectorHit, attachmentImageMatches } from "../attachment-vectors";
import { CURRENT_MODEL_TERMS } from "../enrichment-policy";
import { ftsPhrase, searchSteps, searchYears, searchIdentifiers, evidenceOffset, type MemorySearchStep } from "../query";
import { fuseRanks } from "../vectors";
import { entityFrom } from "./entities";
import { vectorMatches } from "./vectors";
import type { EntityRecord, MemoryHit } from "../types";
import { TEXT, type SQL, type Row } from "./shared";

// bm25 column weights: entity_id, chunk_id, title, body, terms, aliases.
const RANK = "bm25(memory_search_fts, 0, 0, 4, 1, 2, 4)";

  /** `prefix` matches words that start with the query (a word stem without its
   * ending), so «машин» finds «машина», «машину» and «машиной». Results with a
   * query are ranked by relevance (bm25 over title, text, index words and
   * names), then by date. */
export async function searchNotes(db:SQL, query: string, limit = 50, offset = 0, filters: { collectionId?: string; status?: "active" | "archived" | "trashed"; prefix?: boolean } = {}): Promise<EntityRecord[]> {
    const count = Math.min(100, Math.max(1, Math.trunc(limit)));
    const start = Math.max(0, Math.trunc(offset));
    const term = query.trim();
    const status = filters.status || "active";
    if (status !== "active" && status !== "archived" && status !== "trashed") throw new Error("invalid_record_status");
    const rows = await matches(db,term, filters.prefix ?? false, {
      status, collectionIds: filters.collectionId ? [filters.collectionId] : undefined,
      limit: count, offset: start,
    });
    return rows.map(r => entityFrom(r));
  }

  /** One FTS search grouped by record: the best chunk of each record. */
export async function matches(db:SQL, term: string, prefix: boolean | Pick<MemorySearchStep,"prefix"|"column">, options: {
    status: "active" | "archived" | "trashed"; collectionIds?: string[]; sensitivities?: string[]; limit: number; offset: number;
  }): Promise<Row[]> {
    const filters = ["e.domain='notes'", "e.record_status=?"];
    const params: SQLite.SQLiteBindValue[] = [options.status];
    if (options.collectionIds) {
      if (!options.collectionIds.length) return [];
      filters.push(`e.collection_id IN (${options.collectionIds.map(() => "?").join(",")})`); params.push(...options.collectionIds);
    }
    if (options.sensitivities) {
      filters.push(`e.sensitivity IN (${options.sensitivities.map(() => "?").join(",")})`); params.push(...options.sensitivities);
    }
    if (!term) return db.getAllAsync<Row>(
      `SELECT e.*, NULL AS match_chunk FROM memory_entities e WHERE ${filters.join(" AND ")}
       ORDER BY e.updated_at DESC, e.id LIMIT ? OFFSET ?`, [...params, options.limit, options.offset]);
    // unicode61 splits at hyphens. Check the original token BEFORE
    // counting towards the limit. Several hits can belong to the same note.
    const exact=typeof prefix!=="boolean" && prefix.column==="source" && searchIdentifiers(term).length>0;
    // FTS5 ranking functions cannot run in a flattened subquery, hence MATERIALIZED.
    const expression=typeof prefix==="boolean" ? ftsPhrase(term,prefix) : ftsPhrase(term,prefix.prefix,prefix.column);
    const sql=`WITH hits AS MATERIALIZED (
         SELECT entity_id, chunk_id, ${RANK} AS score FROM memory_search_fts WHERE memory_search_fts MATCH ?
       ), best AS (SELECT entity_id, chunk_id, min(score) AS score FROM hits GROUP BY entity_id)
       SELECT e.*, b.chunk_id AS match_chunk ${exact?",c.text AS matched_text":""}
       FROM ${exact?"hits":"best"} b JOIN memory_entities e ON e.id=b.entity_id
       ${exact?"JOIN memory_chunks c ON c.id=b.chunk_id":""}
       WHERE ${filters.join(" AND ")}
       ORDER BY b.score, e.updated_at DESC, e.id ${exact?",b.chunk_id":""} LIMIT ? OFFSET ?`;
    const page=(offset:number)=>db.getAllAsync<Row>(sql,[expression,...params,options.limit,offset]);
    if (!exact) return page(options.offset);
    const found=new Map<string,Row>();
    for(let offset=options.offset;found.size<options.limit;offset+=options.limit) {
      const rows=await page(offset);
      for(const row of rows) {
        const id=String(row.id);
        if (!found.has(id) && evidenceOffset(String(row.title)+" "+String(row.matched_text),[term])>=0) found.set(id,row);
        if(found.size===options.limit) break;
      }
      if(rows.length<options.limit) break;
    }
    return [...found.values()];
  }

  /** Active records linked to a person as «about», within the same filters. */
export async function linkedFacts(db:SQL, personId: string, options: { collectionIds?: string[]; sensitivities?: string[] }): Promise<Row[]> {
    const filters = ["e.domain='notes'", "e.record_status='active'"];
    const params: SQLite.SQLiteBindValue[] = [personId];
    if (options.collectionIds) {
      if (!options.collectionIds.length) return [];
      filters.push(`e.collection_id IN (${options.collectionIds.map(() => "?").join(",")})`); params.push(...options.collectionIds);
    }
    if (options.sensitivities) { filters.push(`e.sensitivity IN (${options.sensitivities.map(() => "?").join(",")})`); params.push(...options.sensitivities); }
    return db.getAllAsync<Row>(
      `SELECT e.*, NULL AS match_chunk FROM memory_relations r JOIN memory_entities e ON e.id=r.source_entity_id
       JOIN memory_collections c ON c.id=e.collection_id
       LEFT JOIN memory_index_terms t ON t.entity_id=e.id AND t.source='model:auto'
       WHERE r.kind='about' AND r.target_entity_id=? AND ${filters.join(" AND ")}
         AND (r.source_kind IS NULL OR r.source_kind<>'model:auto' OR
           (r.source_ref=CAST(e.record_version AS TEXT) AND ${CURRENT_MODEL_TERMS}))
       ORDER BY e.updated_at DESC LIMIT 8`, params);
  }

  /** The assistant's memory search: the whole phrase, each word, each stem and
   * names, every search over title, text, index words and names. A record
   * found by more of them ranks higher. Each hit carries its best chunk.
   * Only the given sections and sensitivities are searched. */
export async function searchMemory(db:SQL, query: string, options: { collectionIds?: string[]; sensitivities?: string[]; limit?: number;
    /** The question's vector from the on-device model (п. 13), if it is downloaded. */
    vector?: { model: string; values: Float32Array };
    /** EmbeddingGemma visual vector; same search entrypoint, separate checked embedding space. */
    imageVector?: { model: string; values: Float32Array };
    /** Optional provisional calibrated floor for visual candidates only. */
    minImageSimilarity?: number;
    /** Stable owner ID and exact confirmed role, never a name heuristic. */
    verifiedRelative?: { ownerPersonId: string; relationKind: DirectPersonRelation };
  } = {}): Promise<MemoryHit[]> {
    // A ranked shortlist is not a completeness limit. Callers choosing a
    // broader synthesis may ask for more candidates while keeping each query bounded.
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 5)));
    const verifiedRelative=options.verifiedRelative;
    if (verifiedRelative) {
      // The relation evidence, all source/endpoint ACL checks and the final
      // conversation row/chunk must share ONE SQLCipher snapshot. Otherwise a
      // concurrent source edit or privacy change could invalidate a proof
      // after graph traversal but before returning the old result.
      let verifiedHits:MemoryHit[]=[];
      await withUnlockedTransaction(db,async tx=>{
      // One search entrypoint; the graph projection already validates all
      // evidence/endpoint current versions, ACL and user confirmations.
      // This is a STRICT proven-relation filter, not a loose name fallback.
      const paths = await findCurrentRelativeConversationPaths(tx,verifiedRelative);
      const hits: MemoryHit[] = [];
      for (const proof of paths.paths) {
        if (hits.length >= limit) break;
        const values: SQLite.SQLiteBindValue[] = [proof.conversationId];
        let scope = "";
        if (options.collectionIds) {
          if (!options.collectionIds.length) return;
          scope += " AND e.collection_id IN (" + options.collectionIds.map(() => "?").join(",") + ")";
          values.push(...options.collectionIds);
        }
        if (options.sensitivities) {
          if (!options.sensitivities.length) return;
          scope += " AND e.sensitivity IN (" + options.sensitivities.map(() => "?").join(",") + ")";
          values.push(...options.sensitivities);
        }
        const row = await tx.getFirstAsync<Row>(
          "SELECT e.* FROM memory_entities e JOIN memory_collections c ON c.id=e.collection_id " +
          "WHERE e.id=? AND e.record_status='active' AND e.kind='note' " +
          "AND e.sensitivity IN ('standard','inherit') AND c.sensitivity='standard'" + scope,
          values,
        );
        if (!row) continue;
        const chunk = await tx.getFirstAsync<Row>(
          "SELECT text FROM memory_chunks WHERE entity_id=? ORDER BY ord LIMIT 1",
          [proof.conversationId],
        );
        // Local original locators belong to the SAME SQLCipher snapshot as
        // the confirmed relation, participant witness and readable note.
        // No guessed ASR timestamps, filenames posing as proof or decrypted
        // bytes; actual file opening must reauthorize in the media UI.
        const originals=await tx.getAllAsync<{
          id:string;name:string;mime:string;size:number;
        }>(
          "SELECT a.id,a.name,a.mime,a.size FROM memory_attachments a "+
          "WHERE a.entity_id=? AND "+
          "(SELECT count(*) FROM memory_attachment_parts p WHERE p.attachment_id=a.id)>0 AND "+
          "(SELECT min(p.ord) FROM memory_attachment_parts p WHERE p.attachment_id=a.id)=0 AND "+
          "(SELECT max(p.ord)+1 FROM memory_attachment_parts p WHERE p.attachment_id=a.id)="+
          "(SELECT count(*) FROM memory_attachment_parts p WHERE p.attachment_id=a.id) AND "+
          "a.size=(SELECT sum(length(p.bytes)) FROM memory_attachment_parts p WHERE p.attachment_id=a.id) "+
          "ORDER BY a.created_at,a.id LIMIT 10",
          [proof.conversationId],
        );
        const locators=originals.map(item=>({
          attachmentId:item.id,recordId:proof.conversationId,
          recordVersion:Number(row.record_version),name:item.name,mime:item.mime,size:item.size,
          kind:(item.mime.startsWith("audio/")?"audio":
            item.mime.startsWith("video/")?"video":
            item.mime==="application/pdf"?"document":
            item.mime.startsWith("image/")?"image":"other") as
              "audio"|"video"|"document"|"image"|"other",
          metadataOnly:true as const,originalTime:null,originalPage:null,
        }));
        hits.push({entity:entityFrom(row),chunk:TEXT(chunk?.text) ?? "",score:100,
          originals:locators,
          proof:{relativeId:proof.relativeId,
            relationEvidenceId:proof.relationEvidenceId,
            participantEvidenceId:proof.participantEvidenceId,
            truncated:paths.truncated || paths.paths.length>limit},
        });
      }
      verifiedHits=hits;
      });
      return verifiedHits;
    }
    const scored = new Map<string, { row: Row; score: number; order: number; chunk: string | null; weight: number }>();
    // 8 FTS hits for each word prematurely pruned records that became relevant
    // after evidence was fused across multiple query terms. Keep recall depth
    // proportional to the requested result set, with a fixed per-step ceiling.
    const lexicalCandidates = Math.min(300,Math.max(32,limit * 3));
    const identifiers=searchIdentifiers(query);
    const exactChunks=new Map<string,Map<string,string>>();
    // Only share equivalent SQL reads inside this invocation. Replay every
    // step in its original order, including its weight and chunk preference.
    const reads=new Map<string,Row[]>();
    for (const step of searchSteps(query)) {
      const key=ftsPhrase(step.term.replace(/[А-ЯA-Z]/g,c=>c.toLowerCase()),step.prefix,step.column);
      const rows = reads.get(key) ?? await matches(db,step.term,step, {
        status: "active", collectionIds: options.collectionIds, sensitivities: options.sensitivities,
        limit: lexicalCandidates, offset: 0,
      });
      reads.set(key,rows);
      for (const row of rows) {
        const id = String(row.id);
        const found = scored.get(id) || { row, score: 0, order: scored.size, chunk: null, weight: 0 };
        if(step.column==="source" && identifiers.includes(step.term)) {
          const chunks=exactChunks.get(id) ?? new Map<string,string>();
          exactChunks.set(id,chunks.set(step.term,String(row.match_chunk)));
        }
        found.score += step.weight;
        // The chunk of the most specific search that found the record.
        if (step.weight > found.weight && row.match_chunk) { found.chunk = String(row.match_chunk); found.weight = step.weight; }
        scored.set(id, found);
      }
    }
    // Through people (п. 12): a found person brings the facts about them —
    // «что любит сестра» finds Аня by «сестра», then her «любит капучино».
    const people = [...scored.values()].filter(v => v.row.kind === "person").sort((a, b) => b.score - a.score).slice(0, 3);
    for (const person of people) {
      for (const row of await linkedFacts(db,String(person.row.id), options)) {
        const id = String(row.id);
        const found = scored.get(id) || { row, score: 0, order: scored.size, chunk: null, weight: 0 };
        found.score += Math.max(1, person.score * 0.75);
        scored.set(id, found);
      }
    }
    let top = [...scored.values()].sort((a, b) => b.score - a.score || a.order - b.order);
    // One note can contain many independently indexed photos. Preserve every
    // matching attachment locator in similarity order, not just the last one.
    const imageLocators = new Map<string, ImageVectorHit[]>();
    // Meaning (п. 13): the closest chunks join through rank fusion. Without the
    // model, or when nothing is close enough, the word search stands as it is.
    if (options.vector) {
      const near = await vectorMatches(db,options.vector.model, options.vector.values, {
        ...options, limit: Math.min(100,Math.max(24,limit * 2)),
      });
      if (near.length) {
        for (const n of near) {
          const id = String(n.row.id);
          const found = scored.get(id) || { row: n.row, score: 0, order: scored.size, chunk: null, weight: 0 };
          if (!found.chunk) found.chunk = n.chunkId;
          scored.set(id, found);
        }
        const fused = fuseRanks([top.map(t => String(t.row.id)), near.map(n => String(n.row.id))]);
        top = [...scored.values()].sort((a, b) => (fused.get(String(b.row.id)) || 0) - (fused.get(String(a.row.id)) || 0) || a.order - b.order);
      }
    }
    if (options.imageVector) {
      // A photo hit goes through the same searchMemory fusion and final
      // evidence/ACL path, never a separate unscoped image search endpoint.
      const similarImages = await attachmentImageMatches(db, {
        ...options.imageVector, collectionIds: options.collectionIds,
        sensitivities: options.sensitivities, limit: 20,
        minSimilarity: options.minImageSimilarity,
      });
      const photoRank: string[] = [];
      for (const image of similarImages) {
        const row = await db.getFirstAsync<Row>(
          "SELECT * FROM memory_entities WHERE id=? AND record_status='active' AND domain='notes'",
          [image.entityId]);
        if (!row || Number(row.record_version) !== image.recordVersion) continue;
        const found = scored.get(image.entityId) ||
          { row, score: 0, order: scored.size, chunk: null, weight: 0 };
        scored.set(image.entityId,found);
        if(!imageLocators.has(image.entityId)) {
          photoRank.push(image.entityId);
          imageLocators.set(image.entityId,[]);
        }
        imageLocators.get(image.entityId)!.push(image);
      }
      if (photoRank.length) {
        const fused = fuseRanks([top.map(x=>String(x.row.id)),photoRank]);
        top = [...scored.values()].sort((a,b)=>
          (fused.get(String(b.row.id))||0)-(fused.get(String(a.row.id))||0) || a.order-b.order);
      }
    }
    // Records with the exact number or year replace the near ones. When none
    // has it, the near ones stay, each with the plain fact of what is missing.
    const missing = new Map<string,string[]>();
    const years = searchYears(query);
    const narrow = (literals:string[], found:(id:string,literal:string)=>boolean) => {
      if (!literals.length) return;
      for (const {row} of top) {
        const id = String(row.id);
        const absent = literals.filter(literal => !found(id,literal));
        if (absent.length) missing.set(id,[...missing.get(id) ?? [],...absent]);
      }
      const exact = top.filter(({row}) => literals.some(literal => found(String(row.id),literal)));
      if (exact.length) top = exact;
    };
    narrow(identifiers,(id,literal) => !!exactChunks.get(id)?.has(literal));
    for (const candidate of top) {
      const chunk = exactChunks.get(String(candidate.row.id))?.values().next().value;
      if (chunk) candidate.chunk = chunk;
    }
    if (years.length) {
      const dated = new Set<string>();
      for (const {row} of top) for (const year of years) {
        const id = String(row.id);
        if (await db.getFirstAsync<Row>(
          "SELECT 1 AS ok FROM memory_search_fts WHERE memory_search_fts MATCH ? AND entity_id=? LIMIT 1",
          [ftsPhrase(year,false,"source"), id])) dated.add(id+"/"+year);
      }
      narrow(years,(id,year) => dated.has(id+"/"+year));
    }
    top = top.slice(0, limit);
    const hits: MemoryHit[] = [];
    for (const item of top) {
      const chunk = await db.getFirstAsync<Row>(
        item.chunk ? "SELECT text FROM memory_chunks WHERE id=?" : "SELECT text FROM memory_chunks WHERE entity_id=? ORDER BY ord LIMIT 1",
        [item.chunk ?? String(item.row.id)]);
      const photos = imageLocators.get(String(item.row.id));
      const originals = photos?.map(photo=>({
        imageSimilarity:photo.similarity,addedAt:photo.addedAt,attachmentId:photo.attachmentId,recordId:String(item.row.id),
        recordVersion:photo.recordVersion,name:photo.name,
        mime:photo.mime,size:photo.size,kind:"image" as const,
        metadataOnly:true as const,originalTime:null,originalPage:null,
      }));
      const absent = missing.get(String(item.row.id));
      hits.push({ entity: entityFrom(item.row), score: item.score, ...(absent ? {missing:absent} : {}),
        chunk: TEXT(chunk?.text) || photos?.[0]?.name || "", ...(originals?.length ? {originals} : {}) });
    }
    return hits;
  }