import * as Crypto from "expo-crypto";
import { localMemoryRepository, SqliteMemoryRepository } from "../local-memory/repository";
import { withLocalMemoryDatabase } from "../local-memory/storage";
import { withUnlockedTransaction } from "../local-memory/transaction";
import { contactExcerpt, contactIn, foldText, searchSteps, searchIdentifiers, evidenceOffset } from "../local-memory/query";
import { isCalendarDate, isRecordedInstant, observationTime } from "../local-memory/temporal-claims";
import type { EntityRecord, EventSource, MemoryRepository, ObservationRecord } from "../local-memory/types";
import { ensureSections, orderCollections, standardCollectionIds } from "../local-memory/sections";

import { memoryText, memoryTextParts, normalizeAlias as normalizeName } from "../local-memory/search-index";
import { DEFAULT_SECTIONS, MAX_NOTE_BODY_CHARS, PROPOSABLE_KINDS, proposableSections, validDate } from "./fact-tool";
import { noteReadOrigin, type NoteReadOrigin } from "./article-read-coverage";
import type { MemorySection, NoteProposal } from "./fact-tool";

type NoteTimes={noteCreatedAt?:string;versionRecordedAt?:string;noteEventDate?:string};
function noteTimes(entity:EntityRecord, wholeNote:boolean):NoteTimes {
  if(!isRecordedInstant(entity.created_at))return {};
  // Only the approved draft writer's original, complete note. Later edits may
  // retain a stale payload.date. Never assign this day to a separate observation.
  const day=entity.valid_from;
  const dated=wholeNote && entity.record_version===1 && entity.source_kind==="user" &&
    entity.source_ref==="device-approved-agent" && day && isCalendarDate(day) && entity.payload.date===day;
  return {noteCreatedAt:entity.created_at,...(dated?{noteEventDate:day}:{}),
    ...(isRecordedInstant(entity.updated_at) && entity.updated_at>=entity.created_at
    ? {versionRecordedAt:entity.updated_at}:{})};
}

export type MemorySnippet = NoteTimes & { id: string; title: string; body: string; version?: number; event?:EventSource; eventText?:string; eventOccurredAt?:string; eventRecordedAt?:string; excerptOnly?: boolean; totalChars?: number; excerptStartChar?: number;
  /** Saved photos of this note the model may ask to see. */
  photos?: number };
export async function verifyNoteSources(profile:string,refs:readonly import("../local-memory/types").NoteSource[],
  repository?:SqliteMemoryRepository) {
  const db=repository || await localMemoryRepository(profile);
  if (!await db.noteSourcesCurrent(refs))
    throw new Error("Запись изменилась или недоступна. Повторите вопрос.");
}

import { EXCERPT_CHARS, SEARCH_PAGE_CHARS, SEARCH_PAGE_SIZE, searchWindow } from "./search-window";
export { FACT_TOOL_NAME, KIND_NAMES, PROPOSABLE_KINDS, factProposal } from "./fact-tool";
export type { MemorySection, NoteProposal, ProposableKind } from "./fact-tool";

/** The user's sections the assistant may propose records for, including the
 * ones the user created. Read-only: a built-in section that does not exist yet
 * is listed anyway and created only when a record is saved into it. */
export async function proposableMemorySections(profile: string, repository?: MemoryRepository): Promise<MemorySection[]> {
  const db = repository || await localMemoryRepository(profile);
  const collections = orderCollections(await db.listCollections());
  const existing = proposableSections(collections);
  const missing = DEFAULT_SECTIONS.filter(d => !collections.some(c => c.slug === d.slug));
  const builtin = (slug: string) => DEFAULT_SECTIONS.findIndex(d => d.slug === slug);
  return [...existing, ...missing].sort((a, b) => (builtin(a.slug) < 0 ? 99 : builtin(a.slug)) - (builtin(b.slug) < 0 ? 99 : builtin(b.slug)));
}

/** A word without its Russian ending; the search itself lives in local-memory/query. */
export { wordStem } from "../local-memory/query";

