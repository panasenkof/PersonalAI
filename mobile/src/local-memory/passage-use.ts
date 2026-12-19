import type { EntityRecord } from "./types";
import { MemoryConflictError } from "./types";
import type { SQL } from "./repository/shared";

type Payload=Record<string,unknown>;
export type PassageSpan={field:"body"|"extracted_text";startChar:number;endChar:number};
export type PassageUse={format:1;decisionId:string;members:number;version:number;spans:PassageSpan[]};

export const restrictedPassages=(payload:Payload)=>Object.prototype.hasOwnProperty.call(payload,"persai_passage_use");
/** Used only with fixed aliases in queries that cannot isolate passages.
 * A null, unknown or malformed decision is never an unrestricted record. */
export const unrestrictedSQL=(alias:"e"|"d"="e")=>
  "(CASE WHEN json_valid("+alias+".payload_json) THEN json_type("+alias+".payload_json,'$.persai_passage_use') IS NULL ELSE 0 END)";

export const withdrawalReason="Отозвано использование фрагментов";

/** Exact UTF-16 offsets. Never re-find the first identical phrase after an edit.
 * A field not reviewed as part of this decision is withheld as a whole. */
function projection(payload:Payload,version:number):Payload|null{
  const use=payload.persai_passage_use as PassageUse;
  if(!use || use.format!==1 || Object.keys(use).length!==5 || typeof use.decisionId!=="string" ||
     !/^[a-zA-Z0-9_-]{6,128}$/.test(use.decisionId) || !Number.isSafeInteger(use.members) ||
     use.members<1 || use.members>24 || !Number.isSafeInteger(version) || version<2 || use.version!==version ||
     !Array.isArray(use.spans) || !use.spans.length || use.spans.length>64 ||
     use.spans.some(s=>!s || Object.keys(s).length!==3 || (s.field!=="body" && s.field!=="extracted_text")))return null;
  const result:Payload={};

  for(const field of ["body","extracted_text"] as const){
    const text=payload[field],spans=use.spans.filter(s=>s.field===field);
    if(typeof text!=="string" || !text.trim()){
      if(spans.length)return null;
      continue;
    }
    let out="",prior=0;
    for(const {startChar:start,endChar:end} of spans){
      if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<prior || end<=start ||
         end>text.length || /[\udc00-\udfff]/.test(text.charAt(start)) ||
         /[\ud800-\udbff]/.test(text.charAt(end-1)))return null;
      out+=text.slice(prior,start)+"█".repeat(end-start);
      prior=end;
    }
    result[field]=spans.length ? out+text.slice(prior) : "█".repeat(text.length);
  }
  return result;
}

export function projectPassages(payload:Payload,version:number):Payload|null{
  const view=projection(payload,version);
  return view && Object.values(view).some(v=>/[^\s█]/u.test(String(v)))?view:null;
}

/** A decision is usable only with the very same committed content.
 * Plain subjects never issue this extra read. No lookup by value or digest. */
export async function allowedPassages(db:Pick<SQL,"getFirstAsync">,id:string,version:number,payload:Payload){
  if(!restrictedPassages(payload))return payload;
  const view=projectPassages(payload,version);
  if(!view)return null;
  const row=await db.getFirstAsync<{after_json:string}>(
    "SELECT after_json FROM memory_revisions WHERE entity_id=? AND version=? "+
    "AND record_type='entity' AND actor_kind='user' AND reason=?",[id,version,withdrawalReason]);
  return row && snapshotMatches(row.after_json,id,version,payload)?view:null;
}

export function snapshotMatches(raw:string,id:string,version:number,payload:Payload){
  try{
    const saved=JSON.parse(raw);
    return saved.id===id && saved.record_version===version && JSON.stringify(saved.payload)===JSON.stringify(payload);
  }catch{return false;}
}

type PassageRecord={id:string;collectionId:string;version:number};
export type PassageTarget=PassageRecord & {spans:(PassageSpan & {original:string})[]};
export type WithdrawalReceipt={decisionId:string;records:PassageRecord[]};

export async function changedUse(tx:Pick<SQL,"getFirstAsync">,before:EntityRecord,
  record:PassageRecord,decisionId:string,members:number,spans?:PassageTarget["spans"]):Promise<Payload>{
  const invalid=()=>new MemoryConflictError("invalid_note_passage");
  if(record.id!==before.id || record.version!==before.record_version || record.collectionId!==before.collection_id)
    throw invalid();
  if(spans){
    if(restrictedPassages(before.payload) || !Array.isArray(spans) || !spans.length || spans.length>64)throw invalid();
    const use:PassageUse={format:1,decisionId,members,version:before.record_version+1,
      spans:spans.map(({field,startChar,endChar,original})=>{
        const text=before.payload[field];
        if(typeof text!=="string" || typeof original!=="string" || !original.trim() ||
          text.slice(startChar,endChar)!==original)throw invalid();
        return {field,startChar,endChar};
      })};
    const payload={...before.payload,persai_passage_use:use};
    if(!projection(payload,use.version))throw invalid();
    return payload;
  }
  const {persai_passage_use:raw,...prior}=before.payload;
  const use=raw as PassageUse;
  if(!projection(before.payload,record.version) || use.decisionId!==decisionId || use.members!==members)throw invalid();
  const row=await tx.getFirstAsync<{before_json:string;after_json:string}>(
    "SELECT before_json,after_json FROM memory_revisions WHERE entity_id=? AND version=? "+
    "AND record_type='entity' AND actor_kind='user' AND reason=?",[before.id,before.record_version,withdrawalReason]);
  if(!row)throw invalid();
  const old=JSON.parse(row.before_json),last=JSON.parse(row.after_json);
  if(last.id!==before.id || last.record_version!==record.version || old.id!==before.id ||
    old.record_version!==record.version-1 || old.collection_id!==before.collection_id ||
    old.sensitivity!==before.sensitivity || JSON.stringify(old.payload)!==JSON.stringify(prior) ||
    JSON.stringify(last.payload)!==JSON.stringify(before.payload))throw invalid();
  return prior;
}
