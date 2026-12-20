import { parseMarkdown } from "../components/markdown-parse";
import type { ChatArticleReadReport } from "./conversations";

/** Model-side notation is never an authorization. A click becomes possible only
 * for one bounded range actually delivered by the canonical note reader in
 * this assistant turn. Numbers are UTF-16 offsets in the saved note text. */
export const ARTICLE_CITATION_GUIDE =
  "При выжимке выбранных сохранённых статей ставь после каждого фактического вывода " +
  "ссылку вида [[S1:0-250]]: S1 — первый элемент выбранной подборки (selectedIndex=0), S2 — второй (selectedIndex=1); 0-250 — " +
  "точный диапазон startChar-endChar из фактически прочитанного evidence. " +
  "Для другого материала используй S2, S3 и так далее; диапазоны не угадывай, " +
  "не ссылайся на unread, устаревшие, пустые и link-only материалы. " +
  "Если не нашлось проверенного прочитанного диапазона, прямо укажи, что вывод без источника. " +
  "Ссылка подтверждает только чтение диапазона сохранённой заметки, не проверку " +
  "содержания вывода и не чтение оригинальной веб-страницы. ";

/** Shared across Responses, Anthropic and OpenAI-compatible providers;
 * this changes instruction quality, not source authorization. */
export const ARTICLE_SYNTHESIS_GUIDE =
  "При сравнении нескольких сохранённых материалов сначала раздели согласующиеся " +
  "и противоречащие друг другу утверждения: не выдавай мнение одного источника " +
  "за общий факт и не усредняй противоречия без основания. Отдельно показывай " +
  "разные позиции и ссылки на реально прочитанные фрагменты каждого источника. " +
  "В origin учитывай пропуски оригинала и границы textRanges. comment — комментарий к ссылке, не текст сайта. " +
  "Если часть выбранных материалов не прочитана, доступ отозван, сохранена лишь " +
  "ссылка без текста или исчерпан лимит запросов, считай сводку ЧАСТИЧНОЙ и " +
  "укажи количество и тип пропусков из selected_article_read_coverage. " +
  "Число выбранных статей не равно количеству прочитанных и не равно общему числу " +
  "найденных; не заявляй, что прочитаны все, пока coverage этого не подтверждает. " +
  "При уточнении темы продолжай исходную зафиксированную подборку, но перечитывай " +
  "актуальные версии заметок; краткий workspace — черновик, не свидетельство. ";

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

/** Ordinary reads get temporary N labels to prevent collisions with the
 * selected-article numbering. Persist only the references in the final reply,
 * in first appearance order. The existing renderer validates them again. */
export function bindNoteCitations(answer:string,source?:ChatArticleReadReport):
  {text:string;report?:ChatArticleReadReport} {
  const entries:ChatArticleReadReport["entries"]=[];
  const mixed=answer.includes("[[S");
  const text=answer.replace(/\[\[N(\d{1,4}):(\d{1,9})-(\d{1,9})\]\]/g,(_,n,a,b)=>{
    const pointer={index:Number(n),startChar:Number(a),endChar:Number(b)};
    const row=source?.entries[pointer.index-1];
    if(!row || mixed || !resolveArticleCitation(source,pointer) || pointer.endChar-pointer.startChar>6000)
      return "〔источник не проверен〕";
    let selectedIndex=entries.findIndex(e=>e.id===row.id);
    if(selectedIndex<0)selectedIndex=entries.push({...row,selectedIndex:entries.length})-1;
    return "[[S"+(selectedIndex+1)+":"+pointer.startChar+"-"+pointer.endChar+"]]";
  });
  return entries.length ? {text,report:{kind:"cited_note_reads",selectedCount:entries.length,entries}} : {text};
}

/** Derive positions from the very same Markdown blocks the owner saw.
 * Never infer a list from source order, unlinked prose or an old task draft. */
export function shownNoteItems(text:string,report:ChatArticleReadReport) {
  if(text.length>6000)return;
  type Line={label:string;refs:ResolvedArticleCitation[]};
  const items:Line[]=[],before:Line[]=[],after:Line[]=[];
  let mode:"numbered"|"bullet"|"table"|undefined,ended=false;
  const lines=parseMarkdown(text,true);
  const seen=new Set<string>();
  for(const block of lines){
    const table=block.kind==="paragraph" && block.spans[0]?.text.trimStart().startsWith("|");
    if(block.kind==="blank")continue;
    if(!("spans" in block))return;
    const kind=table?"table":block.kind;
    const isItem=kind==="numbered" || kind==="bullet" || kind==="table";
    if(isItem){
      if(ended || items.length>=24 || mode && mode!==kind)return;
      mode=kind;
      if("depth" in block && block.depth!==0)return;
      if(block.kind==="numbered" && Number(block.number)!==items.length+1)return;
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
    if(table){
      if(!items.length && !refs.length && ["| № | Позиция |","| --- | --- |"].includes(label.trim()))continue;
      const cells=label.trim().split("|");
      if(cells.length!==4 || cells[0] || cells[3] || cells[1].trim()!==String(items.length+1))return;
      label=cells[2];
    }
    if(!refs.length || !label.replace(ARTICLE_CITATION_RE,"").trim() || label.includes("|"))return;
    items.push({label:label.trim(),refs});
  }
  return items.length?{items,before,after}:undefined;
}
