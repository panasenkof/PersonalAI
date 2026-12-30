import type { DirectAgentOptions } from "./engine";
import type { ChatNoteSource, HistoryExcerpt, HistorySource } from "./conversations";
import type { HistoryMark } from "./dialogue";
import { isRecordedInstant } from "../local-memory/temporal-claims";
import { FULL_RESULT_CHARS, SEARCH_PAGE_CHARS } from "./search-window";

const sourceKey=(row:HistorySource)=>JSON.stringify([row.conversationId,row.rowId]);
export const HISTORY_PARTIAL = "Проверена только часть прошлых бесед. Важные сведения могли остаться за пределами поиска.";

/** Only the fact. The hidden text and the note names stay on the phone. */
const withheldNotice=(count:number)=>"Ещё подходящих по словам ответов помощника из прошлых бесед, которые скрыты от тебя: "+count+
  ". Исходные записи или сообщения удалены или закрыты для тебя. "+
  "Если речь о таком прежнем ответе, не утверждай, что его не было, и не выдавай новый текст за прежний. Скажи, что он остался в прежнем диалоге и его можно открыть там. В остальных случаях об этом не упоминай.";

/** Facts about an earlier message and what follows from them. */
const MARKS:Record<HistoryMark,{mark:string;note?:string}>={
  web:{mark:"ответ по данным из интернета",note:"Сведения из интернета относятся ко времени того ответа. Если нужны свежие, проверь их заново."},
  photo:{mark:"ответ о фото"},
  card:{mark:"к ответу была карточка действия",note:"Карточка не означает, что действие выполнено."},
  summary:{mark:"итог прежнего диалога, составленный помощником"},
  basis_lost:{mark:"основание ответа не сохранилось",note:"Ответ без сохранившегося основания мог устареть. Важное сверь с памятью."},
  changed:{mark:"запись изменилась, сверь с ней",note:"Если запись изменилась после ответа, найди её текущий текст в памяти. Прежнее значение не выдавай за нынешнее."},
  answer_hidden:{mark:"помощник на это ответил, ответ скрыт от тебя",note:"Не говори, что на вопрос со скрытым ответом не отвечали. Скажи, что ответ остался в прежнем диалоге и его можно открыть там."},
  photo_attached:{mark:"к сообщению было приложено фото"},
  file_attached:{mark:"к сообщению был приложен файл"},
};

