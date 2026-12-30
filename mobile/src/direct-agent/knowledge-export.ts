import type { DiagnosticTrace } from "./diagnostics";
import type * as SQLite from "expo-sqlite";
import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { listAllowedHandles, readAllowedRecord, type CatalogHandle, type NoteFilter } from "../local-memory/agent-catalog";
import { memoryTextParts } from "../local-memory/search-index";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { isCalendarDate } from "../local-memory/temporal-claims";
import { withUnlockedTransaction } from "../local-memory/transaction";
import { removeCopy, saveToPhone, type SavePlace } from "../media/save-file";
import { saveToDisk } from "../yandex-disk/api";
import { extractionSummary, noteReadOrigin } from "./article-read-coverage";

/** The model chose the notes and wrote the summary. The app collects the texts,
 * checks access and versions, and writes one file after the owner's tap. */
export type ExportRequest = {
  title:string; summary:string;
  /** False: the summary and the list of sources, without the notes' own text. */
  texts:boolean;
  /** The whole filter of a list, or the exact notes. */
  selection:{filter:NoteFilter;exclude:readonly string[]} | {notes:readonly CatalogHandle[]};
  /** Notes the model has read to the end in this answer. */
  readInFull:readonly string[];
};
export type ExportProposal = Omit<ExportRequest,"readInFull"> & {
  members:readonly CatalogHandle[]; titles:readonly string[];
  attachments:number; summaryRead:number;
};
export type ExportReceipt = { exported:number; place?:"disk" };
export type ExportRejection = "nothing_selected"|"note_changed";

type Db = Pick<SQLite.SQLiteDatabase,"getAllAsync"|"getFirstAsync">;
const CHANGED="Состав или текст записей изменился. Файл не записан. Попросите подготовить его заново.";
const nameOf=(title:string|null)=>title?.trim() || "Без названия";
const day=(value:Date)=>[value.getFullYear(),value.getMonth()+1,value.getDate()].map(n=>String(n).padStart(2,"0")).join("-");

async function select(db:Db,selection:ExportRequest["selection"]):Promise<readonly CatalogHandle[]> {
  if("notes" in selection)return selection.notes;
  const omit=new Set(selection.exclude);
  return (await listAllowedHandles(db,selection.filter)).filter(n=>!omit.has(n.id));
}

export async function previewExport(db:Db,{readInFull,...request}:ExportRequest):Promise<ExportProposal|{rejected:ExportRejection}> {
  const members=await select(db,request.selection);
  if(!members.length)return {rejected:"nothing_selected"};
  const titles:string[]=[];
  let attachments=0;
  for(const handle of members){
    const record=await readAllowedRecord(db,handle);
    if(!record)return {rejected:"note_changed"};
    titles.push(nameOf(record.title));
    attachments+=record.attachments;
  }
  const read=new Set(readInFull);
  return {...request,members,titles,attachments,summaryRead:members.filter(n=>read.has(n.id)).length};
}

/** Notes hold text from strangers. In the file it stays text: no pictures that
 * load by themselves, no hidden links, no HTML. */