/** Searches every way available, most specific first: the whole phrase, each
 * keyword, then each keyword's stem so other word forms match, over titles,
 * text, index words and names. Records found by more of these searches rank
 * higher. Only active records in standard sections may leave the device; a
 * long record sends the chunk that matched, not its beginning. */
export type QueryEmbedder = (text: string) => Promise<Float32Array | null>;
/** On the phone the question is also compared by meaning, when the model is downloaded. */
const deviceEmbedder: QueryEmbedder = text => (require("../media/embedder") as typeof import("../media/embedder")).embedQuery(text);

// Observations have their own revision, clock and source coordinates. Share
// the same text projection between a ranked hit and an explicit page read.
function* eventFields(events:ObservationRecord[],id:string) {
  for(const event of events) {
    if(event.entity_id!==id || !["standard","inherit"].includes(event.sensitivity))continue;
    for(const field of ["text","body"] as const) {
      const value=event.payload[field];
      if(typeof value==="string" && value.trim())yield {event,field,value};
    }
  }
}

function eventPassage(row:ObservationRecord,field:EventSource["field"],startChar:number,eventText:string) {
  const when=observationTime(row.occurred_at);
  return {eventText,...(row.record_version===1 && isRecordedInstant(row.created_at)?{eventRecordedAt:row.created_at}:{}),
    ...(when?{eventOccurredAt:when}:{}),
    event:{id:row.id,version:row.record_version,field,startChar,endChar:startChar+eventText.length}};
}

// Resolve an indexed event to its own revision. A mixed FTS chunk can
// include the note, structured fields and several events: never send it as
// though all those characters belonged to the parent body.
async function matchingEvent(db:MemoryRepository,id:string,chunk:string,query:string,owner:string) {
  const fold=(s:string)=>foldText(s).toLowerCase();
  const terms=searchSteps(query).filter(s=>s.column!=="terms" && s.term).map(s=>fold(s.term));
  const fragment=fold(chunk);
  const candidates=terms.filter(t=>fragment.includes(t));
  if(!candidates.length) return;
  const events=await db.observations(id,"standard");
  for(const term of candidates) for(const {event,field,value} of eventFields(events,id)) {
    const at=fold(value.slice(0,4000)).indexOf(term);
    if(at<0)continue;
    const range=contactExcerpt(value,owner,at);
    if(range===null)continue;
    const start=Math.max(range?.start??0,at-240);
    return eventPassage(event,field,start,value.slice(start,Math.min(range?.end??4000,4000,start+EXCERPT_CHARS)));
  }
}

// Called inside the host's guarded catalogue transaction. The cursor counts
// visible passages only. Never return the raw payload or a hidden row count.
export async function readApprovedObservations(db:SqliteMemoryRepository,id:string,version:number,
  owner:string,offset:number,budget:number) {
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(budget) ||
     budget<EXCERPT_CHARS || budget>6000 || !await db.noteSourcesCurrent([{id,version}]))
    throw new Error("memory_read_not_available");
  const entries:(ReturnType<typeof eventPassage> & {observation:number})[]=[];
  let index=0,partial=false,observation=0,previous:string|undefined;
  for(const {event,field,value} of eventFields(await db.observations(id,"standard"),id)){
    const range=contactExcerpt(value,owner);
    if(range===null)continue;
    // The existing index and restorable EventSource cover the first 4000
    // characters of each field, in individually verifiable passages of 900.
    const end=Math.min(4000,range?.end??value.length);
    let at=range?.start??0;
    if(range || end<value.length)partial=true;
    if(at>=end)continue;
    if(previous!==event.id){observation++;previous=event.id;}
    while(at<end){
      let next=Math.min(end,at+EXCERPT_CHARS);
      if(next<value.length && /[\uDC00-\uDFFF]/.test(value.charAt(next)))next--;
      if(next<=at)break;
      if(index>=offset){
        if(entries.length>=SEARCH_PAGE_SIZE || budget<next-at)
          return {entries,partial,hasMore:true,nextOffset:index};
        entries.push({observation,...eventPassage(event,field,at,value.slice(at,next))});
        budget-=next-at;
      }
      at=next;
      index++;
    }
  }
  if(offset>0 && !entries.length)throw new Error("invalid_memory_read_range");
  return {entries,partial,hasMore:false};
}

