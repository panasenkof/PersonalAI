import * as Crypto from "expo-crypto";
import { localMemoryRepository, SqliteMemoryRepository } from "../local-memory/repository";
import { withLocalMemoryDatabase } from "../local-memory/storage";
import { withUnlockedTransaction } from "../local-memory/transaction";
import { searchIdentifiers, evidenceOffset } from "../local-memory/query";
import { isCalendarDate, isRecordedInstant } from "../local-memory/temporal-claims";
import type { EntityRecord, MemoryRepository } from "../local-memory/types";
import { profileText } from "../local-memory/profile-texts";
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

export type MemorySnippet = NoteTimes & { id: string; title: string; body: string; version?: number; excerptOnly?: boolean; totalChars?: number; excerptStartChar?: number;
  /** Numbers and years of the query that this note does not contain. */
  notInText?: string[];
  /** Saved photos of this note the model may ask to see. */
  photos?: number };
export async function verifyNoteSources(profile:string,refs:readonly import("../local-memory/types").NoteSource[],
  repository?:SqliteMemoryRepository) {
  const db=repository || await localMemoryRepository(profile);
  if (!await db.noteSourcesCurrent(refs))
    throw new Error("Запись изменилась или недоступна. Повторите вопрос.");
}

/** The same notes as they are now, for an earlier answer: `changed` when its basis has moved on
 * since. Nothing for a note that is deleted or closed to the assistant. */
export async function currentNoteSources<T extends import("../local-memory/types").NoteSource>(profile:string,refs:readonly T[],
  repository?:SqliteMemoryRepository):Promise<({source:T;changed:boolean}|undefined)[]> {
  const db=repository || await localMemoryRepository(profile);
  const versions=await db.openNoteVersions([...new Set(refs.map(ref=>ref.id))]);
  const result:({source:T;changed:boolean}|undefined)[]=[];
  for (const ref of refs) {
    const version=versions.get(ref.id);
    if (version===undefined) { result.push(undefined); continue; }
    // A fragment of a file can be read anew without an edit of the note itself.
    const same=version===ref.version && (!ref.segment || await db.noteSourcesCurrent([ref]));
    const {segment:_segment,...whole}=ref;
    result.push(same ? {source:ref,changed:false} : {source:{...whole,version} as T,changed:ref.version>0});
  }
  return result;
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

/** Earlier texts of one current note, newest first, from the same revision
 * journal that the note screen shows. Read only. An earlier text needs the
 * access of its own time too: a passage once kept in a closed section stays closed. */
export async function readApprovedVersions(db:SqliteMemoryRepository,id:string,version:number,
  budget:number) {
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
    if(!allowed.has(state.collection_id ?? "") || !["standard","inherit"].includes(state.sensitivity ?? "") ||
       entries.length>=SEARCH_PAGE_SIZE || remaining<Math.min(body.length,EXCERPT_CHARS)) {
      partial=true;
      continue;
    }
    let changed=0;
    while(changed<body.length && body[changed]===next[changed])changed++;
    const {text,complete}=searchWindow(body,body,true,remaining,0,()=>changed);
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
    // The model already has the profile texts, and an edit of theirs must not close an answer.
    const allowed=hits.filter(({entity})=>!profileText(entity.id)&&standards.has(entity.collection_id)&&
      entity.record_status==="active"&&["standard","inherit"].includes(entity.sensitivity));
    let remaining=SEARCH_PAGE_CHARS;
    const snippets:MemorySnippet[]=[];
    const ids=searchIdentifiers(query);
    for (const [index,{entity,chunk,missing}] of allowed.entries()) {
      const body=memoryText(entity.payload);
      const visible=chunk && body.includes(chunk) ? chunk : body;
      const {text,complete}=searchWindow(body,visible,true,remaining,
        allowed.length-index-1,()=>evidenceOffset(visible,ids));
      // A hit in the tail of a 60k note must not force the LLM to read from
      // offset zero blindly. Only advertise a source offset if exact text occurs
      // in the saved body, never fabricate coordinates for derived text/OCR.
      const sourceOffset=!complete && text ? body.indexOf(text) : -1;
      remaining-=text.length;
      snippets.push({
        id:entity.id, ...noteTimes(entity,complete),
        ...(typeof entity.record_version==="number"?{version:entity.record_version}:{}),
        title:(entity.title?.trim() || "Без названия").slice(0,160),
        body:text,
        ...(missing?.length ? {notInText:missing} : {}),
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
  repository?: MemoryRepository,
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
    const content = body.slice(offset, offset + count);
    const nextOffset = offset + content.length;
    return {
      id: entity.id, revision: entity.record_version,...noteTimes(entity,offset===0 && nextOffset===body.length),
      title: (entity.title?.trim() || "Без названия").slice(0, 160),
      origin, content, offset, totalChars: body.length, hasMore: nextOffset < body.length,
      ...(nextOffset < body.length ? { nextOffset } : {}),
      source: { recordId: entity.id, sourceRef: entity.source_ref, location: "unknown" },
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
