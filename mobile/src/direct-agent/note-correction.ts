import type { NoteCorrection } from "../local-memory/repository/entities";
import { MAX_ADDITION_CHARS, MAX_ALIAS_CHARS, MAX_CORRECTION_CHARS, MAX_NOTE_BODY_CHARS, MAX_NOTE_TITLE_CHARS, MAX_PROFILE_TEXT_CHARS } from "../local-memory/note-limits";
import { cleanProfileText, createProfileText, readProfileTexts } from "../local-memory/profile-texts";
import { noteReadOrigin } from "./article-read-coverage";
import type { ChatRow } from "./conversations";
import type { NoteSource } from "../local-memory/types";
import { SqliteMemoryRepository } from "../local-memory/repository";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { standardCollectionIds } from "../local-memory/sections";

type Passage=Extract<NoteCorrection,{original:string}>;
type Change=Passage|Extract<NoteCorrection,{addition:string}>|Extract<NoteCorrection,{title:unknown}>|Extract<NoteCorrection,{alias:string}>|Extract<NoteCorrection,{rewrite:unknown}>;
/** passage or addition (new text for the end), newTitle and newName (one more name of a person) are independent. Coordinates come from the host. */
export type CorrectionRequest={id:string;version:number;newTitle?:string;newName?:string;addition?:string;
  /** The whole new wording of one of the owner's profile texts. */
  rewrite?:string;
  passage?:Pick<Passage,"startChar"|"endChar"|"original"|"replacement">};
export type CorrectionProposal={transition?:true;title:string;change:Change;sources:readonly NoteSource[]};
/** Notes of the owner. Imported ones keep the recognized text of their files apart from the body. */
const EDITABLE_SOURCES=["device","device-approved-agent","device-import","android-share","telegram-saved","telegram-bot"];
export type CorrectionRejection="file_text"|"quote_repeated"|"nothing_changed"|"no_title"|"not_a_person"|"name_taken"|"not_editable"|"text_closed"|"text_changed";
export type CorrectionReceipt=Extract<NoteCorrection,{undoRevision:string}> & {undone?:boolean};

export function validCorrectionReceipt(raw:unknown):raw is CorrectionReceipt{
  if(!raw || typeof raw!=="object" || Array.isArray(raw))return false;
  const r=raw as CorrectionReceipt;
  return [r.id,r.collectionId,r.undoRevision].every(v=>typeof v==="string" && /^[a-zA-Z0-9:_-]{1,128}$/.test(v)) &&
    Number.isSafeInteger(r.version) && r.version>=2 && (r.undone===undefined || r.undone===true) &&
    Object.keys(r).every(k=>["id","collectionId","version","undoRevision","undone"].includes(k));
}

const clean=(value:unknown,limit:number)=>typeof value==="string" && !!value.trim() && value.length<=limit &&
  !/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value);

/** Profile texts are known from the prompt, not from a note read in this turn. */
async function inspectRewrite(repo:SqliteMemoryRepository,{id,version,rewrite=""}:CorrectionRequest):
  Promise<CorrectionProposal|{rejected:CorrectionRejection}>{
  const text=(await readProfileTexts(repo)).find(item=>item.id===id);
  if(!text)return {rejected:"not_editable"};
  if(text.state!=="open" && text.state!=="empty")return {rejected:"text_closed"};
  if(text.version!==version)return {rejected:"text_changed"};
  const after=cleanProfileText(rewrite);
  if(after===text.text)return {rejected:"nothing_changed"};
  if(after && !clean(after.replace(/[\n\t]/g," "),MAX_PROFILE_TEXT_CHARS))return {rejected:"not_editable"};
  return Object.freeze({title:text.title,sources:version?[{id,version}]:[],
    change:Object.freeze({id,version,collectionId:text.collectionId,rewrite:Object.freeze({before:text.text,after})})});
}

