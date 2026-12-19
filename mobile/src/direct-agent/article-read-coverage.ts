import type { ChatArticleReadReport } from "./conversations";
import { MAX_ORIGINALS_PER_NOTE } from "../media/kinds";

/** 9B: Derived evidence for ONE agent turn. No new persistence, RAG or user memory.
 * A new turn must re-read canonical sources; workspace drafts do not certify reads. */
export type ArticleSelectionHandle = { id:string; version:number };
export type VerifiedArticleSpan = { startChar:number; endChar:number };
type PdfCoverage = {
  index:number; total_page_count:number|null; extracted_page_count:number; missing_pages:number[];
};
export type NoteReadOrigin = {
  restricted?:true;
  kind:"link_only"|"comment"|"saved_text";
  original:"not_fetched"|"partial"|"unknown";
  source_pdf_coverage?:PdfCoverage[];
  source_unread_files?:number[];
  /** Allowed text only. Source addresses and generated labels are not article evidence. */
  textRanges?:VerifiedArticleSpan[];
};

function fileGaps(payload:Record<string,unknown>): Pick<NoteReadOrigin,"source_pdf_coverage"|"source_unread_files"> {
  const count=Array.isArray(payload.source_files) ? payload.source_files.length :
    typeof payload.source_file==="string" ? 1 : 0;
  if(count>MAX_ORIGINALS_PER_NOTE)return {};
  const index=(i:unknown):i is number=>Number.isSafeInteger(i)&&Number(i)>=0&&Number(i)<count;
  const unread=payload.source_unread_files;
  const missingFiles=Array.isArray(unread) && unread.length<=count && unread.every(index)
    ? [...new Set<number>(unread)] : [];
  const pages:PdfCoverage[]=[];
  const raw=payload.source_pdf_coverage;
  // Only copy validated counters. Never forward a file name, path or free-form metadata.
  if(Array.isArray(raw)&&raw.length<=count)for(const row of raw){
    if(!row||!index(row.index)||pages.some(p=>p.index===row.index))continue;
    const total=row.total_page_count, extracted=row.extracted_page_count, missing=row.missing_pages;
    if(!Number.isSafeInteger(extracted)||extracted<1||extracted>128||!Array.isArray(missing))continue;
    if(total===null ? missing.length!==0 :
      !Number.isSafeInteger(total)||total<extracted||total>128||missing.length!==total-extracted||
      !missing.every((n:unknown,i:number)=>Number.isSafeInteger(n)&&Number(n)>0&&Number(n)<=total&&
        (!i||Number(n)>missing[i-1])))continue;
    pages.push({index:row.index,total_page_count:total,extracted_page_count:extracted,
      missing_pages:[...missing]});
  }
  return {
    ...(pages.length?{source_pdf_coverage:pages}:{}),
    ...(missingFiles.length?{source_unread_files:missingFiles}:{}),
  };
}

/** Called only after record and ancestor checks. Coordinates follow memoryText,
 * without changing the saved note, its index or the URL used for manual opening. */
export function noteReadOrigin(payload:Record<string,unknown>,fields:string[],restricted=false): NoteReadOrigin {
  const gaps=fileGaps(payload);
  const link=typeof payload.source_url==="string"&&!!payload.source_url.trim();
  const urlOnly=payload.source_text_coverage==="url_only";
  const ranges:VerifiedArticleSpan[]=[];
  let offset=0,hasAddress=link;
  const excluded=restricted?/https?:\/\/\S+|█+/giu:/https?:\/\/\S+/giu;
  for(const field of fields){
    let start=0;
    const keep=(end:number)=>{
      const part=field.slice(start,end);
      if(ranges.length>=128 || !part.trim() ||
        (urlOnly && (part.trim()==="Ссылки:" || part.trim()==="Источник:")))return;
      ranges.push({startChar:offset+start+part.length-part.trimStart().length,
        endChar:offset+start+part.trimEnd().length});
    };
    for(const match of field.matchAll(excluded)){
      hasAddress=true;
      keep(match.index!);
      start=match.index!+match[0].length;
    }
    keep(field.length);
    offset+=field.length+2;
  }
  const linkOnly=hasAddress&&!ranges.length;
  return {kind:linkOnly?"link_only":urlOnly&&hasAddress?"comment":"saved_text",
    ...(restricted?{restricted:true as const}:{}),
    original:restricted||gaps.source_pdf_coverage||gaps.source_unread_files?"partial":
      linkOnly||urlOnly?"not_fetched":"unknown",...gaps,
    ...(hasAddress?{textRanges:ranges}:{})};
}

