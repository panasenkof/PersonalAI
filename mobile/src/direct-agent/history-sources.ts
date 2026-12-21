import type { DirectAgentOptions } from "./engine";
import type { HistoryExcerpt, HistorySource } from "./conversations";
import { isRecordedInstant } from "../local-memory/temporal-claims";

export const HISTORY_CHARS = 480;
export const HISTORY_LIMIT = 5;
export const HISTORY_PARTIAL = "Проверена только часть прошлых бесед. Важные сведения могли остаться за пределами поиска.";

/** Never restore cached text or trust source objects supplied by a model. */
export function historyLinks(rows:readonly HistorySource[]):HistorySource[] {
  const links:HistorySource[]=[];
  for (const row of rows) {
    if (!row || typeof row.conversationId!=="string" || !row.conversationId || row.conversationId.length>128 ||
        typeof row.rowId!=="string" || !row.rowId || row.rowId.length>128 ||
        (row.role!=="user" && row.role!=="assistant") ||
        typeof row.version!=="string" || !/^[a-f0-9]{64}$/.test(row.version) ||
        links.some(link=>link.conversationId===row.conversationId && link.rowId===row.rowId)) continue;
    const {conversationId,rowId,role,version}=row;
    links.push({conversationId,rowId,role,version});
    if (links.length===HISTORY_LIMIT) break;
  }
  return links;
}

/** Input is bounded, authorized and in repository order (latest first per
 * conversation). Never imply chronological order across different chats. */
function historyEvidence(rows:readonly HistoryExcerpt[],assigned:readonly HistorySource[]) {
  const excerpts=rows.filter(row=>row && typeof row.text==="string" &&
    row.text.trim() && row.text.length<=HISTORY_CHARS);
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
  const entries=ordered.map(({conversationId,rowId,version,role})=>{
    const index=links.findIndex(r=>r.conversationId===conversationId && r.rowId===rowId);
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
  const resolve=async(query?:string)=>{
    if (!current()) throw new HistoryAccessError();
    const result=await read(query,room).catch(()=>{throw new HistoryAccessError();});
    if (!current()) throw new HistoryAccessError();
    incomplete ||= Boolean(result.incomplete);
    return historyEvidence(result.rows,links);
  };
  const lastUser=options.history.filter(t=>t.role==="user").at(-1)?.content;
  const query=[options.prompt,options.taskState?.selection,options.taskState?.goal,lastUser?.slice(-500),
    ...options.attachments?.filter(a=>a.kind==="text").map(a=>a.data.slice(0,512))||[]].filter(Boolean).join(" ");
  let evidence=prefetch ? await resolve(query) : undefined;
  const guarded:DirectAgentOptions={...options};
  const protect=()=>{
    if (!evidence) return;
    if (evidence.links.length===HISTORY_LIMIT) guarded.refineHistory=undefined;
    links.splice(0,links.length,...evidence.links);
    guarded.verifyHistory=async()=>{
      if (JSON.stringify(await resolve())!==JSON.stringify(evidence)) throw new HistoryAccessError();
    };
    protectHistoryTurn(guarded,options);
  };
  const attempted=new Set<string>();
  const key=(value:string)=>value.toLowerCase().trim().replace(/\s+/g," ");
  if(prefetch){
    attempted.add(key(query));
    attempted.add(key(options.prompt));
  }
  guarded.refineHistory=async value=>{
    const term=key(value);
    if (!attempted.has(term) && links.length<HISTORY_LIMIT) {
      attempted.add(term);
      const next=await resolve(term);
      if (next && next.links.length>links.length) {
        evidence=next;
        protect();
        return {evidence:next.text,incomplete};
      }
    }
    guarded.refineHistory=undefined;
    return {incomplete:true};
  };
  protect();
  // Coverage belongs to the evidence, never to an unrelated chat message.
  const limit=incomplete && evidence ? "\nВыборка неполная. Уточни границы, только если они влияют на вывод." : "";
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
