import { foldText, STOP_WORDS, fleetingStem, wordStem } from "../local-memory/query";
import type { ConversationRepository, HistoryExcerpt, HistoryReadScope, HistorySource, WithheldReply } from "./conversations";
import type { DirectAgentOptions } from "./engine";
import type { LiveConversation } from "./chat-store";
import { HistoryAccessError } from "./history-sources";
import { historyGrantActive, type DirectAgentSettings } from "./settings";
import { EXCERPT_CHARS, SEARCH_PAGE_CHARS, SEARCH_PAGE_SIZE, searchWindow } from "./search-window";

const stem = (word:string) => fleetingStem(wordStem(word));
const versionKey=({conversationId,rowId,role,version}:HistorySource)=>JSON.stringify([conversationId,rowId,role,version]);
const terms = (input:string) => new Set((foldText(input.toLowerCase()).match(/[\p{L}\p{N}]{3,}/gu) || [])
  .filter(word=>!STOP_WORDS.has(word)).map(stem));

/** One word shared with a caption cannot identify a previous item.
 * Explicit tool searches remain available for short names and follow-ups. */
export function attachmentMatch(caption:string) {
  const anchors=terms(caption);
  return (candidate:string|Set<string>)=>{
    const words=typeof candidate==="string" ? terms(candidate) : candidate;
    let common=0;
    for (const word of anchors) {
      if (!words.has(word)) continue;
      if (++common>=2 || (/\p{L}/u.test(word) && /\d/.test(word))) return true;
    }
    return false;
  };
}

/** Keep the repository's order. The user's next message comes with a match: it
 * may correct it without repeating a word. Whether it does is for the model.
 * The rank determines membership, never chronology. */
function rank(rows:HistoryExcerpt[], query:Set<string>, matches?:(words:Set<string>)=>boolean) {
  const ranked:{row:HistoryExcerpt;score:number}[]=[];
  let later:HistoryExcerpt|undefined;
  for (const row of rows) {
    const words=terms(row.text);
    let score=0;
    for (const term of query) if (words.has(term)) score++;
    if (score && (!matches || matches(words))) {
      ranked.push({row,score});
      if (later?.conversationId===row.conversationId) ranked.push({row:later,score});
    }
    if (row.role==="user") later=row;
  }
  // Two identical purchases in different messages have separate provenance.
  // The next message may also be a match itself. Count that message only once.
  return [...new Set(ranked.sort((a,b)=>b.score-a.score).map(hit=>hit.row))];
}

function select(hits:HistoryExcerpt[], query:Set<string>, selected:Map<HistoryExcerpt,HistoryExcerpt>, room:number) {
  const page=hits.slice(0,SEARCH_PAGE_SIZE);
  let added=0;
  for (const [index,row] of page.entries()) {
    const needed=Math.min(row.text.length,EXCERPT_CHARS);
    if (room<needed) continue;
    const reserve=Math.min(page.length-index-1,Math.floor((room-needed)/EXCERPT_CHARS));
    const {text,complete,start}=searchWindow(row.text,row.text,true,room,reserve,()=>{
      for (const match of foldText(row.text.toLowerCase()).matchAll(/[\p{L}\p{N}]{3,}/gu))
        if (query.has(stem(match[0]))) return match.index;
      return 0;
    });
    if (!text.trim()) continue;
    selected.set(row,complete ? row : {...row,text,truncated:true,startChar:start});
    room-=text.length;
    added++;
  }
  return {more:added>0 && hits.length>added,incomplete:hits.length>0 && !added};
}

/** One in-memory candidate set for the lifetime of an accepted turn.
 * Never use a cached excerpt as proof that the original is still available. */
