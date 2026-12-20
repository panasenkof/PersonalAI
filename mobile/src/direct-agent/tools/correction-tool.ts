import { noteReadOrigin, type NoteReadOrigin } from "../article-read-coverage";
import type { DirectAgentOptions } from "../engine";
import type { MemorySnippet } from "../memory";
import type { CorrectionProposal } from "../note-correction";
import type { ToolSpec, TurnState } from "./types";

export const CORRECT_NOTE = "propose_note_correction";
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

  const fields={id:{type:"string"},version:{type:"integer"},kind:{type:"string",enum:["error","transition"]},
    original:{type:"string"},replacement:{type:"string"}};
  const spec:ToolSpec={
    effect:"proposal",
    definition:{name:CORRECT_NOTE,
      description:"Предложи правку найденной заметки по id и version. original — точная уникальная цитата из текста. При повторе расширь цитату. Для исходной ошибки kind=error, replacement — замена этой цитаты. Для реальной смены состояния kind=transition, replacement — одно целое предложение пользователя дословно со временем и пунктуацией, без соседних просьб. Прежнее значение сохранится. Нужна проверка владельцем.",
      parameters:{type:"object",properties:fields,required:Object.keys(fields),additionalProperties:false}},
    availability:()=>delivered && !proposal && !turn.usedSelectedArticleTool && !turn.mixedArticleFilters
      ? "available" : "unavailable",
    async execute(args) {
      const fail={error:"unverified_correction",hint:"Проверь источник и точную уникальную цитату. При неоднозначности уточни у владельца."};
      const {id,version,kind,original,replacement}=args;
      const sources=options.noteSources;
      if(!sources?.length || !options.previewCorrection || Object.keys(args).length!==5 ||
         typeof id!=="string" || typeof version!=="number" || !Number.isSafeInteger(version) ||
         typeof original!=="string" || !original.trim() || original.length>400 ||
         typeof replacement!=="string" || !replacement.trim() || replacement.length>400 ||
         (kind!=="error" && kind!=="transition"))return fail;
      const starts=new Set<number>();
      for(let i=0;i<delivered;i++){
        const p=passages[i];
        if(p.id!==id || p.version!==version)continue;
        const index=p.content.indexOf(original);
        if(index<0)continue;
        if(p.content.lastIndexOf(original)!==index)return fail;
        starts.add(p.offset+index);
      }
      if(starts.size!==1)return fail;
      const [startChar]=starts;
      let text=replacement;
      if(kind==="transition"){
        const statements=options.prompt.trim().split(/(?<=[.!?…])\s+/u);
        if(options.attachments?.length || statements.filter(s=>s===replacement).length!==1)return fail;
        text=original+" (прежнее значение, изменение — «"+replacement+"»)";
      }
      const endChar=startChar+original.length;
      const preview=await options.previewCorrection({id,version,startChar,endChar,original,replacement:text},sources);
      if(!preview || preview.change.id!==id || preview.change.version!==version ||
         preview.change.startChar!==startChar || preview.change.endChar!==endChar ||
         preview.change.original!==original || preview.change.replacement!==text)return fail;
      proposal=kind==="transition"?Object.freeze({...preview,transition:true}):preview;
      return {scope:"correction_preview",saved:false,requiresUserTap:true};
    },
    verify:r=>r.scope==="correction_preview" && r.saved===false && r.requiresUserTap===true
      ? "pending_confirmation" : "failed",
  };
  return {spec,searched,remember,beginRequest(){delivered=passages.length;},get proposal(){return proposal;}};
}