/** Earlier texts of one current note, newest first, from the same revision
 * journal that the note screen shows. Read only. An earlier text needs the
 * access of its own time too: a passage once kept in a closed section stays closed. */
export async function readApprovedVersions(db:SqliteMemoryRepository,id:string,version:number,
  owner:string,budget:number) {
  if(!await db.noteSourcesCurrent([{id,version}]))throw new Error("memory_read_not_available");
  const allowed=standardCollectionIds(await db.listCollections());
  const states=(await db.revisions("entity",id)).map(({before_state,created_at})=>{
    // The bulk journal keeps the stored row, the editor keeps the record.
    const state=before_state as Partial<EntityRecord> & {payload_json?:string};
    return {...state,replacedAt:created_at,
      payload:state.payload ?? JSON.parse(state.payload_json ?? "{}") as Record<string,unknown>};
  }).reverse();
  let later=memoryText((await db.entity(id))!.payload),remaining=budget;
  let partial=states.length<version-1;
  const entries:{version:number;content:string;recordedAt?:string;replacedAt?:string;excerptOnly?:true}[]=[];
  for(const state of states) {
    const body=memoryText(state.payload),next=later;
    later=body;
    // Moves, titles and index hints also write a revision without a new text.
    if(body===next || !body.trim())continue;
    const range=contactExcerpt(body,owner);
    if(!allowed.has(state.collection_id ?? "") || !["standard","inherit"].includes(state.sensitivity ?? "") ||
       range===null || entries.length>=SEARCH_PAGE_SIZE || remaining<Math.min(body.length,EXCERPT_CHARS)) {
      partial=true;
      continue;
    }
    const visible=range ? body.slice(range.start,range.end) : body;
    let changed=0;
    while(changed<visible.length && visible[changed]===next[changed])changed++;
    const {text,complete}=searchWindow(body,visible,!range,remaining,0,()=>changed);
    remaining-=text.length;
    if(!complete)partial=true;
    entries.push({version:Number(state.record_version),content:text,...(complete?{}:{excerptOnly:true as const}),
      ...(isRecordedInstant(state.updated_at ?? "")?{recordedAt:state.updated_at}:{}),
      ...(isRecordedInstant(state.replacedAt)?{replacedAt:state.replacedAt}:{})});
  }
  return {entries,partial};
}