export function historyForTurn(input:{
  attachmentCaption?:string;
  profile:string; currentId:string; settings:DirectAgentSettings; repository:ConversationRepository;
  signal:AbortSignal; active:()=>boolean; conversations:()=>readonly LiveConversation[];
  verifyNotes?:DirectAgentOptions["verifyNotes"]; currentNotes?:DirectAgentOptions["currentNotes"];
}) {
  const {profile,currentId,settings,repository,signal,active,conversations}=input;
  if (!settings.allowHistory || !repository.readHistory || !repository.readHistorySource) return;
  const {readHistory,readHistorySource}=repository;
  const versions=new Map<string,string>();
  const canRead:HistoryReadScope["canRead"]=(owner,id,rowId)=>{
    if (owner!==profile || !active() || signal.aborted || currentId===id) return false;
    const c=conversations().find(chat=>chat.id===id);
    return !!c && !c.deleting && !c.busy && !c.excludeFromHistory && c.updatedAt===versions.get(id) &&
      (!rowId || c.rows.some(r=>r.id===rowId));
  };
  let candidates:HistoryExcerpt[]|undefined;
  const withheldReplies:WithheldReply[]=[];
  let withheld=0;
  const picked=new Map<HistoryExcerpt,HistoryExcerpt>();
  let selected:HistoryExcerpt[]=[];
  let previous:string|undefined;
  let hits:HistoryExcerpt[]=[];
  let more=false;
  let incomplete=false;
  let scope:HistoryReadScope|undefined;
  const check=async()=>{
    if (!active() || signal.aborted || !await historyGrantActive(profile,settings) || !active())
      throw new HistoryAccessError();
    if (!scope) {
      // Pin the same eligible chats for replay and new searches after consent.
      for (const chat of conversations()) {
        if (chat.id===currentId || chat.excludeFromHistory || chat.deleting || chat.busy) continue;
        versions.set(chat.id,chat.updatedAt);
      }
      scope={currentId,signal,canRead,conversationIds:[...versions.keys()],versions};
    }
    return scope;
  };
  /** An answer is reused only while every note behind it is open to the assistant. */
  const notesCurrent=async(rows:readonly HistoryExcerpt[])=>{
    const refs=rows.flatMap(row=>row.noteSources??[]);
    if (!refs.length) return true;
    if (!input.verifyNotes) return false;
    try { await input.verifyNotes(refs); return true; } catch { return false; }
  };
  /** Once per turn, before anything is chosen. An answer whose notes have changed goes with a mark and
   * from now on depends on their present versions. The question of a hidden answer says that it was answered. */
  const settle=async(rows:HistoryExcerpt[])=>{
    const readable=new Set(rows.map(versionKey));
    const refs=rows.flatMap(row=>row.noteSources??[]);
    const now=refs.length && input.currentNotes ? await input.currentNotes(refs).catch(()=>undefined) : undefined;
    const settled:HistoryExcerpt[]=[];
    let hidden:string|undefined, at=0;
    for (const row of rows) {
      const own=now?.slice(at,at+(row.noteSources?.length??0));
      at+=row.noteSources?.length??0;
      const open=!row.noteSources || !!own && own.every(note=>note);
      if (row.role==="user") {
        settled.push(hidden===row.conversationId && !row.marks?.includes("answer_hidden")
          ? {...row,marks:[...row.marks??[],"answer_hidden"]} : row);
        hidden=undefined;
        continue;
      }
      if (!open || row.historySources?.some(link=>!readable.has(versionKey(link)))) hidden=row.conversationId;
      const sources=open && own?.length ? own.map(note=>note!.source) : row.noteSources;
      settled.push({...row,...(sources ? {noteSources:sources} : {}),
        ...(open && own?.some(note=>note!.changed) ? {marks:[...row.marks??[],"changed" as const]} : {})});
    }
    return settled;
  };
  const withCurrentNotes=async(rows:HistoryExcerpt[])=>{
    if (await notesCurrent(rows)) return rows;
    const current:HistoryExcerpt[]=[];
    for (const row of rows) if (await notesCurrent([row])) current.push(row);
    return current;
  };
  const verifyOriginals=async(access:HistoryReadScope,rows:readonly (HistorySource|HistoryExcerpt)[])=>{
    // One flat batch. Never follow links on the originals returned by this read.
    const required=new Map<string,HistorySource|HistoryExcerpt>();
    for (const row of rows) {
      if ("historySources" in row) for (const link of row.historySources??[]) {
        if (!required.has(versionKey(link))) required.set(versionKey(link),link);
      }
      required.set(versionKey(row),row);
    }
    const refs=[...required.values()];
    const batch=refs.length>1 && repository.readHistorySources
      ? new Map((await repository.readHistorySources(access,refs)).map(r=>[versionKey(r),r])) : undefined;
    for (const row of refs) {
      if (!canRead(profile,row.conversationId,row.rowId)) throw new HistoryAccessError();
      const original=batch ? batch.get(versionKey(row))
        : await readHistorySource(access,row);
      if (!original || original.conversationId!==row.conversationId || original.rowId!==row.rowId ||
          original.version!==row.version || original.role!==row.role) throw new HistoryAccessError();
      if ("text" in row && (original.sentAt!==row.sentAt ||
          original.text.slice(row.startChar??0,(row.startChar??0)+row.text.length)!==row.text)) throw new HistoryAccessError();
    }
    await check();
    if (refs.some(r=>!canRead(profile,r.conversationId,r.rowId))) throw new HistoryAccessError();
  };
  const verifyPreviousReplies:NonNullable<DirectAgentOptions["verifyPreviousReplies"]>=async replies=>{
    const present=()=>{
      const current=conversations().find(chat=>chat.id===currentId && !chat.deleting);
      return current && replies.every(reply=>current.rows.some(r=>r.id===reply.rowId && r.role==="assistant" &&
        r.historySources===reply.sources && !r.incompleteHistorySources && !r.inboxTriageResult));
    };
    const access=await check();
    if (!present()) throw new HistoryAccessError();
    await verifyOriginals(access,replies.flatMap(reply=>reply.sources));
    if (!present()) throw new HistoryAccessError();
  };
  const approvedHistory=async(query?:string,room=SEARCH_PAGE_CHARS)=>{
    const access=await check();
    if (query!==undefined) {
      const words=terms(query);
      const matches=!candidates && input.attachmentCaption ? attachmentMatch(input.attachmentCaption) : undefined;
      if (words.size && !candidates) {
        candidates=[];
        for await (const page of readHistory(access)) {
          if (!active() || signal.aborted) throw new HistoryAccessError();
          candidates.push(...page.excerpts);
          withheldReplies.push(...page.withheld??[]);
          incomplete ||= page.incomplete;
        }
        candidates=await settle(candidates);
      }
      if (selected.some(r=>!canRead(profile,r.conversationId,r.rowId))) throw new HistoryAccessError();
      const available=(candidates||[]).filter(r=>canRead(profile,r.conversationId,r.rowId));
      // Continue the same ranking and attachment rule on later pages.
      if (query!==previous) {
        const ranked=rank(available,words,matches);
        // A missing background message withholds this answer only. It need
        // not match the query and must not consume a result slot.
        const readable=new Set(available.map(versionKey));
        hits=await withCurrentNotes(ranked.filter(r=>!r.historySources ||
          r.historySources.every(link=>readable.has(versionKey(link)))));
        // A lock or a stop also fails the note check. It is not a changed note.
        await check();
        withheld=ranked.length-hits.length+withheldReplies.filter(reply=>{
          if (!canRead(profile,reply.conversationId)) return false;
          const found=terms(reply.text);
          return [...words].some(word=>found.has(word)) && (!matches || matches(found));
        }).length;
      }
      previous=query;
      hits=hits.filter(r=>!picked.has(r) && canRead(profile,r.conversationId,r.rowId));
      const result=select(hits,words,picked,Math.min(room,SEARCH_PAGE_CHARS));
      more=result.more;
      incomplete ||= result.incomplete;
      selected=available.flatMap(row=>picked.get(row) ?? []);
    }
    await verifyOriginals(access,selected);
    return {rows:selected,more,incomplete:incomplete || selected.some(r=>r.truncated),withheld};
  };
  return {approvedHistory,verifyPreviousReplies};
}