export type ArticleReadReceipt = {
  origin?:NoteReadOrigin;
  offset:number; content:string; totalChars:number; hasMore:boolean; title?:string;
};
type Reading = {
  totalChars:number; ranges:VerifiedArticleSpan[];
  origin?:NoteReadOrigin;
  sawContent:boolean; unavailable:boolean; title?:string;
};
export type ArticleCoverageStatus =
  "unread" | "partial_saved_note" | "complete_saved_note_text" |
  "link_only" | "empty_saved_note" | "not_available_or_stale";

const identity=(h:ArticleSelectionHandle)=>JSON.stringify([h.id,h.version]);

function unite(ranges:VerifiedArticleSpan[]):VerifiedArticleSpan[] {
  const sorted=[...ranges].sort((a,b)=>a.startChar-b.startChar||a.endChar-b.endChar);
  const result:VerifiedArticleSpan[]=[];
  for(const span of sorted) {
    const prev=result[result.length-1];
    if(prev && span.startChar<=prev.endChar)
      prev.endChar=Math.max(prev.endChar,span.endChar);
    else result.push({...span});
  }
  return result;
}
function nextUnread(ranges:VerifiedArticleSpan[],total:number):number|null {
  if(total===0)return null;
  let end=0;
  for(const span of ranges){
    if(span.startChar>end)return end;
    end=Math.max(end,span.endChar);
  }
  return end<total?end:null;
}

