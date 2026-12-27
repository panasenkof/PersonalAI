import {File} from "expo-file-system";
import {fingerprintExtractionSource} from "../local-memory/extractions";
import {SqliteMemoryRepository} from "../local-memory/repository";
import {localMemorySessionUnlocked, onLocalMemorySessionChange, withLocalMemoryDatabase} from "../local-memory/storage";
import {MemoryConflictError, type EntityRecord} from "../local-memory/types";
import type {Attachment, materializeAttachment} from "./attachments";
import {combinedRecognitionText} from "./batch-recognition";
import {mediaKind} from "./kinds";
import {maySendOriginalToProvider} from "./recognitionPolicy";
import {scheduleVectors} from "./vector-runner";
import {checkedRecognitions, pdfCoverageRows, writeRecognition} from "./recognition-evidence";

type Job = {
  profile:string; id:string; version:number; total:number;
  targets:{id:string; index:number}[];
};
type Reader = typeof materializeAttachment;
type Pending = {profile:string; id:string; version:number; done:Promise<EntityRecord | undefined>};
const pending = new Map<string,Pending>();
let tail:Promise<void> = Promise.resolve();
const key = (profile:string,id:string)=>JSON.stringify([profile,id]);

export function pendingAttachmentText(profile:string,id:string) {
  return pending.get(key(profile,id));
}

// Keep only references between turns. Never wait for OCR inside a save or a database lease.
export function scheduleAttachmentText(job:Job, open:Reader) {
  if (!job.targets.length || !localMemorySessionUnlocked()) return;
  const k=key(job.profile,job.id);
  const controller=new AbortController();
  const off=onLocalMemorySessionChange(unlocked=>{ if (!unlocked) controller.abort(); });
  const done=tail.then(()=>processOriginals(job,open,controller.signal))
    .catch(()=>undefined) // Original already committed. A failed read can be retried from its card.
    .finally(()=>{
      off();
      if (pending.get(k)?.done===done) pending.delete(k);
    });
  pending.set(k,{profile:job.profile,id:job.id,version:job.version,done});
  // The text and the photos become searchable next, on the phone only.
  tail=done.then(()=>{
    scheduleVectors(job.profile);
    const {indexWaitingPhotos}:typeof import("./photo-index-runner")=require("./photo-index-runner");
    return indexWaitingPhotos(job.profile);
  }).then(()=>undefined,()=>undefined);
}

// Only the searchable rendering compacts explicit groups of thousands.
// Source segments retain the exact characters, including nonbreaking spaces.
function searchableText(text:string) {
  return text.replace(/(^|[^\p{L}\d.,])([1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+)(?=(?:[,.]\d{1,2})?[ \u00a0\u202f]*(?:\p{Sc}|руб(?:\.|ля|лей)?(?!\p{L})))/giu,
    (_,prefix:string,amount:string)=>prefix+amount.replace(/[ \u00a0\u202f]/g,""));
}

/** Rechecked right before sending: a private note or section never leaves the phone. */
async function maySend(job:Job) {
  const owner=await withLocalMemoryDatabase(job.profile,db=>db.getFirstAsync<{note:string;section:string}>(
    "SELECT e.sensitivity AS note,c.sensitivity AS section FROM memory_entities e "+
    "JOIN memory_collections c ON c.id=e.collection_id "+
    "WHERE e.id=? AND e.record_status='active' AND e.record_version=?",[job.id,job.version]));
  return maySendOriginalToProvider(owner?.note,owner?.section);
}

async function processOriginals(job:Job,open:Reader,signal:AbortSignal) {
  const {profile,id,version,total}=job;
  const check=()=>{
    if (signal.aborted || !localMemorySessionUnlocked()) throw new Error("application_locked");
  };
  check();
  const note=await withLocalMemoryDatabase(profile,db=>new SqliteMemoryRepository(db).entity(id));
  if (!note || note.record_status!=="active" || note.domain!=="notes" || note.record_version!==version) return;
  const {readFile}:typeof import("./extract")=require("./extract");
  let text=String(note.payload.extracted_text||"");
  const results: {attachment:Attachment; fingerprint:string; run:Parameters<typeof writeRecognition>[3]}[]=[];
  for (const target of job.targets) {
    check();
    let uri="";
    try {
      const source=await withLocalMemoryDatabase(profile,async db=>{
        check();
        const attachment=await db.getFirstAsync<Attachment>(
          "SELECT a.* FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id "+
          "WHERE a.id=? AND e.id=? AND e.record_status='active' AND e.record_version=?",
          [target.id,id,version]);
        if (!attachment) throw new MemoryConflictError("stale_memory_version");
        return {attachment,fingerprint:await fingerprintExtractionSource(db,target.id)};
      });
      const {attachment}=source;
      check();
      uri=await open(profile,attachment,signal);
      check();
      const file={uri,name:attachment.name,mimeType:attachment.mime};
      const read=await readFile(profile,file,signal,()=>maySend(job));
      check();
      const [verified]=checkedRecognitions([file],[{...read,index:0,name:file.name,status:"success"}])!;
      if (verified.status!=="success") continue;
      const run={...verified,index:target.index};
      const block=combinedRecognitionText([{...run,name:file.name,text:searchableText(run.text)}],total);
      const next=text ? text+"\n\n"+block : block;
      if (next.length>60_000) continue;
      text=next;
      results.push({...source,run});
    } catch (error) { check(); if (error instanceof MemoryConflictError) throw error; } // Retain readable siblings. Never store an exception as file text.
    finally {
      if (uri) try { const file=new File(uri); if (file.exists) file.delete(); } catch { /* AppLock also purges previews. */ }
    }
  }
  if (!results.length) return;
  check();
  const coverage=pdfCoverageRows(results.map(r=>r.run)) ?? [];
  const old=note.payload.source_pdf_coverage;
  const unread=note.payload.source_unread_files;
  const payload={...note.payload,extracted_text:text,
    source_unread_files:Array.isArray(unread) ? unread.filter(i=>!results.some(r=>r.run.index===i)) : [],
    ...(coverage.length ? {source_pdf_coverage:[...Array.isArray(old)?old:[],...coverage]} : {})};
  return withLocalMemoryDatabase(profile,async db=>{
    check();
    return new SqliteMemoryRepository(db).reviseEntity(id,version,payload,"Чтение вложений",
      undefined,undefined,async tx=>{
        for (const {run,attachment,fingerprint} of results) {
          check();
          const current=await tx.getFirstAsync<{id:string}>(
            "SELECT a.id FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id "+
            "WHERE a.id=? AND e.id=? AND e.record_status='active' AND a.name=? AND a.mime=?",
            [attachment.id,id,attachment.name,attachment.mime]);
          if (!current || await fingerprintExtractionSource(tx,attachment.id)!==fingerprint)
            throw new MemoryConflictError("stale_memory_version");
          await writeRecognition(tx,attachment.id,mediaKind({uri:"",name:attachment.name,mimeType:attachment.mime}),run);
        }
        check();
      });
  });
}