export async function searchApprovedNotes(
  profile: string,
  query: string,
  repository?: MemoryRepository,
  embed: QueryEmbedder | undefined = repository ? undefined : deviceEmbedder,
  owner = query,
): Promise<MemorySnippet[]> {
  if (query.trim().length < 2) return [];
  // Native embeddings may be slow and must never run while SQLCipher is
  // holding its write transaction. A preflight can skip work for profiles
  // with no standard collections, but it is NEVER a permission grant.
  if (!repository) {
    const preflight=await (await localMemoryRepository(profile)).listCollections();
    if (!preflight.some(c=>c.sensitivity==="standard")) return [];
  }
  const values = embed ? await embed(query.trim().slice(0, 500)).catch(() => null) : null;
  // An injected embedder has no verifiable native model identity. Its values
  // can never authorize or bypass the current collection/record ACL.
  const space = values && !repository
    ? await (require("../media/embedder") as typeof import("../media/embedder"))
        .verifiedVectorSpace().catch(() => null)
    : null;
  const read=async(db:MemoryRepository):Promise<MemorySnippet[]>=>{
    // This list and ALL subsequent FTS/vector/linked-person reads are within
    // the SAME unlocked SQLCipher snapshot on the real device. A collection
    // reclassified mid-query cannot become a stale privacy grant.
    const collections=await db.listCollections();
    const standards=standardCollectionIds(collections);
    if(!standards.size)return [];
    const hits=await db.searchMemory(query,{
      collectionIds:[...standards],sensitivities:["standard","inherit"],limit:SEARCH_PAGE_SIZE,
      ...(values&&space?{vector:{model:space,values}}:{}),
    });
    const allowed=hits.filter(({entity})=>standards.has(entity.collection_id)&&
      entity.record_status==="active"&&["standard","inherit"].includes(entity.sensitivity));
    let remaining=SEARCH_PAGE_CHARS;
    const snippets:MemorySnippet[]=[];
    const ids=searchIdentifiers(query);
    for (const [index,{entity,chunk}] of allowed.entries()) {
      const body=memoryText(entity.payload);
      const original=chunk && body.includes(chunk) ? chunk : undefined;
      const match=chunk && !original ? await matchingEvent(db,entity.id,chunk,query,owner) : undefined;
      const range=contactExcerpt(body,owner);
      if(range===null && !match)continue;
      const visible=range===undefined ? original||body : range ? body.slice(range.start,range.end) : "";
      remaining-=match?.eventText.length || 0;
      const {text,complete,start}=searchWindow(body,visible,range===undefined,remaining,
        allowed.length-index-1,()=>evidenceOffset(visible,ids));
      // A hit in the tail of a 60k note must not force the LLM to read from
      // offset zero blindly. Only advertise a source offset if exact text occurs
      // in the saved body, never fabricate coordinates for derived text/OCR.
      const sourceOffset=!complete && text ? (range ? range.start+start : body.indexOf(text)) : -1;
      remaining-=text.length;
      snippets.push({
        id:entity.id, ...noteTimes(entity,complete && !match && range===undefined), ...match,
        ...(typeof entity.record_version==="number"?{version:entity.record_version}:{}),
        title:range!==undefined || contactIn(entity.title||"") ? "Запись" : (entity.title?.trim() || "Без названия").slice(0,160),
        body:text,
        ...(complete?{}:{excerptOnly:true,totalChars:body.length}),
        ...(sourceOffset>=0 ? {excerptStartChar:sourceOffset} : {}),
      });
    }
    return snippets;
  };
  if(repository)return read(repository); // Test-only injection; production uses the atomic lease below.
  let result:MemorySnippet[]=[];
  await withLocalMemoryDatabase(profile,db=>withUnlockedTransaction(db,async tx=>{
    result=await read(new SqliteMemoryRepository(tx));
  }));
  return result;
}

export type ReadMemoryEvidence = NoteTimes & {
  origin: NoteReadOrigin;
  id: string; revision: number; title: string; content: string;
  offset: number; totalChars: number; hasMore: boolean; nextOffset?: number;
  source: { recordId: string; sourceRef: string | null; location: "unknown" };
  /** Proven byte-free locator in the record-text projection (NOT PDF page). */
  evidence: { recordId: string; recordVersion: number; startChar: number; endChar: number;
    coverage: "excerpt" | "complete"; originalPage: null; originalTime: null };
};

/** Read a stable, bounded range of an allowed note. Runs on one SQLCipher lease,
 * independently checks scope/lock and refuses stale version from a search hit. */