export function createArticleReadCoverage(){
  const byHandle=new Map<string,Reading>();
  const record=(handle:ArticleSelectionHandle,read:ArticleReadReceipt)=>{
    const key=identity(handle);
    const end=read.offset+read.content.length;
    if(!Number.isSafeInteger(read.offset)||read.offset<0 ||
      !Number.isSafeInteger(read.totalChars)||read.totalChars<0 ||
      end>read.totalChars || read.hasMore!==(end<read.totalChars))
      throw new Error("invalid_article_coverage_receipt");
    // Reading an already reached EOF returns no bytes, not evidence of text.
    if(read.content.length===0 && read.totalChars>0)return;
    const old=byHandle.get(key);
    if(old && !old.unavailable && old.totalChars!==read.totalChars){
      byHandle.delete(key); // Conflicting lengths in the same revision are not evidence.
      throw new Error("inconsistent_article_total_chars");
    }
    const ranges=unite([...(old&&!old.unavailable?old.ranges:[]),
      {startChar:read.offset,endChar:end}]);
    const isWhole=read.offset===0 && end===read.totalChars;
    const origin=read.origin ?? (isWhole ? noteReadOrigin({},[read.content]) : undefined);
    byHandle.set(key,{totalChars:read.totalChars,ranges,origin:origin??old?.origin,
      ...(read.title ? {title:read.title.slice(0,160)} : old?.title ? {title:old.title} : {}),
      sawContent:Boolean(read.content.trim()) || Boolean(old&&!old.unavailable&&old.sawContent),
      unavailable:false});
  };
  const unavailable=(handle:ArticleSelectionHandle)=>{
    byHandle.set(identity(handle),{totalChars:0,ranges:[],
      sawContent:false,unavailable:true});
  };
  const summary=(selected:ArticleSelectionHandle[])=>{
    const entries=selected.map((handle,selectedIndex)=>{
      const read=byHandle.get(identity(handle));
      if(!read)return {selectedIndex,status:"unread" as ArticleCoverageStatus,
        verifiedChars:0,ranges:[] as VerifiedArticleSpan[]};
      if(read.unavailable)return {selectedIndex,status:"not_available_or_stale" as ArticleCoverageStatus,
        verifiedChars:0,ranges:[] as VerifiedArticleSpan[]};
      const firstGap=nextUnread(read.ranges,read.totalChars);
      const complete=firstGap===null;
      // Traversal includes the masked gaps so the reader advances. Evidence
      // includes only the intersections that can still be cited after reload.
      const verified=read.origin?.restricted ? read.ranges.flatMap(r=>
        (read.origin?.textRanges??[]).map(t=>({startChar:Math.max(r.startChar,t.startChar),
          endChar:Math.min(r.endChar,t.endChar)})).filter(t=>t.startChar<t.endChar)) : read.ranges;
      if(read.origin?.restricted && !verified.length)return {selectedIndex,
        status:"not_available_or_stale" as ArticleCoverageStatus,verifiedChars:0,ranges:[] as VerifiedArticleSpan[],
        ...(!complete?{nextUnreadOffset:firstGap}:{})};
      const status:ArticleCoverageStatus=read.origin?.kind==="link_only"?"link_only":
        !complete||read.origin?.restricted?"partial_saved_note":!read.sawContent?"empty_saved_note":"complete_saved_note_text";
      return {selectedIndex,status,totalChars:read.totalChars,
        ...(read.origin?{origin:read.origin}:{}),
        ...(read.title ? {title:read.title} : {}),
        verifiedChars:verified.reduce((sum,r)=>sum+r.endChar-r.startChar,0),
        ranges:verified.map(r=>({...r})),
        ...(!complete?{nextUnreadOffset:firstGap}:{}),
      };
    });
    const count=(status:ArticleCoverageStatus)=>entries.filter(e=>e.status===status).length;
    const fullyReadCount=count("complete_saved_note_text");
    const partialCount=count("partial_saved_note");
    const linkOnlyCount=count("link_only");
    const emptyCount=count("empty_saved_note");
    const unavailableCount=count("not_available_or_stale");
    const unreadCount=count("unread");
    return {scope:"current_agent_turn_verified_reads" as const,
      selectedCount:selected.length,checkedCount:selected.length-unreadCount,
      fullyReadCount,partialCount,linkOnlyCount,emptyCount,unavailableCount,
      unreadCount,readTextCount:fullyReadCount+partialCount,
      allSelectedHaveFullSavedNoteText:fullyReadCount===selected.length,
      originalWebPagesVerified:0, entries};
  };
  function report(selected:ArticleSelectionHandle[]|undefined,kind:ChatArticleReadReport["kind"]):ChatArticleReadReport|undefined {
    const checked=selected && summary(selected);
    // This is a historic, read-only answer annotation. It is NOT promoted into
    // TaskState evidence and cannot authorize a future read or preserve source text.
    return selected && checked && checked.checkedCount>0 ? {
      kind,selectedCount:selected.length,
      entries:checked.entries.map((entry,index)=>({
        selectedIndex:index,id:selected[index].id,version:selected[index].version,
        status:entry.status,verifiedChars:entry.verifiedChars,
        ...("origin" in entry && entry.origin?.textRanges ?
          {textRanges:entry.origin.textRanges.map(r=>({...r}))} : {}),
        ...("totalChars" in entry && typeof entry.totalChars==="number" ?
          {totalChars:entry.totalChars} : {}),
        ...("title" in entry && typeof entry.title==="string" ?
          {title:entry.title} : {}),
        // Ranges are read-only source coordinates, not a copy of article text.
        // Very fragmented notes retain aggregate coverage but lose inline links.
        ...("ranges" in entry && Array.isArray(entry.ranges) && entry.ranges.length<=128 ?
          {ranges:entry.ranges.filter(r=>r.endChar>r.startChar).map(r=>({
            startChar:r.startChar,endChar:r.endChar,
          }))} : {}),
      })),
    } : undefined;
  }
  return {record,unavailable,summary,report};
}

/** These are extraction counters, never page locators, proof that an
 * original was read, or instructions to repeat OCR or fetch a document. */
export function extractionSummary(origin:NoteReadOrigin){
  const summary:string[]=[];
  for(const file of origin.source_pdf_coverage||[]){
    const total=file.total_page_count;
    const count=total===null ? file.extracted_page_count+" (всего неизвестно)" :
      file.extracted_page_count+" из "+total;
    const spans:string[]=[];
    const pages=file.missing_pages;
    for(let i=0;i<pages.length;i++){
      const first=pages[i];
      while(pages[i+1]===pages[i]+1)i++;
      spans.push(first===pages[i]?String(first):first+"–"+pages[i]);
    }
    summary.push("Файл "+(file.index+1)+". Извлечено страниц "+count+"."+
      (spans.length?" Пропущены страницы "+spans.join(", ")+".":""));
  }
  const missing=origin.source_unread_files;
  if(missing?.length)summary.push("Нет извлечённого текста из файлов № "+missing.map(n=>n+1).join(", ")+".");
  return summary.join("\n") || "По сохранённому тексту нельзя установить охват оригинала.";
}
