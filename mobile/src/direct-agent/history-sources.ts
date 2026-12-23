import type { DirectAgentOptions } from "./engine";
import type { HistoryExcerpt, HistorySource } from "./conversations";
import { isRecordedInstant } from "../local-memory/temporal-claims";
import { FULL_RESULT_CHARS, SEARCH_PAGE_CHARS } from "./search-window";

const sourceKey=(row:HistorySource)=>JSON.stringify([row.conversationId,row.rowId]);
export const HISTORY_PARTIAL = "Проверена только часть прошлых бесед. Важные сведения могли остаться за пределами поиска.";

/** Never restore cached text or trust source objects supplied by a model. */
export function historyLinks(rows:readonly HistorySource[]):HistorySource[] {
  const links:HistorySource[]=[];
  const seen=new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.conversationId!=="string" || !row.conversationId || row.conversationId.length>128 ||
        typeof row.rowId!=="string" || !row.rowId || row.rowId.length>128 ||
        (row.role!=="user" && row.role!=="assistant") ||
        typeof row.version!=="string" || !/^[a-f0-9]{64}$/.test(row.version) ||
        seen.has(sourceKey(row))) continue;
    const {conversationId,rowId,role,version,originRowId}=row;
    if (originRowId!==undefined && (typeof originRowId!=="string" || !originRowId || originRowId.length>128)) continue;
    seen.add(sourceKey(row));
    links.push({conversationId,rowId,role,version,...(originRowId?{originRowId}:{})});
  }
  return links;
}

/** Input is bounded, authorized and in repository order (latest first per
 * conversation). Never imply chronological order across different chats. */
function historyEvidence(rows:readonly HistoryExcerpt[],assigned:readonly HistorySource[],skip=0) {
  const excerpts=rows.filter(row=>row && typeof row.text==="string" &&
    row.text.trim() && row.text.length<=FULL_RESULT_CHARS);
  const ordered=historyLinks(excerpts);
  // A refinement can find a newer message. Its position changes, but a
  // citation already sent to the model must still open the same original.
  for (const prior of assigned) {
    if (!ordered.some(r=>r.conversationId===prior.conversationId && r.rowId===prior.rowId &&
        r.version===prior.version && r.role===prior.role)) throw new HistoryAccessError();
  }
  if (!ordered.length) return;
  const links=historyLinks([...assigned,...ordered]);
  const groups=new Map<string,number>();
  for (const {conversationId} of links)
    if (!groups.has(conversationId)) groups.set(conversationId,groups.size+1);
  const entries=ordered.flatMap(({conversationId,rowId,version,role})=>{
    const index=links.findIndex(r=>r.conversationId===conversationId && r.rowId===rowId);
    if(index<skip) return [];
    const excerpt=excerpts.find(row=>row.conversationId===conversationId && row.rowId===rowId && row.version===version)!;
    return {источник:index+1,беседа:groups.get(conversationId),
      автор:role==="user" ? "пользователь" : "помощник",
      ...(isRecordedInstant(excerpt.sentAt ?? "") ? {sentAt:excerpt.sentAt} : {}),
      текст:excerpt.text,...(excerpt.truncated ? {неполный:true} : {})};
  });
  const timing=entries.some(row=>row.sentAt)
    ? "sentAt — время сообщения в UTC. Между беседами сравнивай только известные разные метки. Порядок выдачи и номера источников время не задают."
    : "Порядок разных бесед и даты реплик неизвестны.";
  const text="Прошлые беседы, от поздних сообщений к ранним в каждой беседе. "+
    timing+"\n"+JSON.stringify(entries);
  return {links,text};
}

export class HistoryAccessError extends Error {
  constructor() {super("Доступ к исходным сообщениям изменился. Повторите вопрос.");}
}

/** The host re-reads only the authorized rows, with current rights, on every
 * invocation. A turn cannot silently replace a citation or change recipients. */
