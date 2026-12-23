import { checkedPage } from "./helpers";
import { calendarMentions } from "../../local-memory/temporal-claims";
import type { DirectAgentOptions } from "../engine";
import { sourceLabel, type UsedNote } from "../context";
import type { MemorySnippet } from "../memory";
import type { ChatNoteSource, ChatArticlePage, ChatMemoryRef } from "../conversations";
import type { ChatMoveProposal } from "../move-proposal";
import type { ChatSectionProposal } from "../section-actions";
import type { DuplicateCandidateGroup } from "../../local-memory/agent-catalog";
import type { VerifiedDuplicateMergeRequest } from "../duplicate-merge-gate";
import type { ContextCandidate } from "../conversation-context";
import type { SavedArticleIntent } from "../article-selection";
import { createArticleReadCoverage, type NoteReadOrigin } from "../article-read-coverage";
import { createWebTools } from "../web-tools";
import { beginTask,recordEvidence } from "../task-state";
import type { TaskState,TaskEvidence } from "../task-state";
import { webPreference } from "../dialogue";

/** One independent, per-LLM-turn state. Nothing is cached across turns. */
export function createTurnState(options:DirectAgentOptions,sources:string[],
  notes:MemorySnippet[],initialUsed:UsedNote[]){
  // Keep the dependencies of every payload, including earlier results for
  // the same note. A later lookup must not silently replace an older version.
  function trackNote(n:Omit<ChatNoteSource,"version"> & {version?:number}) {
    if(!options.verifyNotes) return;
    if(!n.id || typeof n.version!=="number" || !Number.isSafeInteger(n.version) || n.version<1)
      throw new Error("missing_memory_source");
    if(!options.noteSources?.length) {
      const diagnostic=options.diagnostic;
      options.diagnostic=(event,fields)=>diagnostic?.(event,fields);
    }
    const refs=options.noteSources ??= [];
    const prior=refs.find(r=>r.id===n.id && r.version===n.version &&
      r.event?.id===n.event?.id && r.event?.version===n.event?.version &&
      r.segment?.segmentId===n.segment?.segmentId && r.segment?.extractionId===n.segment?.extractionId &&
      r.segment?.attachmentId===n.segment?.attachmentId && r.segment?.sourceVersion===n.segment?.sourceVersion);
    if(prior) {
      // A fresh read in this turn renews the reference. Repeating an
      // earlier answer alone must not extend the history window.
      if(!n.originRowId) delete prior.originRowId;
      return;
    }
    refs.push({id:n.id,version:n.version,...(n.event?{event:n.event}:{}),...(n.segment?{segment:n.segment}:{}),
      ...(n.originRowId?{originRowId:n.originRowId}:{})});
  }
  for(const row of options.history) row.noteSources?.forEach(trackNote);
  notes.forEach(trackNote);
  const web = createWebTools(options, sources, notes);
  // Every label names one immutable, already disclosed locator. Keep the
  // authorisation dependencies above independent from the display selection.
  const used = new Map(initialUsed.map((n,i) => [sourceLabel(i+1), n]));
  let nextLabel=initialUsed.length;
  function rememberSource(note:UsedNote) {
    for(const [label,prior] of used) {
      if(prior.id===note.id && prior.version===note.version &&
         JSON.stringify([prior.range,prior.event,prior.segment])===JSON.stringify([note.range,note.event,note.segment]))
        return label;
    }
    const label=sourceLabel(++nextLabel);
    used.set(label,note);
    return label;
  }
  function forgetSource(id:string) {
    for(const [label,source] of used)if(source.id===id)used.delete(label);
    readNotes.delete(id);
  }
  // IDs/versions are admitted ONLY from verified current-turn memory readers.
  // The model cannot invent a record ID and submit it directly to a move tool.
  const noteHandles = new Map<string,number>();
  function admitNoteHandle(n:{id:string;version?:number}) {
    if(typeof n.id==="string" && /^[A-Za-z0-9:_-]{1,128}$/.test(n.id) &&
       Number.isSafeInteger(n.version) && (n.version??0)>0)
      noteHandles.set(n.id,n.version!);
  }
  notes.forEach(admitNoteHandle);
  let movePreview:ChatMoveProposal|undefined;
  const duplicateGroups:DuplicateCandidateGroup[]=[];
  let duplicateMergePreview:VerifiedDuplicateMergeRequest|undefined;
  let sectionPreview:ChatSectionProposal|undefined;
  let contextCandidate:ContextCandidate|undefined;
  // Derived from this turn's ACL/version-checked reads; NEVER persisted as source truth.
  const articleCoverage = createArticleReadCoverage();
  const readNotes = new Set<string>();
  // A model turn only keeps ACL-scoped handles returned by the existing local
  // visual search. The bytes/vectors never go into LLM tools or TaskState.
  const photoMatches: ChatMemoryRef[] = [];
  let photoRecovery: "model" | "import" | "prepare" | undefined;
  let photoLookups = 0;
  let state:TaskState = { ...beginTask(options.taskState, options.prompt), webPreference: webPreference(options) };
  const protectedTurn = () => Boolean(options.verifyHistory || options.noteSources?.length);
  const emit = () => { if (!protectedTurn()) options.onTaskState?.(state); };
  const observe = (e: TaskEvidence) => { state = { ...recordEvidence(state, e), webPreference: state.webPreference }; emit(); };
  const fingerprint = (p: { title: string; body: string; section?: string; newSection?: string; kind?: string; person?: string; date?: string }) => JSON.stringify([p.title, p.body, p.section, p.newSection, p.kind, p.person, p.date]);
  const pending = new Map((options.pendingNotes || []).map(n => [fingerprint(n), n.id as string | undefined]));
  const proposalIds = new Set<string>();
  // 9T1: one request/turn uses a fixed local calendar anchor; never an extra agent runtime.
  const articleClock = new Date();
  const articleRequests = new Set<string>();
  // Retain the checked window and cursor in the encrypted conversation.
  let persistedArticle: ChatArticlePage | undefined;
  let articleFilterKey: string | undefined;
  let articlePrefix:{id:string;version:number}[]|undefined;
  let mixedArticleFilters = false;
  let usedSelectedArticleTool = false;
  async function readArticleSelection(
    intent: SavedArticleIntent, cursor?: {beforeCreatedAt:string;beforeId:string},
  ): Promise<Record<string, unknown>> {
    const key = JSON.stringify([intent.topic,intent.dateMode,intent.savedFrom,intent.savedBefore,
      cursor?.beforeCreatedAt??null,cursor?.beforeId??null]);
    if (articleRequests.has(key)) return { error:"article_page_already_requested" };
    articleRequests.add(key);
    options.status?.("Выбираю сохранённые статьи");
    const filterKey=JSON.stringify([intent.topic,intent.dateMode,intent.savedFrom,intent.savedBefore]);
    const prior=persistedArticle || options.articleContinuation;
    if(cursor && (!prior || !prior.nextCursor || prior.nextCursor.beforeId!==cursor.beforeId ||
        prior.nextCursor.beforeCreatedAt!==cursor.beforeCreatedAt ||
        JSON.stringify([prior.topic||"ai",prior.dateMode||"saved",prior.savedFrom,prior.savedBefore])!==filterKey))
      return {error:"invalid_article_cursor"};
    const anchor=cursor && !persistedArticle ? options.articleAnchor : undefined;
    const initialPrefix=anchor?.prefix ?? (prior?.previous || prior?.partialOrder ? undefined : prior?.selected);
    const previous=cursor ? (persistedArticle ? articlePrefix : initialPrefix) : undefined;
    const page=await options.selectArticles!(intent,cursor && previous?.length ? {...cursor,previous}:cursor);
    if(page.scope!=="standard_active_saved_links" || !Array.isArray(page.records) ||
       page.records.length>8 || !Number.isSafeInteger(page.count) || page.count<page.records.length)
      return {error:"invalid_article_reader_result"};
    const checked=checkedPage(previous||[],page.records,page.hasMore,page.nextCursor?.beforeId,true);
    if(!checked || (page.hasMore && page.nextCursor?.beforeCreatedAt!==checked.fresh.at(-1)?.createdAt))
      return {error:"invalid_article_page_order"};
    checked.added.forEach(trackNote);
    const partialOrder=cursor && (persistedArticle ? persistedArticle.partialOrder : !anchor);
    articlePrefix=partialOrder ? undefined : checked.records;
    if (articleFilterKey !== undefined && articleFilterKey !== filterKey) mixedArticleFilters=true;
    articleFilterKey=filterKey;
    if (!mixedArticleFilters) {
      persistedArticle={
        kind:intent.topic==="ai" ? "saved_ai_links" : "saved_topic_links",
        ...(intent.dateMode==="published" ? {dateMode:"published" as const} : {}),
        ...(intent.topic==="ai" ? {} : {topic:intent.topic,queryTerms:intent.queryTerms}),
        savedFrom:intent.savedFrom,savedBefore:intent.savedBefore,
        startLocal:intent.startLocal,endLocal:intent.endLocal,
        ...(page.nextCursor ? {nextCursor:page.nextCursor} : {}),
        ...(partialOrder?{partialOrder:true as const}:anchor?{
          previous:{version:1 as const,conversationId:anchor.conversationId,rowId:anchor.rowId,offset:anchor.prefix.length}
        }:cursor && persistedArticle?.previous?{previous:persistedArticle.previous}:{}),
        selected:cursor && persistedArticle?.selected ? [...persistedArticle.selected,...checked.added] : checked.added,
      };
    } else persistedArticle=undefined;
    return {scope:page.scope,matchMode:page.matchMode,count:page.count,metadataCoverage:partialOrder || checked.fresh.length!==page.records.length ? "partial" : page.metadataCoverage||"partial",
      records:checked.fresh.map(n=>({
        id:n.id,version:n.version,title:n.title.slice(0,160),
        section:n.section.slice(0,80),createdAt:n.createdAt,
        ...(n.publicationDay ? {publicationDay:n.publicationDay} : {}),
        ...(n.duplicateCount!==undefined ? {duplicateCount:n.duplicateCount} : {}),
      })),
      hasMore:page.hasMore,...(page.nextCursor ? {nextCursor:page.nextCursor} : {}),
      ...(page.unknownPublicationCount!==undefined
        ? {unknownPublicationCount:page.unknownPublicationCount} : {}),
      selection:{topic:intent.topic,dateMode:intent.dateMode,fromLocal:intent.startLocal,
        throughLocal:intent.endLocal,dateEvidence:intent.dateMode==="published"
          ? "html_meta_source_claim" : "local_save_time"},
      contentIncluded:false};
  }

  // Selection handles are already persisted by the encrypted conversation writer.
  // Never accept a record ID supplied by the model for selection-specific tools.
  const selectedArticleHandles = () => {
    const selected=persistedArticle ? (persistedArticle.selected||[]) :
      (options.articleSelection?.selected||[]);
    if(!selected.length || selected.length>24 || selected.some(n=>!n ||
        !/^[A-Za-z0-9:_-]{1,128}$/.test(n.id) ||
        !Number.isSafeInteger(n.version) || n.version<1 ||
        selected.filter(m=>m.id===n.id).length!==1)) return undefined;
    return selected;
  };
  // Ordinary notes, batch selection and later chunks share the versioned reader
  // and evidence contract. A chunk at the end is NOT proof earlier chunks were read.
  const verifiedNoteRead = async (
    handle:{id:string;version:number}, offset:number, budget:number,
  ) => {
    if(options.signal?.aborted)throw new Error("aborted");
    const result=await options.read!(handle.id,handle.version,offset,budget);
    if(options.signal?.aborted)throw new Error("aborted");
    const evidence=result.evidence as Record<string,unknown>|undefined;
    const content=result.content, total=result.totalChars;
    const end=typeof content==="string" ? offset+content.length : -1;
    if(result.id!==handle.id || result.revision!==handle.version ||
        typeof result.title!=="string" || typeof content!=="string" ||
        !Number.isSafeInteger(total) || Number(total)<0 ||
        !Number.isSafeInteger(result.offset) || result.offset!==offset ||
        offset>Number(total) || content.length>budget || end>Number(total) ||
        (content.length===0 && Number(total)>0) ||
        typeof result.hasMore!=="boolean" ||
        result.hasMore!==(end<Number(total)) ||
        (result.hasMore && (result.nextOffset!==end || end===offset)) ||
        !evidence || evidence.recordId!==handle.id ||
        evidence.recordVersion!==handle.version ||
        evidence.startChar!==offset || evidence.endChar!==end ||
        evidence.coverage!==(offset===0&&end===total?"complete":"excerpt"))
      throw new Error("invalid_note_read_evidence");
    // Narrow unknown fields only AFTER the complete source/evidence contract passed.
    const verified = result as typeof result & {
      id:string;revision:number;title:string;content:string;offset:number;
      totalChars:number;hasMore:boolean;nextOffset?:number;
      evidence:Record<string,unknown>;origin?:NoteReadOrigin;
      noteCreatedAt?:unknown;versionRecordedAt?:unknown;noteEventDate?:unknown;
    };
    trackNote(handle);
    articleCoverage.record(handle,{origin:verified.origin,offset:verified.offset,content:verified.content,
      totalChars:verified.totalChars,hasMore:verified.hasMore,title:verified.title});
    const readCoverage=articleCoverage.summary([handle]).entries[0].status;
    const readable=readCoverage!=="link_only"&&readCoverage!=="empty_saved_note";
    const containsText=verified.origin?.textRanges?.some(r=>r.startChar<end&&r.endChar>offset)??true;
    let linkAs:string|undefined;
    if(readable && containsText && content.trim()){
      const range=offset>0||verified.hasMore ? {startChar:offset,endChar:end} : undefined;
      linkAs=rememberSource({...handle,title:verified.title.slice(0,160),via:"assistant",
        ...(range?{range}:{})});
      readNotes.add(handle.id);
    }
    return {...verified,readCoverage,...(linkAs?{linkAs}:{})};
  };
  // Only the two authorized selectors supply handles. Every individual read
  // has the same ACL, version, cancellation and evidence checks as a single note.
  async function verifiedBatch(chosen:{id:string;version:number}[],start:number,budget:number,
    {window,includeNoteTimes=false}:{window?:{from:string;before:string};includeNoteTimes?:boolean}={}) {
    const entries:Array<Record<string,unknown>>=[];
    for(const [localIndex,handle] of chosen.entries()){
      const selectedIndex=start+localIndex;
      if(options.signal?.aborted)throw new Error("aborted");
      try {
        const result=await verifiedNoteRead(handle,0,budget);
        const evidence=result.evidence;
        const content=result.content, total=result.totalChars;
        const status=result.readCoverage;
        entries.push({selectedIndex,id:handle.id,version:handle.version,status,
          title:result.title.slice(0,160),content,origin:result.origin,...(result.linkAs?{linkAs:result.linkAs}:{}),
          totalChars:total,hasMore:result.hasMore,evidence,
          ...(window?{calendar:calendarMentions(result,window.from,window.before)}:{}),
          ...(includeNoteTimes && typeof result.noteEventDate==="string"?{noteEventDate:result.noteEventDate}:{}),
          ...(includeNoteTimes && typeof result.noteCreatedAt==="string"?{noteCreatedAt:result.noteCreatedAt}:{}),
          // Do not duplicate an unchanged instant across a long list. Preserve
          // both timestamps for existing period reads and every different version.
          ...(includeNoteTimes && (window || result.versionRecordedAt!==result.noteCreatedAt) &&
            typeof result.versionRecordedAt==="string"?{versionRecordedAt:result.versionRecordedAt}:{}),
          ...(result.hasMore?{nextOffset:result.nextOffset}:{})});
      }catch(e){
        if(options.signal?.aborted)throw e;
        const message=(e as Error)?.message;
        if(message==="memory_read_not_available" || message==="stale_memory_version" ||
            message==="memory_read_not_available_or_stale"){
          articleCoverage.unavailable(handle);
          forgetSource(handle.id);
          entries.push({selectedIndex,id:handle.id,version:handle.version,status:"not_available_or_stale"});
        }else throw e; // AppLock, damaged evidence and cancellation fail closed.
      }
    }
    return {
      readTextCount:entries.filter(n=>n.status==="partial_saved_note"||
          n.status==="complete_saved_note_text").length,
      partialCount:entries.filter(n=>n.status==="partial_saved_note").length,
      linkOnlyCount:entries.filter(n=>n.status==="link_only").length,
      unavailableCount:entries.filter(n=>n.status==="not_available_or_stale").length,
      entries};
  }
  return {
    verifiedBatch,web,used,rememberSource,forgetSource,trackNote,protectedTurn,noteHandles,admitNoteHandle,duplicateGroups,articleCoverage,readNotes,
    askedForClarification: false,
    photoMatches,emit,observe,fingerprint,pending,proposalIds,
    articleClock,articleRequests,readArticleSelection,selectedArticleHandles,verifiedNoteRead,
    get duplicateMergePreview(){return duplicateMergePreview;},
    set duplicateMergePreview(v:VerifiedDuplicateMergeRequest|undefined){duplicateMergePreview=v;},
    get movePreview(){return movePreview;},
    set movePreview(v:ChatMoveProposal|undefined){movePreview=v;},
    get sectionPreview(){return sectionPreview;},
    set sectionPreview(v:ChatSectionProposal|undefined){sectionPreview=v;},
    get contextCandidate(){return contextCandidate;},
    set contextCandidate(v:ContextCandidate|undefined){contextCandidate=v;},
    get photoRecovery(){return photoRecovery;},
    set photoRecovery(v:"model"|"import"|"prepare"|undefined){photoRecovery=v;},
    get photoLookups(){return photoLookups;},
    set photoLookups(v:number){photoLookups=v;},
    get state(){return state;},
    set state(v:TaskState){state=v;},
    get persistedArticle(){return persistedArticle;},
    get mixedArticleFilters(){return mixedArticleFilters;},
    set mixedArticleFilters(v:boolean){mixedArticleFilters=v;},
    get usedSelectedArticleTool(){return usedSelectedArticleTool;},
    set usedSelectedArticleTool(v:boolean){usedSelectedArticleTool=v;},
  };
}