const inert=(text:string)=>text.replace(/\r\n?/g,"\n").replace(/[\\<[]/g,"\\$&");
/** The same, and no headings or code blocks that would break the file's own order. */
export function plainMarkdown(text:string) {
  return inert(text)
    .replace(/^(\s*)(#{1,6}(?=\s|$)|`{3,}|~{3,}|=+\s*$|-+\s*$)/gm,"$1\\$2");
}
const lines=(text:string)=>plainMarkdown(text).replace(/([^\n])\n(?=[^\n])/g,"$1  \n");

export const summaryCoverage=(p:Pick<ExportProposal,"summary"|"summaryRead"|"members">)=>
  p.summary && p.summaryRead<p.members.length
    ? "Для сводки помощник прочитал целиком записей: "+p.summaryRead+" из "+p.members.length+"." : "";

/** The complete text of the file, or undefined when anything differs from the card. */
export async function exportText(db:Db,proposal:ExportProposal,now=new Date()):Promise<string|undefined> {
  const current=await select(db,proposal.selection);
  if(current.length!==proposal.members.length ||
     current.some((n,i)=>n.id!==proposal.members[i].id || n.version!==proposal.members[i].version))return;
  const coverage=summaryCoverage(proposal);
  const parts=["# "+plainMarkdown(proposal.title),"Создано в PersAI "+day(now)+". Записей: "+current.length+"."];
  // Tables, lists and headings written by the model keep their shape.
  if(proposal.summary)parts.push("## Сводка",inert(proposal.summary),
    "Сводку составил помощник."+(proposal.texts?" Сверяйте её с записями ниже.":" Тексты записей в файл не вошли.")+(coverage?" "+coverage:""));
  parts.push(proposal.texts ? "## Записи" : "## Источники");
  for(const [index,handle] of current.entries()){
    const record=await readAllowedRecord(db,handle);
    if(!record)return;
    const payload=JSON.parse(record.payload) as Record<string,unknown>;
    const {fields,text}=memoryTextParts(payload);
    const origin=noteReadOrigin(payload,fields);
    const saved=new Date(record.createdAt);
    parts.push("### "+(index+1)+". "+plainMarkdown(nameOf(record.title)).replace(/\s+/g," "),
      ["Раздел: "+plainMarkdown(record.section),
        ...(Number.isNaN(saved.getTime())?[]:["Сохранено: "+day(saved)]),
        ...(typeof payload.date==="string" && isCalendarDate(payload.date)?["Дата в записи: "+payload.date]:[]),
        ...(record.attachments?["Вложений: "+record.attachments+", в файл они не вошли"]:[]),
        ...(origin.original==="partial"?[extractionSummary(origin).replace(/\n/g," ")]:[]),
      ].join("  \n"),
      ...(proposal.texts ? [text.trim() ? lines(text.trim()) : "Текста в записи нет."] : []));
  }
  return parts.join("\n\n")+"\n";
}

export async function saveExport(profile:string,proposal:ExportProposal,active:()=>boolean=()=>false,trace?:DiagnosticTrace,place:SavePlace="phone"):Promise<ExportReceipt> {
  const build=async()=>{
    if(!active() || !localMemorySessionUnlocked())throw new Error("Действие устарело. Файл не записан.");
    let text:string|undefined;
    await withLocalMemoryDatabase(profile,db=>withUnlockedTransaction(db,async tx=>{text=await exportText(tx,proposal);}));
    if(text===undefined)throw new Error(CHANGED);
    return text;
  };
  await build(); // No place is asked for a file that can no longer be made.
  const counts={notes:proposal.members.length,readInFull:proposal.summaryRead};
  const name="PersAI-"+day(new Date())+".md";
  // The system window may stay open for long. Collect the texts again.
  const content=async()=>{
    const text=await build();
    if(!active() || !localMemorySessionUnlocked())throw new Error("Действие устарело. Файл не записан.");
    return {write:(file:File)=>file.write(text),matches:(file:File)=>file.textSync()===text};
  };
  if(place==="disk"){
    const copy=new File(Paths.cache,"export-"+Crypto.randomUUID()+".md");
    try {
      (await content()).write(copy);
      await saveToDisk(profile,copy,name);
    } catch(error) {
      trace?.("export.document",{...counts,stage:"disk",outcome:"failed"});
      throw error;
    } finally { removeCopy(copy.uri); }
    trace?.("export.document",{...counts,stage:"disk",outcome:"saved"});
    return {exported:proposal.members.length,place};
  }
  await saveToPhone(name,"text/markdown",content,result=>trace?.("export.document",{...counts,...result}));
  return {exported:proposal.members.length};
}

export function validExportReceipt(value:unknown):value is ExportReceipt {
  const r=value as ExportReceipt|undefined;
  return Boolean(r) && typeof r==="object" && Number.isSafeInteger(r!.exported) && r!.exported>0;
}
