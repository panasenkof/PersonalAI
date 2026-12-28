import { parseInline, parseMarkdown, tableParts, type Block } from "../components/markdown-parse";
import type { ChatArticleReadReport } from "./conversations";

/** Model-side notation is never an authorization. A click becomes possible only
 * for one bounded range actually delivered by the canonical note reader in
 * this assistant turn. Numbers are UTF-16 offsets in the saved note text. */
export type ArticleCitationPointer = {
  index:number; startChar:number; endChar:number;
};
export type ResolvedArticleCitation = ArticleCitationPointer & {
  id:string;version:number;title:string;
};

export const ARTICLE_CITATION_RE = /\[\[S([0-9]{1,4}):([0-9]{1,9})-([0-9]{1,9})\]\]/g;

export function resolveArticleCitation(
  report:ChatArticleReadReport | undefined, citation:ArticleCitationPointer,
):ResolvedArticleCitation | null {
  if(!report || !Number.isSafeInteger(citation.index) ||
      citation.index<1 || citation.index>report.selectedCount ||
      !Number.isSafeInteger(citation.startChar) ||
      !Number.isSafeInteger(citation.endChar) ||
      citation.startChar<0 || citation.endChar<=citation.startChar)
    return null;
  const entry=report.entries[citation.index-1];
  if(!entry || entry.selectedIndex!==citation.index-1 ||
    (entry.status!=="complete_saved_note_text" &&
     entry.status!=="partial_saved_note") ||
    (entry.textRanges && !entry.textRanges.some(range=>
      range.startChar<=citation.startChar && range.endChar>=citation.endChar)) ||
    !entry.ranges || !entry.ranges.some(range=>
      range.startChar<=citation.startChar && range.endChar>=citation.endChar))
    return null;
  return { ...citation,id:entry.id,version:entry.version,
    title:entry.title || "Материал без названия" };
}

/** Used only for a neutral provenance hint; not a factual verifier.
 * Invalid markers stay unlinked, never open a model-invented note ID. */
export function articleCitationCounts(text:string,report:ChatArticleReadReport){
  let valid=0,invalid=0;
  for(const match of text.matchAll(ARTICLE_CITATION_RE)) {
    const citation={index:Number(match[1]),startChar:Number(match[2]),
      endChar:Number(match[3])};
    if(resolveArticleCitation(report,citation))valid++;
    else invalid++;
  }
  return {valid,invalid};
}

/** Ordinary reads get temporary N labels in the model's working order. Persist only the references in the final reply,
 * in first appearance order. The existing renderer validates them again. */
export function bindNoteCitations(answer:string,source?:ChatArticleReadReport):
  {text:string;report?:ChatArticleReadReport} {
  const entries:ChatArticleReadReport["entries"]=[];
  const mixed=answer.includes("[[S");
  const unverified="〔источник не проверен〕";
  const text=answer.replace(/\[\[N(\d{1,4}):(\d{1,9})-(\d{1,9})\]\]/g,(_,n,a,b)=>{
    const pointer={index:Number(n),startChar:Number(a),endChar:Number(b)};
    const row=source?.entries[pointer.index-1];
    const ref=resolveArticleCitation(source,pointer);
    if(!row || mixed || !ref || pointer.endChar-pointer.startChar>6000)
      return unverified;
    let selectedIndex=entries.findIndex(e=>e.id===row.id);
    if(selectedIndex<0)selectedIndex=entries.push({...row,selectedIndex:entries.length})-1;
    return "[[S"+(selectedIndex+1)+":"+pointer.startChar+"-"+pointer.endChar+"]]";
  // A label without exact positions is not a reference either.
  }).replace(/\[\[N\d[^\]\n]*\]\]/g,unverified);
  return entries.length ? {text,report:{kind:"cited_note_reads",selectedCount:entries.length,entries}} : {text};
}

/** Derive positions from the very same Markdown blocks the owner saw.
 * Never infer a list from source order, unlinked prose or an old task draft. */
export function shownNoteItems(text:string,report:ChatArticleReadReport) {
  if(text.length>6000)return;
  type Line={label:string;refs:ResolvedArticleCitation[]};
  const items:Line[]=[],before:Line[]=[],after:Line[]=[];
  let mode:"numbered"|"bullet"|undefined,ended=false;
  const lines:Block[]=[];
  const parts=tableParts(text);
  if(!parts.length)lines.push(...parseMarkdown(text,true));
  else {
    let found=false;
    for(const part of parts){
      if(typeof part==="string"){
        const blocks=parseMarkdown(part,true);
        if(blocks.some(b=>b.kind==="bullet" || b.kind==="numbered"))return;
        lines.push(...blocks);
        continue;
      }
      const [header,...rows]=part;
      // Only a single ordinal + description table is a shown list.
      // Keep headings with references, numbers or currency out of this conversion.
      if(found || header.length!==2 || header.some(cell=>!cell || /[\d\[\]₽€£]/u.test(cell)))return;
      found=true;
      for(const [number,label] of rows)
        lines.push({kind:"numbered",depth:0,number,spans:parseInline(label,{},true)});
    }
  }
  const seen=new Set<string>();
  for(const block of lines){
    if(block.kind==="blank")continue;
    if(!("spans" in block))return;
    const kind=block.kind;
    const isItem=kind==="numbered" || kind==="bullet";
    if(isItem){
      if(ended || mode && mode!==kind)return;
      mode=kind;
      if(block.depth!==0)return;
      if(kind==="numbered" && block.number!==String(items.length+1))return;
    }else if(kind!=="paragraph" && kind!=="heading")return;
    const refs:ResolvedArticleCitation[]=[];
    let label="";
    for(const span of block.spans){
      if(span.citation){
        const ref=resolveArticleCitation(report,span.citation);
        if(!ref || ref.endChar-ref.startChar>6000 || refs.length>=6)return;
        const key=JSON.stringify([ref.id,ref.version,ref.startChar,ref.endChar]);
        if(seen.has(key))return;
        seen.add(key);
        refs.push(ref);
        label+=span.text;
      }else{
        if(span.code || span.url || span.text.includes("[[") || span.text.includes("〔источник не проверен〕"))return;
        label+=span.text;
      }
    }
    if(!isItem){
      // A caption or caveat belongs to the answer, not to the next numbered row.
      if(items.length)ended=true;
      (ended?after:before).push({label:label.trim(),refs});
      continue;
    }
    if(!refs.length || !label.replace(ARTICLE_CITATION_RE,"").trim() || label.includes("|"))return;
    items.push({label:label.trim(),refs});
  }
  return items.length?{items,before,after}:undefined;
}
