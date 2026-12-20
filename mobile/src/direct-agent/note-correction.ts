import type { NoteCorrection } from "../local-memory/repository/entities";
import { noteReadOrigin } from "./article-read-coverage";
import type { ChatRow } from "./conversations";
import type { NoteSource } from "../local-memory/types";
import { SqliteMemoryRepository } from "../local-memory/repository";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { standardCollectionIds } from "../local-memory/sections";

type Passage=Extract<NoteCorrection,{original:string}>;
export type CorrectionRequest=Omit<Passage,"collectionId"|"left"|"right">;
export type CorrectionProposal={transition?:true;title:string;change:Passage;sources:readonly NoteSource[]};
export type CorrectionReceipt=Extract<NoteCorrection,{undoRevision:string}> & {undone?:boolean};

export function validCorrectionReceipt(raw:unknown):raw is CorrectionReceipt{
  if(!raw || typeof raw!=="object" || Array.isArray(raw))return false;
  const r=raw as CorrectionReceipt;
  return [r.id,r.collectionId,r.undoRevision].every(v=>typeof v==="string" && /^[a-zA-Z0-9:_-]{1,128}$/.test(v)) &&
    Number.isSafeInteger(r.version) && r.version>=2 && (r.undone===undefined || r.undone===true) &&
    Object.keys(r).every(k=>["id","collectionId","version","undoRevision","undone"].includes(k));
}

// Rebuild locally. A model cannot supply the neighbours, a section, or an Undo pointer.
export async function inspectCorrection(repo:SqliteMemoryRepository,request:CorrectionRequest,
  sources:readonly NoteSource[]):Promise<CorrectionProposal|undefined>{
  const {id,version,original,replacement,startChar,endChar}=request;
  if(!sources.some(s=>s.id===id && s.version===version && !s.segment && !s.event) ||
     !Number.isSafeInteger(startChar) || startChar<0 || !Number.isSafeInteger(endChar) ||
     endChar-startChar!==original.length || original===replacement ||
     [original,replacement].some(v=>typeof v!=="string" || !v.trim() || v.length>400 ||
       /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(v)))return;
  if(!await repo.noteSourcesCurrent([{id,version}]))return;
  const note=await repo.entity(id);
  if(!note || note.record_version!==version || note.domain!=="notes" || note.record_status!=="active" ||
     note.payload.chat_origin!=null || note.source_kind!=="user" || !["device","device-approved-agent"].includes(note.source_ref??"") ||
     !["standard","inherit"].includes(note.sensitivity) ||
     !standardCollectionIds(await repo.listCollections()).has(note.collection_id))return;
  const body=note.payload.body;
  if(typeof body!=="string" || endChar>body.length || body.slice(startChar,endChar)!==original)return;
  // A search excerpt can begin inside an address. Check the original body.
  const ranges=noteReadOrigin(note.payload,[body]).textRanges;
  if(ranges && !ranges.some(r=>r.startChar<=startChar && endChar<=r.endChar))return;
  const left=body.slice(Math.max(0,startChar-24),startChar),right=body.slice(endChar,endChar+24);
  if(body.indexOf(original)!==body.lastIndexOf(original))return;
  return Object.freeze({title:(note.title?.trim()||"Заметка").slice(0,160),sources:sources.slice(),
    change:Object.freeze({id,version,collectionId:note.collection_id,original,replacement,startChar,endChar,left,right})});
}

export function expireCorrection(row:ChatRow):ChatRow{
  if(!row.correctionProposal)return row;
  const {correctionProposal:_private,...rest}=row;
  return {...rest,text:row.text+"\n\nПредпросмотр правки истёк. Чтобы продолжить, запросите его заново."};
}

export async function applyCorrection(profile:string,action:CorrectionProposal|CorrectionReceipt,
  current?:()=>boolean):Promise<CorrectionReceipt>{
  const active=()=>Boolean(current?.() && localMemorySessionUnlocked());
  if(!active())throw new Error("Действие устарело.");
  return withLocalMemoryDatabase(profile,async db=>{
    const repo=new SqliteMemoryRepository(db);
    if("change" in action){
      const {id,collectionId}=action.change;
      const result=await repo.correctNote(action.change,active,action.sources);
      return {id,collectionId,version:result.record_version,undoRevision:result.revisionId};
    }
    if(!validCorrectionReceipt(action) || action.undone)throw new Error("Отмена недоступна.");
    await repo.correctNote(action,active);
    return {...action,undone:true};
  });
}