/** Keep one dependency per note version or extracted fragment. */
export function addNoteSource(refs:ChatNoteSource[],n:ChatNoteSource) {
  const prior=refs.find(r=>r.id===n.id && r.version===n.version &&
    r.segment?.segmentId===n.segment?.segmentId && r.segment?.extractionId===n.segment?.extractionId &&
    r.segment?.attachmentId===n.segment?.attachmentId && r.segment?.sourceVersion===n.segment?.sourceVersion);
  if(prior) {
    // A fresh read in this turn renews the reference. Repeating an
    // earlier answer alone must not extend the history window.
    if(!n.originRowId) delete prior.originRowId;
    return;
  }
  refs.push({id:n.id,version:n.version,...(n.segment?{segment:n.segment}:{}),
    ...(n.originRowId?{originRowId:n.originRowId}:{})});
}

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
      ...(excerpt.marks?.length ? {пометка:excerpt.marks.map(key=>MARKS[key].mark).join("; ")} : {}),
      // Exact-passage marks belong to the old answer's own source list.
      текст:excerpt.noteSources ? excerpt.text.replace(/\[\[[SN]\d+:\d+-\d+\]\]/g,"") : excerpt.text,...(excerpt.truncated ? {неполный:true} : {})};
  });
  const timing=entries.some(row=>row.sentAt)
    ? "sentAt — время сообщения в UTC. Между беседами сравнивай только известные разные метки. Порядок выдачи и номера источников время не задают."
    : "Порядок разных бесед и даты реплик неизвестны.";
  const shown=new Set(excerpts.flatMap(row=>row.marks??[]));
  const notes=(Object.keys(MARKS) as HistoryMark[]).flatMap(key=>shown.has(key) ? MARKS[key].note ?? [] : []);
  const text="Прошлые беседы, от поздних сообщений к ранним в каждой беседе. "+
    [timing,...notes].join(" ")+"\n"+JSON.stringify(entries);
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
  const current=()=>!options.signal?.aborted &&
    options.settings.provider===provider && options.settings.model===model &&
    options.settings.baseUrl===baseUrl && options.settings.apiKey===apiKey;
  if (!read || !current()) return;
  let incomplete=false;
  if (room<1) return;
  const links:HistorySource[]=[];
  let more=false;
  let withheld=0;
  let noteSources:ChatNoteSource[]=[];
  const guarded:DirectAgentOptions={...options};
  const resolve=async(query?:string)=>{
    if (!current()) throw new HistoryAccessError();
    const result=await read(query,links.length?SEARCH_PAGE_CHARS:room).catch(()=>{throw new HistoryAccessError();});
    if (!current()) throw new HistoryAccessError();
    if (query!==undefined) {
      incomplete ||= Boolean(result.incomplete);
      more=!!result.more;
      withheld=result.withheld??0;
      noteSources=result.rows.flatMap(row=>row.noteSources??[]);
      guarded.historyDependencies=historyLinks(result.rows.flatMap(row=>row.historySources??[]));
      options.diagnostic?.("history.search",{messages:result.rows.length,
        conversations:new Set(result.rows.map(r=>r.conversationId)).size,
        pageMessages:result.rows.length-links.length,more,incomplete,withheld});
    }
    return result.rows;
  };
  const lastUser=options.history.filter(t=>t.role==="user").at(-1)?.content;
  const query=[options.prompt,options.taskState?.selection,options.taskState?.goal,lastUser?.slice(-500),
    ...options.attachments?.filter(a=>a.kind==="text").map(a=>a.data.slice(0,512))||[]].filter(Boolean).join(" ");
  let previous=query;
  let evidence=prefetch ? historyEvidence(await resolve(query),links) : undefined;
  const protect=()=>{
    if (!evidence) return;
    links.splice(0,links.length,...evidence.links);
    // The new answer inherits the notes behind the quoted ones. The usual
    // check before each transfer, display and save then covers them.
    if (noteSources.length) {
      const refs=guarded.noteSources ??= [];
      noteSources.forEach(note=>addNoteSource(refs,note));
    }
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
      const hidden=withheld ? {withheld:withheldNotice(withheld)} : {};
      if (next && next.links.length>links.length) {
        const page=historyEvidence(rows,links,links.length);
        evidence=next;
        protect();
        return {evidence:page?.text,incomplete:incomplete||more,more,...hidden};
      }
      // Other words may still match. Only a repeated search closes the tool.
      return {incomplete:true,...hidden};
    }
    guarded.refineHistory=undefined;
    return {incomplete:true};
  };
  protect();
  // Coverage belongs to the evidence, never to an unrelated chat message.
  const limit=(more ? "\nmore=true. Для полного списка продолжи search_conversation_history с nextPage=true и пустым query." : "")+
    (incomplete ? "\nПрошлые беседы проверены частично. Учти это, если от полноты зависит вывод." : "")+
    (withheld ? "\n"+withheldNotice(withheld) : "");
  return {text:(evidence?.text ?? "")+limit,links,protect:()=>guarded};
}

/** Every request of a turn with past conversations rechecks them. */
export function protectHistoryTurn(guarded:DirectAgentOptions,options:DirectAgentOptions) {
  // A revoked answer must not leave partial text, tool arguments or a stored task goal.
  guarded.onText=undefined;
  guarded.onTaskState=undefined;
  guarded.confirmWeb=options.confirmWeb && (async request=>{
    const approved=await options.confirmWeb!(request);
    if (approved) await guarded.verifyHistory!();
    return approved;
  });
  guarded.openPhotoForSearch=options.openPhotoForSearch && (async (sample,request)=>{
    const data=await options.openPhotoForSearch!(sample,request);
    if (data) await guarded.verifyHistory!();
    return data;
  });
  guarded.diagnostic=(event,fields)=>options.diagnostic?.(event,fields);
}