export async function readApprovedNote(
  profile: string, id: string, expectedVersion: number, offset = 0, requestedChars = 4000,
  repository?: MemoryRepository,owner="",
): Promise<ReadMemoryEvidence> {
  if (!id || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 2_000_000 ||
      !Number.isSafeInteger(requestedChars) || requestedChars < 1) {
    throw new Error("invalid_memory_read_request");
  }
  const read = async (db: MemoryRepository): Promise<ReadMemoryEvidence> => {
    const entity = await db.entity(id);
    if (!entity || entity.record_status !== "active" || entity.domain !== "notes" ||
        !["standard", "inherit"].includes(entity.sensitivity)) {
      throw new Error("memory_read_not_available");
    }
    if (!standardCollectionIds(await db.listCollections()).has(entity.collection_id)) throw new Error("memory_read_not_available");
    if (entity.record_version !== expectedVersion) throw new Error("stale_memory_version");
    const {fields, text:body} = memoryTextParts(entity.payload);
    const origin = noteReadOrigin(entity.payload,fields);
    if (offset > body.length) throw new Error("invalid_memory_read_range");
    const count = Math.min(6000, requestedChars);
    const range=contactExcerpt(body,owner,offset);
    if(range===null)throw new Error("memory_read_not_available");
    const content = body.slice(offset, Math.min(range?.end??body.length,offset + count));
    const nextOffset = offset + content.length;
    return {
      id: entity.id, revision: entity.record_version,...noteTimes(entity,offset===0 && nextOffset===body.length && range===undefined),
      title: range || contactIn(entity.title||"") ? "Запись" : (entity.title?.trim() || "Без названия").slice(0, 160),
      origin, content, offset, totalChars: body.length, hasMore: nextOffset < body.length,
      ...(nextOffset < body.length ? { nextOffset } : {}),
      source: { recordId: entity.id, sourceRef: range || contactIn(entity.source_ref||"") ? null : entity.source_ref, location: "unknown" },
      evidence: { recordId: entity.id, recordVersion: entity.record_version,
        startChar: offset, endChar: nextOffset,
        coverage: offset === 0 && nextOffset >= body.length ? "complete" : "excerpt",
        originalPage: null, originalTime: null },
    };
  };
  if (repository) return read(repository); // Controlled test injection.
  // An original must be read and reauthorized in one snapshot. A collection
  // privacy switch between entity() and listCollections() is never a grant.
  let result!:ReadMemoryEvidence;
  await withLocalMemoryDatabase(profile,db=>withUnlockedTransaction(db,async tx=>{
    result=await read(new SqliteMemoryRepository(tx));
  }));
  return result;
}

