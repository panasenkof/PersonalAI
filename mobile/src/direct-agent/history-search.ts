import { foldText, STOP_WORDS, wordStem } from "../local-memory/query";
import type { ConversationRepository, HistoryExcerpt, HistoryReadScope } from "./conversations";
import type { LiveConversation } from "./chat-store";
import { HISTORY_CHARS, HISTORY_LIMIT, HistoryAccessError } from "./history-sources";
import { historyGrantActive, type DirectAgentSettings } from "./settings";

export const HISTORY_SCAN_MS = 750;
const terms = (input:string) => new Set((foldText(input.toLowerCase()).match(/[\p{L}\p{N}]{3,}/gu) || [])
  .filter(word=>!STOP_WORDS.has(word)).map(wordStem));

/** Provisional hits are not citations. Keep the independent ACL/version
 * dependencies of every payload, including hits not shown below the answer. */
export function replyMentions(answer:string) {
  const anchors=terms(answer);
  return (candidate:string)=>{
    const words=terms(candidate);
    for(const word of anchors) if(words.has(word)) return true;
    return false;
  };
}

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

/** Keep the repository's order, even when a later correction only refers to
 * the previous message. The rank determines membership, never chronology. */
function select(rows:HistoryExcerpt[], query:Set<string>, selected:HistoryExcerpt[], room:number, matches?:(words:Set<string>)=>boolean) {
  const ranked:{row:HistoryExcerpt;score:number}[]=[];
  let later:HistoryExcerpt|undefined;
  for (const row of rows) {
    const words=terms(row.text);
    let score=0;
    for (const term of query) if (words.has(term)) score++;
    if (score && (!matches || matches(words))) {
      if (later?.conversationId===row.conversationId && later.role==="user" &&
          /^(?:нет[, ]|ошиб|поправ|уточн|исправ|точнее|actually\b|correction\b)/iu.test(later.text.trim()))
        ranked.push({row:later,score:score+1});
      ranked.push({row,score});
    }
    if (row.role==="user") later=row;
  }
  const picked=new Set<HistoryExcerpt>(selected);
  const known=new Set(selected.map(r=>r.role+"\n"+r.text));
  let incomplete=false;
  for (const {row} of ranked.sort((a,b)=>b.score-a.score)) {
    const key=row.role+"\n"+row.text;
    if (known.has(key)) continue;
    if (picked.size===HISTORY_LIMIT || room<row.text.length) {incomplete=true;continue;}
    known.add(key);
    picked.add(row);
    room-=row.text.length;
  }
  return {matches:rows.filter(r=>picked.has(r)),incomplete};
}

/** One bounded, in-memory candidate set for the lifetime of an accepted turn.
 * Never use a cached excerpt as proof that the original is still available. */
export function historyForTurn(input:{
  attachmentCaption?:string;
  profile:string; currentId:string; settings:DirectAgentSettings; repository:ConversationRepository;
  signal:AbortSignal; active:()=>boolean; conversations:()=>readonly LiveConversation[];
}) {
  const {profile,currentId,settings,repository,signal,active,conversations}=input;
  if (!settings.allowHistory || !repository.readHistory || !repository.readHistorySource) return;
  const {readHistory,readHistorySource}=repository;
  const versions=new Map<string,string>();
  const canRead:HistoryReadScope["canRead"]=(owner,id,rowId)=>{
    if (owner!==profile || !active() || signal.aborted || currentId===id) return false;
    const c=conversations().find(chat=>chat.id===id);
    return !!c && !c.excludeFromHistory && c.updatedAt===versions.get(id) &&
      (!rowId || c.rows.some(r=>r.id===rowId));
  };
  let candidates:HistoryExcerpt[]|undefined;
  let selected:HistoryExcerpt[]=[];
  let incomplete=false;
  return async (query?:string,room=HISTORY_LIMIT*HISTORY_CHARS)=>{
    const check=async()=>{
      if (!active() || signal.aborted || !await historyGrantActive(profile,settings) || !active())
        throw new HistoryAccessError();
    };
    await check();
    const scope={currentId,signal,canRead,conversationIds:[...versions.keys()],versions};
    if (query!==undefined) {
      const words=terms(query);
      const matches=!candidates && input.attachmentCaption ? attachmentMatch(input.attachmentCaption) : undefined;
      if (words.size && !candidates) {
        const start=Date.now();
        candidates=[];
        for (const chat of conversations()) {
          if (chat.id===currentId || chat.excludeFromHistory || chat.deleting || chat.busy) continue;
          versions.set(chat.id,chat.updatedAt);
        }
        scope.conversationIds=[...versions.keys()];
        for await (const page of readHistory(scope)) {
          if (Date.now()-start>HISTORY_SCAN_MS) { incomplete=true;break; }
          candidates.push(...page.excerpts);
          incomplete ||= page.incomplete;
        }
      }
      if (selected.some(r=>!canRead(profile,r.conversationId,r.rowId))) throw new HistoryAccessError();
      const result=select((candidates||[]).filter(r=>canRead(profile,r.conversationId,r.rowId)),words,selected,
        room-selected.reduce((sum,r)=>sum+r.text.length,0),matches);
      incomplete ||= result.incomplete;
      selected=result.matches;
    }
    const rows:HistoryExcerpt[]=[];
    for (const row of selected) {
      if (!canRead(profile,row.conversationId,row.rowId)) throw new HistoryAccessError();
      const original=await readHistorySource(scope,row);
      if (!original || original.version!==row.version || original.role!==row.role ||
          !original.text.startsWith(row.text)) throw new HistoryAccessError();
      rows.push(row);
    }
    await check();
    if (rows.some(r=>!canRead(profile,r.conversationId,r.rowId))) throw new HistoryAccessError();
    return {rows,incomplete};
  };
}