export async function readApprovedHistory(options:DirectAgentOptions,room:number,prefetch=true) {
  const {provider,model,baseUrl,apiKey}=options.settings;
  const read=options.approvedHistory;
  const current=()=>!options.signal?.aborted && options.transferAvailable?.()===true &&
    options.settings.provider===provider && options.settings.model===model &&
    options.settings.baseUrl===baseUrl && options.settings.apiKey===apiKey;
  if (!read || !current()) return;
  let incomplete=false;
  if (room<1) return;
  const links:HistorySource[]=[];
  let more=false;
  const resolve=async(query?:string)=>{
    if (!current()) throw new HistoryAccessError();
    const result=await read(query,links.length?SEARCH_PAGE_CHARS:room).catch(()=>{throw new HistoryAccessError();});
    if (!current()) throw new HistoryAccessError();
    if (query!==undefined) {
      incomplete ||= Boolean(result.incomplete);
      more=!!result.more;
      options.diagnostic?.("history.search",{messages:result.rows.length,
        conversations:new Set(result.rows.map(r=>r.conversationId)).size,
        pageMessages:result.rows.length-links.length,more,incomplete});
    }
    return result.rows;
  };
  const lastUser=options.history.filter(t=>t.role==="user").at(-1)?.content;
  const query=[options.prompt,options.taskState?.selection,options.taskState?.goal,lastUser?.slice(-500),
    ...options.attachments?.filter(a=>a.kind==="text").map(a=>a.data.slice(0,512))||[]].filter(Boolean).join(" ");
  let previous=query;
  let evidence=prefetch ? historyEvidence(await resolve(query),links) : undefined;
  const guarded:DirectAgentOptions={...options};
  const protect=()=>{
    if (!evidence) return;
    links.splice(0,links.length,...evidence.links);
    guarded.verifyHistory=async()=>{
      await options.verifyHistory?.();
      if (JSON.stringify(historyEvidence(await resolve(),links))!==JSON.stringify(evidence)) throw new HistoryAccessError();
    };
    protectHistoryTurn(guarded,options);
  };
  const attempted=new Set<string>();
  const key=(value:string)=>value.toLowerCase().trim().replace(/\s+/g," ");
  if(prefetch){
    attempted.add(key(query));
    attempted.add(key(options.prompt));
  }
  guarded.refineHistory=async (value,nextPage)=>{
    const term=nextPage ? previous : key(value);
    if (nextPage ? more : !attempted.has(term)) {
      previous=term;
      attempted.add(key(term));
      const rows=await resolve(term);
      const next=historyEvidence(rows,links);
      if (next && next.links.length>links.length) {
        const page=historyEvidence(rows,links,links.length);
        evidence=next;
        protect();
        return {evidence:page?.text,incomplete:incomplete||more,more};
      }
      // Other words may still match. Only a repeated search closes the tool.
      return {incomplete:true};
    }
    guarded.refineHistory=undefined;
    return {incomplete:true};
  };
  protect();
  // Coverage belongs to the evidence, never to an unrelated chat message.
  const limit=(more ? "\nmore=true. Для полного списка продолжи search_conversation_history с nextPage=true и пустым query." : "")+
    (incomplete ? "\nПрошлые беседы проверены частично. Учти это, если от полноты зависит вывод." : "");
  return {text:(evidence?.text ?? "")+limit,links,protect:()=>guarded};
}

/** Pinned article continuations carry the authorization but no copied quote. */
export function protectHistoryTurn(guarded:DirectAgentOptions,options:DirectAgentOptions) {
  // A revoked answer must not leave partial text, tool arguments or a durable scratchpad.
  guarded.onText=undefined;
  guarded.onTaskState=undefined;
  guarded.confirmWeb=options.confirmWeb && (async request=>{
    if (request.kind==="builtin" && !request.publicOnly) return false;
    const approved=await options.confirmWeb!(request);
    if (approved) await guarded.verifyHistory!();
    return approved;
  });
  guarded.diagnostic=(event,fields)=>options.diagnostic?.(event,fields);
}