export async function saveApprovedNote(
  profile: string, proposal: NoteProposal, repository?: MemoryRepository,
  approval?: {conversationId:string;draftId:string},
): Promise<string> {
  // The final approved writer must enforce the same calendar contract as the
  // draft parser. A restored/stale caller may bypass the parser entirely.
  if (proposal.date !== undefined && !validDate(proposal.date))
    throw new Error("Некорректная дата события. Проверьте число, месяц и год.");
  const title = proposal.title.trim().slice(0, 160);
  const body = proposal.body.trim();
  if (body.length > MAX_NOTE_BODY_CHARS) throw new Error("Заметка слишком длинная (максимум 200 000 символов). Разделите её на части.");
  if (!title && !body) throw new Error("Пустую заметку сохранить нельзя");
  const repo = repository || await localMemoryRepository(profile);
  const initial = await ensureSections(repo);
  const write:Parameters<SqliteMemoryRepository["commitDraft"]>[1] = async db=>{
    const all = db===repo ? initial : await db.listCollections();
    // Only a restored draft can specify a destination. Never create an
    // unreviewed folder or expose a stale/unknown destination to a provider.
    const previous = proposal.section && all.find(c => c.slug === proposal.section);
    const col = previous || all.find(c => c.slug === "notes");
    if (!col || (col.sensitivity !== "standard" && col.sensitivity !== "sensitive"))
      throw new Error("Доступ к памяти ограничен. Запись не сохранена.");
    const legacyFallback = !previous && Boolean(proposal.section || proposal.newSection);
    const allowed = standardCollectionIds(all);
    const plannedSensitivity = proposal.private || legacyFallback || !allowed.has(col.id) ? "sensitive" : "standard";
    const kind = proposal.kind && (PROPOSABLE_KINDS as readonly string[]).includes(proposal.kind) ? proposal.kind : undefined;
    // A private note gets no link: the person record is open to the model.
    const name = proposal.person?.trim();
    const person = proposal.private && kind !== "person" ? undefined : name;
    const text = name && !person && !body.includes(name) ? [body, name].filter(Boolean).join("\n") : body;
    // Resolve identity BEFORE writing any note. A name match is not a stable ID.
    // Never infer a person from a private collection in a standard LLM flow.
    let target: Awaited<ReturnType<MemoryRepository["entitiesByAlias"]>>[number] | undefined;
    if (person && kind !== "person") {
      if (plannedSensitivity !== "standard") {
        throw new Error("Для связи с человеком нужен отдельный доступ. Сохраните без связи.");
      }
      const matches = await db.entitiesByAlias(person, "person");
      if (matches.length > 1) {
        throw new Error("Личность неоднозначна. Уточните человека или сохраните запись без связи.");
      }
      target = matches[0];
      if (proposal.personAlias &&
          (await db.entitiesByAlias(proposal.personAlias, "person")).some(other => other.id !== target?.id))
        throw new Error("Имя «" + proposal.personAlias + "» уже относится к другому человеку. Уберите строку с именем и сохраните запись.");
      if (target) {
        if (target.record_status !== "active" ||
            !allowed.has(target.collection_id) ||
            !["standard","inherit"].includes(target.sensitivity)) {
          throw new Error("Автоматическая связь с этим человеком недоступна. Сохраните запись без связи.");
        }
      }
    }
    const saved = await db.createEntity({
      collection_id: col.id, domain: "notes", title,
      payload: { type: "note", title, body: text, ...(proposal.date ? { date: proposal.date } : {}),
        ...(proposal.titleCheck ? { title_check: true } : {}) },
      sensitivity: plannedSensitivity, source_kind: "user", source_ref: "device-approved-agent",
      ...(kind ? { kind } : {}),
      ...(proposal.date ? { valid_from: proposal.date } : {}),
    });
    // A fact about someone is linked to that person's record; a person seen for
    // the first time gets a record in «Люди», saved with the same confirmation.
    if (person && kind !== "person") {
      if (!target) {
        const people = all.find(c => c.slug === "people");
        if (!people || !allowed.has(people.id)) throw new Error("Для создания связи нужен доступный раздел «Люди».");
        target = await db.createEntity({ collection_id: people.id, domain: "notes", title: person.slice(0, 160),
          payload: { type: "note", title: person.slice(0, 160), body: "" }, sensitivity: people.sensitivity === "standard" ? "standard" : "inherit",
          source_kind: "user", source_ref: "device-approved-agent", kind: "person" });
      }
      if (target && target.id !== saved.id) await db.linkToPerson(saved.id, target.id);
      if (target && proposal.personAlias) {
        const names = await db.aliases(target.id);
        if (![target.title ?? "", ...names].some(n => normalizeName(n) === normalizeName(proposal.personAlias!)))
          await db.setAliases(target.id, [...names, proposal.personAlias]);
      }
    } else if (person && kind === "person") {
      if (normalizeName(person) !== normalizeName(title)) await db.setAliases(saved.id, [person]);
    }
    return saved.id;
  };
  if (repository && !(repository instanceof SqliteMemoryRepository)) {
    if (approval) throw new Error("atomic_draft_writer_required");
    return write(repository); // isolated interface fixtures, no real connection
  }
  // The profile owns the DB. The local chat and draft IDs identify the
  // operation across restarts. Two deliberate copies have distinct IDs.
  const hash=(parts:unknown[])=>Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(parts));
  if (approval && (!approval.conversationId || !approval.draftId)) throw new Error("invalid_draft_identity");
  const key=approval ? {
    id:await hash(["chat-draft-v1",approval.conversationId,approval.draftId]),
    digest:await hash([title,body,proposal.date,proposal.person,proposal.kind,proposal.section,proposal.newSection,
      ...(proposal.private ? ["private"] : []),...(proposal.personAlias ? ["alias",proposal.personAlias] : []),
      ...(proposal.titleCheck ? ["title-check"] : [])]),
  } : undefined;
  return (repo as SqliteMemoryRepository).commitDraft(key,write);
}