// Rebuild locally. A model cannot supply the neighbours, a section, or an Undo pointer.
export async function inspectCorrection(repo:SqliteMemoryRepository,request:CorrectionRequest,
  sources:readonly NoteSource[]):Promise<CorrectionProposal|{rejected:CorrectionRejection}>{
  const refuse=(rejected:CorrectionRejection)=>({rejected});
  if(request.rewrite!==undefined)return inspectRewrite(repo,request);
  const {id,version,passage,addition}=request;
  if(!sources.some(s=>s.id===id && s.version===version && !s.segment) ||
     (passage && addition!==undefined) ||
     (!passage && addition===undefined && request.newTitle===undefined && request.newName===undefined) ||
     !await repo.noteSourcesCurrent([{id,version}]))return refuse("not_editable");
  const note=await repo.entity(id);
  if(!note || note.record_version!==version || note.domain!=="notes" || note.record_status!=="active" ||
     note.payload.chat_origin!=null || note.source_kind!=="user" || !EDITABLE_SOURCES.includes(note.source_ref??"") ||
     !["standard","inherit"].includes(note.sensitivity) ||
     !standardCollectionIds(await repo.listCollections()).has(note.collection_id))return refuse("not_editable");
  const body=note.payload.body;
  if(typeof body!=="string")return refuse("not_editable");
  const base={id,version,collectionId:note.collection_id};
  let title:{title?:{before:string;after:string}}={};
  if(request.newTitle!==undefined){
    const after=request.newTitle.trim();
    if(!clean(after,MAX_NOTE_TITLE_CHARS))return refuse("not_editable");
    if(!note.title?.trim())return refuse("no_title");
    if(after!==note.title)title={title:Object.freeze({before:note.title,after})};
  }
  let name:{alias?:string}={};
  if(request.newName!==undefined){
    const alias=request.newName.replace(/\s+/g," ").trim();
    if(!clean(alias,MAX_ALIAS_CHARS))return refuse("not_editable");
    if(note.kind!=="person" || !note.title?.trim())return refuse("not_a_person");
    const owners=await repo.entitiesByAlias(alias,"person");
    if(owners.some(p=>p.id!==id))return refuse("name_taken");
    if(!owners.length)name={alias};
  }
  let change:Change;
  if(passage){
    const {original,replacement,startChar,endChar}=passage;
    if(original===replacement)return refuse("nothing_changed");
    // The body comes first in the text the model reads, the files follow it.
    if(endChar>body.length && typeof note.payload.extracted_text==="string")return refuse("file_text");
    if(!Number.isSafeInteger(startChar) || startChar<0 || !Number.isSafeInteger(endChar) ||
       endChar-startChar!==original.length || !clean(original,MAX_CORRECTION_CHARS) || !clean(replacement,MAX_CORRECTION_CHARS) ||
       endChar>body.length || body.slice(startChar,endChar)!==original)return refuse("not_editable");
    // A search excerpt can begin inside an address. Check the original body.
    const ranges=noteReadOrigin(note.payload,[body]).textRanges;
    if(ranges && !ranges.some(r=>r.startChar<=startChar && endChar<=r.endChar))return refuse("not_editable");
    if(body.indexOf(original)!==body.lastIndexOf(original))return refuse("quote_repeated");
    change={...base,original,replacement,startChar,endChar,...title,...name,
      left:body.slice(Math.max(0,startChar-24),startChar),right:body.slice(endChar,endChar+24)};
  }else if(addition!==undefined){
    // Line breaks are allowed here. The other hidden characters are not.
    if(!clean(addition.replace(/\n/g," "),MAX_ADDITION_CHARS) || addition!==addition.trim() ||
       body.length+1+addition.length>MAX_NOTE_BODY_CHARS)return refuse("not_editable");
    change={...base,addition,...title,...name};
  }else if(title.title)change={...base,title:title.title,...name};
  else if(name.alias)change={...base,alias:name.alias};
  else return refuse("nothing_changed");
  return Object.freeze({title:(note.title?.trim()||"Заметка").slice(0,160),sources:sources.slice(),change:Object.freeze(change)});
}

const EXPIRED="\n\nПредпросмотр правки истёк. Чтобы продолжить, запросите его заново.";

/** Removes one preview, or all of them when none is named. */
export function withoutCorrection(row:ChatRow,proposal?:CorrectionProposal):ChatRow{
  const {correctionProposals,...rest}=row;
  const left=proposal?correctionProposals?.filter(p=>p!==proposal):[];
  return left?.length?{...rest,correctionProposals:left}:rest;
}
export function expireCorrection(row:ChatRow,proposal?:CorrectionProposal):ChatRow{
  if(!row.correctionProposals?.length || (proposal && !row.correctionProposals.includes(proposal)))return row;
  const rest=withoutCorrection(row,proposal);
  return rest.text.endsWith(EXPIRED)?rest:{...rest,text:rest.text+EXPIRED};
}
/** The owner has just changed these notes through the other cards of the same
 * answer. That alone does not make the remaining cards obsolete. */
export function uncorrectedSources<T extends NoteSource>(row:ChatRow,sources:readonly T[]):T[]{
  return sources.filter(s=>!row.correctionReceipts?.some(r=>r.id===s.id));
}

export async function applyCorrection(profile:string,action:CorrectionProposal|CorrectionReceipt,
  current?:()=>boolean):Promise<CorrectionReceipt>{
  const active=()=>Boolean(current?.() && localMemorySessionUnlocked());
  if(!active())throw new Error("Действие устарело.");
  return withLocalMemoryDatabase(profile,async db=>{
    const repo=new SqliteMemoryRepository(db);
    if("change" in action){
      const {id}=action.change;
      let {change,sources}:Pick<CorrectionProposal,"change"|"sources">=action,{collectionId}=change;
      if("rewrite" in change){
        const created=change.version ? undefined : await createProfileText(db,id);
        if(created){change={...change,version:created.version,collectionId:created.collectionId};collectionId=created.collectionId;}
        sources=[{id,version:change.version}];
      }
      const result=await repo.correctNote(change,active,sources);
      return {id,collectionId,version:result.record_version,undoRevision:result.revisionId};
    }
    if(!validCorrectionReceipt(action) || action.undone)throw new Error("Отмена недоступна.");
    await repo.correctNote(action,active);
    return {...action,undone:true};
  });
}
