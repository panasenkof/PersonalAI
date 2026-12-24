import { noteReadOrigin, type NoteReadOrigin } from "../article-read-coverage";
import type { DirectAgentOptions } from "../engine";
import type { MemorySnippet } from "../memory";
import { MAX_CORRECTION_CHARS, MAX_NOTE_TITLE_CHARS } from "../../local-memory/note-limits";
import type { CorrectionProposal, CorrectionRejection, CorrectionRequest } from "../note-correction";
import type { ToolSpec, TurnState } from "./types";

export const CORRECT_NOTE = "propose_note_correction";
type RejectReason=CorrectionRejection|"invalid_arguments"|"source_not_read"|"quote_not_found"|"too_long"|"owner_sentence_not_found";
const HINTS:Record<RejectReason,string>={
  invalid_arguments:"Передай id, version и kind. original и replacement — вместе текстом или вместе null, newTitle — текст или null.",
  source_not_read:"Эта версия записи не прочитана в текущем ответе. Прочитай её через read_local_note и возьми id и version оттуда.",
  quote_not_found:"Цитаты original нет в прочитанном тексте записи. Скопируй её оттуда дословно. Заголовок меняй через newTitle.",
  quote_repeated:"Цитата original встречается несколько раз. Расширь её соседними словами. При неоднозначности уточни у владельца.",
  too_long:"Цитата и замена до 400 символов, для transition вместе со словами пользователя. Заголовок до 160. Возьми фрагмент короче.",
  owner_sentence_not_found:"Для transition повтори в replacement ровно одно целое предложение из текущего сообщения пользователя, без добавлений. Если это исправление ошибки, используй kind=error.",
  nothing_changed:"Запись уже содержит это значение. Правка не нужна.",
  no_title:"У записи нет заголовка. Передай newTitle=null.",
  not_editable:"Эту запись или фрагмент нельзя исправить из чата, либо запись изменилась. Не повторяй вызов. Предложи владельцу открыть запись и исправить её вручную.",
};
// A dot is often added or dropped when a sentence is repeated. A question mark changes the meaning.
const sentence=(text:string)=>text.trim().replace(/[.!…]+$/u,"").trimEnd();

function matchesRequest(change:CorrectionProposal["change"],request:CorrectionRequest) {
  const {passage}=request;
  return change.id===request.id && change.version===request.version &&
    (passage?"original" in change && change.startChar===passage.startChar && change.endChar===passage.endChar &&
      change.original===passage.original && change.replacement===passage.replacement:!("original" in change)) &&
    (change.title===undefined || change.title.after===request.newTitle?.trim());
}
type Passage = { id:string; version:number; offset:number; content:string };

