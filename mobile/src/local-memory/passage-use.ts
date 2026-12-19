import type { SQL } from "./repository/shared";

type Payload=Record<string,unknown>;
export type PassageSpan={field:"body"|"extracted_text";startChar:number;endChar:number};
export type PassageUse={format:1;decisionId:string;members:number;version:number;spans:PassageSpan[]};

export const restrictedPassages=(payload:Payload)=>Object.hasOwn(payload,"persai_passage_use");
export const withdrawalReason="Отозвано использование фрагментов";

/** Exact UTF-16 offsets. Never re-find the first identical phrase after an edit.
 * A field not reviewed as part of this decision is withheld as a whole. */
export function projectPassages(payload:Payload,version:number):Payload|null{
  const use=payload.persai_passage_use as PassageUse;
  if(!use || use.format!==1 || Object.keys(use).length!==5 || typeof use.decisionId!=="string" ||
     !/^[a-zA-Z0-9_-]{6,128}$/.test(use.decisionId) || !Number.isSafeInteger(use.members) ||
     use.members<1 || use.members>24 || !Number.isSafeInteger(version) || version<2 || use.version!==version ||
     !Array.isArray(use.spans) || !use.spans.length || use.spans.length>64 ||
     use.spans.some(s=>!s || Object.keys(s).length!==3 || (s.field!=="body" && s.field!=="extracted_text")))return null;
  const result:Payload={};
  let visible=false;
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
    if(/[^\s█]/u.test(String(result[field])))visible=true;
  }
  return visible?result:null;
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
  if(!row)return null;
  try{
    const saved=JSON.parse(row.after_json);
    if(saved.id!==id || saved.record_version!==version || JSON.stringify(saved.payload)!==JSON.stringify(payload))return null;
  }catch{return null;}
  return view;
}