// Only text disclosed in this turn can anchor a change. No persisted evidence,
// model-provided coordinates, titles or catalogue-only handles.
export function correctionTool(options:DirectAgentOptions, turn:TurnState, notes:MemorySnippet[]) {
  const passages:Passage[]=[];
  let delivered=0;
  let proposal:CorrectionProposal|undefined;
  function remember(id:string,version:number,offset:number,content:string,origin?:NoteReadOrigin) {
    if(!options.previewCorrection || !options.verifyNotes || !content.trim() ||
        !Number.isSafeInteger(offset) || offset<0 || origin?.kind==="link_only")return;
    if(!origin?.textRanges) {
      passages.push({id,version,offset,content});
      return;
    }
    for(const range of origin.textRanges){
      const start=Math.max(offset,range.startChar),end=Math.min(offset+content.length,range.endChar);
      if(start<end)passages.push({id,version,offset:start,content:content.slice(start-offset,end-offset)});
    }
  }
  function searched(note:MemorySnippet) {
    if(!note.event && note.version && (!note.excerptOnly || note.excerptStartChar!=null))
      remember(note.id,note.version,note.excerptStartChar??0,note.body,
        note.excerptOnly ? undefined : noteReadOrigin({},[note.body]));
  }
  notes.forEach(searched);

  const nullable={type:["string","null"]};
  const fields={id:{type:"string"},version:{type:"integer"},kind:{type:"string",enum:["error","transition"]},
    original:nullable,replacement:nullable,
    newTitle:{...nullable,description:"Новый заголовок целиком, только если прежний содержит устаревшее значение. Иначе null."}};
  const spec:ToolSpec={
    effect:"proposal",
    definition:{name:CORRECT_NOTE,
      description:"Предложи правку найденной заметки по id и version. original — точная уникальная цитата из текста. При повторе расширь цитату. Для исходной ошибки kind=error, replacement — замена этой цитаты. Для реальной смены состояния kind=transition, replacement — одно целое предложение пользователя дословно, без соседних просьб. Прежнее значение сохранится. Если устарел и заголовок, передай newTitle в этом же вызове. Если устарел только заголовок, original и replacement — null. Нужна проверка владельцем.",
      parameters:{type:"object",properties:fields,required:Object.keys(fields),additionalProperties:false}},
    availability:()=>delivered && !proposal
      ? "available" : "unavailable",
    async execute(args) {
      const fail=(reason:RejectReason)=>({error:"unverified_correction",reason,hint:HINTS[reason]});
      const {id,version,kind}=args;
      const original=args.original??null,replacement=args.replacement??null,newTitle=args.newTitle??null;
      const sources=options.noteSources;
      if(!sources?.length || !options.previewCorrection || Object.keys(args).some(k=>!Object.hasOwn(fields,k)) ||
         typeof id!=="string" || typeof version!=="number" || !Number.isSafeInteger(version) ||
         [original,replacement,newTitle].some(v=>v!==null && (typeof v!=="string" || !v.trim())) ||
         (original===null)!==(replacement===null) || (original===null && newTitle===null) ||
         (kind!=="error" && kind!=="transition"))return fail("invalid_arguments");
      const shown=passages.slice(0,delivered).filter(p=>p.id===id && p.version===version);
      if(!shown.length)return fail("source_not_read");
      const request:CorrectionRequest={id,version,...(newTitle!==null?{newTitle:newTitle as string}:{})};
      if((newTitle as string|null)!==null && (newTitle as string).trim().length>MAX_NOTE_TITLE_CHARS)return fail("too_long");
      if(typeof original==="string" && typeof replacement==="string"){
        if(original.length>MAX_CORRECTION_CHARS || replacement.length>MAX_CORRECTION_CHARS)return fail("too_long");
        const starts=new Set<number>();
        for(const p of shown){
          const index=p.content.indexOf(original);
          if(index<0)continue;
          if(p.content.lastIndexOf(original)!==index)return fail("quote_repeated");
          starts.add(p.offset+index);
        }
        if(!starts.size)return fail("quote_not_found");
        if(starts.size>1)return fail("quote_repeated");
        let text=replacement;
        if(kind==="transition"){
          // The saved words come from the message. The model only points at them.
          const matches=options.attachments?.length?[]:options.prompt.trim().split(/(?<=[.!?…])\s+/u)
            .filter(s=>sentence(s)===sentence(replacement));
          if(matches.length!==1)return fail("owner_sentence_not_found");
          text=original+" (прежнее значение, изменение — «"+matches[0]+"»)";
          if(text.length>MAX_CORRECTION_CHARS)return fail("too_long");
        }
        const [startChar]=starts;
        request.passage={startChar,endChar:startChar+original.length,original,replacement:text};
      }
      const preview=await options.previewCorrection(request,sources);
      if("rejected" in preview)return fail(preview.rejected);
      if(!matchesRequest(preview.change,request))return fail("not_editable");
      proposal=kind==="transition" && request.passage?Object.freeze({...preview,transition:true}):preview;
      return {scope:"correction_preview",saved:false,requiresUserTap:true};
    },
    verify:r=>r.scope==="correction_preview" && r.saved===false && r.requiresUserTap===true
      ? "pending_confirmation" : "failed",
  };
  return {spec,searched,remember,beginRequest(){delivered=passages.length;},get proposal(){return proposal;}};
}
