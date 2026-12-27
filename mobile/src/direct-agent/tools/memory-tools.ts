import { checkedTotals,expandQuantityRanges,operationMark,quantityEvidence,subtotal,subtotalPrefix,totalsField,type Quantity } from "../verified-quantities";
import { extractionSummary, type NoteReadOrigin } from "../article-read-coverage";
import { ARTICLE_CITATION_RE, resolveArticleCitation, shownNoteItems } from "../article-citations";
import type { correctionTool } from "./correction-tool";
import type { DirectAgentOptions } from "../engine";
import { parseListing, type ChatListing } from "../conversations";
import { validPhraseSet, type CatalogHandle, type NoteFilter, type NotePageOptions } from "../../local-memory/agent-catalog";
import { calendarMentions, calendarBoundary, isCalendarDate, isRecordedInstant } from "../../local-memory/temporal-claims";
import { matchingSnippets } from "../../local-memory/query";
import { inEventOrder, usedNotes,OBSERVATION_READ_HINT } from "../context";
import { EXCERPT_CHARS, SEARCH_LIMIT_HINT, SEARCH_PAGE_SIZE } from "../search-window";
import type { ToolSpec, TurnState } from "./types";
import { checkedPage, queryParameters, text } from "./helpers";

const optionalText={type:["string","null"]};
const filterFields={
  query:optionalText,collectionId:optionalText,
  queryTerms:{type:["array","null"],items:{type:"string"},maxItems:12,
    description:"Вместо query — любая из 1–12 точных фраз по 2–100 символов. Без knownBefore. Иначе null."},
  includeDescendants:{type:"boolean",description:"Включить вложенные разделы только с collectionId"},
  knownBefore:{...optionalText,description:"Что было известно до местного дня YYYY-MM-DD исключительно. Без других дат. Только доступные сейчас версии записей. historicalGaps=true означает неполную историю. Фраза ищется в текущем индексе, для всех записей укажи query=null. Не доказывает отсутствие событий."},
  savedFrom:{...optionalText,description:"Дата сохранения с местного дня YYYY-MM-DD включительно. Не дата события."},
  savedBefore:{...optionalText,description:"До местного дня YYYY-MM-DD исключительно. Укажи обе границы."},
  publicationFrom:{...optionalText,description:"Для ссылок с заявленной датой публикации. День YYYY-MM-DD включительно, отдельно от сохранения."},
  publicationBefore:{...optionalText,description:"Конечный день публикации YYYY-MM-DD исключительно."},
  linksOnly:{type:"boolean",description:"Только сохранённые статьи и другие записи со ссылкой, новые первыми. Сочетается с темой и датами, кроме knownBefore."},
  unknownPublicationOnly:{type:"boolean",description:"Только ссылки без надёжной даты публикации, без других дат."},
};
const reviewFields={
  periodFrom:{...optionalText,description:"Обзор событий с readPage=true, query или queryTerms. Начало YYYY-MM-DD. Читаются короткие фрагменты страницы, включая записи без даты. Иначе null."},
  periodBefore:{...optionalText,description:"Конец периода событий YYYY-MM-DD исключительно. Без фильтра по дате сохранения."},
};
// Group successive verified catalogue pages only when the model explicitly
// requests a wide review. Never increase the SQL page or model call limit.
const PAGE_SIZE=50, PAGE_CHARS=6000, REVIEW_PAGES=4;
const pageFields={...reviewFields,
  readPage:{type:["boolean","null"],description:"true — прочитать фрагменты для сводки и расчёта. Можно объединить до четырёх страниц по 50 записей и 6000 знаков. Для полного обзора за период можно без ключевых слов. Для одних метаданных null."},
  limit:{type:["integer","null"]},beforeUpdatedAt:optionalText,beforeCreatedAt:optionalText,beforeId:optionalText};

type SavedWindows=Map<string,Pick<NoteFilter,"savedFrom"|"savedBefore"|"knownBefore">>;
const CATALOG_HINTS={
  unknown_field:"Передай только поля из схемы инструмента.",
  query_or_terms:"query — фраза до 200 символов. queryTerms — от 1 до 12 фраз по 2–100 символов. Укажи одно из двух, другое null. С knownBefore доступен только query.",
  flag_type:"includeDescendants, linksOnly, unknownPublicationOnly и readPage — true или false.",
  section_missing:"includeDescendants=true требует collectionId. Укажи раздел или передай false, если нужны все записи.",
  links_with_known:"linksOnly не сочетается с knownBefore. Убери одно из условий.",
  one_date_filter:"Оставь один вид дат: savedFrom и savedBefore, publicationFrom и publicationBefore, knownBefore или unknownPublicationOnly. Остальные null.",
  date_range:"Укажи обе границы днями YYYY-MM-DD, начало раньше конца. Конечный день не входит в период.",
  limit_range:"limit — целое от 1 до 50, с readPage=true до 200.",
  text_needs_filter:"Для чтения текста добавь query, queryTerms, период или раздел. Для одних названий передай readPage=null и периоды null.",
  text_with_known:"С knownBefore текст не читается. Передай readPage=null и периоды null.",
  review_conflict:"periodFrom и periodBefore не сочетаются с датами сохранения, публикации и linksOnly. Оставь одно условие.",
};
type CatalogReason=keyof typeof CATALOG_HINTS;
// Models often fill an unused field with "". Like null, it does not narrow the list.
const blanksAsNull=(args:Record<string,unknown>)=>Object.fromEntries(Object.entries(args).map(([k,v])=>[k,v===""?null:v]));
const catalogError=(reason:CatalogReason)=>({error:"invalid_catalog_arguments",reason,hint:CATALOG_HINTS[reason]});
function noteFilter(args:Record<string,unknown>,windows:SavedWindows,paged=false):NoteFilter|CatalogReason {
  if(Object.keys(args).some(k=>!Object.hasOwn(filterFields,k) && !(paged && Object.hasOwn(pageFields,k))))return "unknown_field";
  const {query,queryTerms,collectionId,includeDescendants,knownBefore,savedFrom,savedBefore,publicationFrom,publicationBefore,unknownPublicationOnly,linksOnly}=args;
  if((query!=null && (typeof query!=="string" || !query.trim() || query.length>200)) ||
    (queryTerms!=null && (!validPhraseSet(queryTerms) || query!=null || knownBefore!=null)))return "query_or_terms";
  if(collectionId!=null && typeof collectionId!=="string")return "unknown_field";
  if([includeDescendants,unknownPublicationOnly,linksOnly].some(v=>v!=null && typeof v!=="boolean"))return "flag_type";
  if(includeDescendants && collectionId==null)return "section_missing";
  if(linksOnly && knownBefore!=null)return "links_with_known";
  const base:NoteFilter={...(validPhraseSet(queryTerms)?{queryTerms:[...new Set(queryTerms.map(t=>t.trim()))].sort()}:{}),...(typeof query==="string"?{query:query.trim()}:{}),
    ...(typeof collectionId==="string"?{collectionId}:{}),...(includeDescendants?{includeDescendants:true}:{}),
    ...(linksOnly?{linkedOnly:true,sortBySaved:true}:{})};
  const saved=savedFrom!=null || savedBefore!=null,published=publicationFrom!=null || publicationBefore!=null;
  if(Number(saved)+Number(published)+Number(!!unknownPublicationOnly)+Number(knownBefore!=null)>1)return "one_date_filter";
  if(knownBefore!=null){
    if(typeof knownBefore!=="string" || !isCalendarDate(knownBefore))return "date_range";
    const key="known/"+knownBefore;
    if(!windows.has(key)){
      try { windows.set(key,{knownBefore:calendarBoundary(knownBefore).toISOString()}); }
      catch { return "date_range"; }
    }
    return {...base,sortBySaved:true,...windows.get(key)};
  }
  if(saved){
    if(typeof savedFrom!=="string" || typeof savedBefore!=="string" || savedFrom>=savedBefore)return "date_range";
    if(isCalendarDate(savedFrom) && isCalendarDate(savedBefore)) {
      // Keep the original absolute interval for count and all pages of this turn.
      const key=savedFrom+"/"+savedBefore;
      let interval=windows.get(key);
      if(!interval){
        try {
          const from=calendarBoundary(savedFrom).toISOString(),before=calendarBoundary(savedBefore).toISOString();
          if(from>=before)return "date_range";
          interval={savedFrom:from,savedBefore:before};
          windows.set(key,interval);
        } catch { return "date_range"; }
      }
      return {...base,sortBySaved:true,...interval};
    }
    if(isRecordedInstant(savedFrom) && isRecordedInstant(savedBefore))
      return {...base,sortBySaved:true,savedFrom,savedBefore};
    return "date_range";
  }
  if(published) {
    if(typeof publicationFrom!=="string" || typeof publicationBefore!=="string" ||
      !isCalendarDate(publicationFrom) || !isCalendarDate(publicationBefore) || publicationFrom>=publicationBefore)return "date_range";
    return {...base,linkedOnly:true,sortBySaved:true,publicationFrom,publicationBefore};
  }
  return unknownPublicationOnly ? {...base,linkedOnly:true,sortBySaved:true,unknownPublicationOnly:true} : base;
}

// Keep only labels for explicit, single-day references across pages. No
// passage is retained or dropped. A duplicated code is not an event identity.
type DateReview={
  groups:Map<string,{original:string[];copies:string[]}>;
  progress:{inWindowRecords:number;unresolvedRecords:number;possibleCopies:string[][]};
};
function reviewDates(entries:Record<string,unknown>[],prior?:DateReview):DateReview {
  const groups=prior?.groups??new Map<string,{original:string[];copies:string[]}>();
  let inWindowRecords=prior?.progress.inWindowRecords??0;
  let unresolvedRecords=prior?.progress.unresolvedRecords??0;
  for(const row of entries){
    const dates=row.calendar as ReturnType<typeof calendarMentions>|undefined;
    const matches=dates?.mentions.filter(m=>m.inWindow)??[];
    if(matches.length)inWindowRecords++;
    if(row.status!=="complete_saved_note_text" || !dates?.mentions.length || dates.limited || dates.invalid){
      unresolvedRecords++;
      continue;
    }
    if(matches.length!==1 || dates.mentions.length!==1 || typeof row.content!=="string" ||
       typeof row.linkAs!=="string" || (row.origin as NoteReadOrigin|undefined)?.textRanges)continue;
    const mark=operationMark(row.content);
    if(!mark)continue;
    const key=matches[0].day+"/"+mark.operation;
    const group=groups.get(key)??{original:[],copies:[]};
    group[mark.copy?"copies":"original"].push(row.linkAs);
    groups.set(key,group);
  }
  const possibleCopies=[...groups.values()].flatMap(g=>g.original.length===1 && g.copies.length?
    [[...g.original,...g.copies]]:[]);
  return {groups,progress:{inWindowRecords,unresolvedRecords,possibleCopies}};
}

/** ARCH-2: note search/read/list/count still use the same host ACL readers. */
export function memoryTools(
  options: DirectAgentOptions, turn: TurnState, edits:ReturnType<typeof correctionTool>,
): {search:ToolSpec;read:ToolSpec[];listing:ToolSpec[];readonly lastListing?:ChatListing;duplicates:ToolSpec[];citations:CatalogHandle[];readonly shownReply?:string;readonly answerOverride?:string;coverageWarning:()=>string;readCoverage:()=>string;coverageReply:(raw:string)=>string} {
  const {web, rememberSource, admitNoteHandle} = turn;
  const searched=new Set<string>();
  const readEvents=options.verifyNotes && options.verifyCatalog && options.readObservations;
  const readVersions=options.verifyNotes && options.readVersions;
  // A continuation belongs to this note and this turn. Never persist page text.
  const eventPages=new Map<string,{version:number;nextOffset?:number;partial:boolean}>();
  const citations:CatalogHandle[]=[];
  const values=new Map<string,Quantity>();
  let incompleteValues=false;
  function cite(id:string,version:number,passage?:Record<string,unknown>):Record<string,unknown>&{citeAs?:string}{
    if(!options.verifyNotes || !turn.readNotes.has(id))return {};
    let slot=citations.findIndex(n=>n.id===id);
    if(slot<0)slot=citations.push({id,version})-1;
    if(citations[slot]?.version!==version){
      if(passage)incompleteValues=true;
      return {};
    }
    const citeAs="N"+(slot+1);
    if(!passage || typeof passage.content!=="string")return {citeAs};
    const origin=passage.origin as NoteReadOrigin|undefined;
    const matches=quantityEvidence({content:passage.content,offset:Number(passage.offset??0),
      hasMore:passage.hasMore===true,origin});
    const quantities=matches.map(q=>{
      const at=citeAs+":"+q.startChar+"-"+q.endChar;
      if(values.has(at) && values.get(at)!.literal!==q.literal)
        incompleteValues=true;
      else values.set(at,q);
      return {at,literal:q.literal};
    });
    edits.remember(id,version,Number(passage.offset??0),passage.content,origin);
    return {citeAs,...(quantities.length?{quantities,limited:incompleteValues}:{}),
      ...(origin?.source_pdf_coverage || origin?.source_unread_files ?
        {coverageReply:"Для ответа об охвате оригинала верни только [[coverage:"+citeAs+"]]. Приложение покажет подтверждённые границы."}:{})};
  }
  function coverageReply(raw:string){
    const fail="Не удалось проверить охват исходного материала.";
    const markers=[...raw.matchAll(/\[\[coverage:N([1-9]\d*)\]\]/g)];
    if(markers.length!==1)return fail;
    const index=Number(markers[0][1]),handle=citations[index-1];
    if(!handle || !turn.readNotes.has(handle.id))return fail;
    const entry=turn.articleCoverage.summary([handle]).entries[0];
    if(!("origin" in entry) || !entry.origin || !entry.ranges.length)return fail;
    for(const range of entry.ranges){
      for(const allowed of entry.origin.textRanges??[range]){
        const start=Math.max(range.startChar,allowed.startChar);
        const end=Math.min(range.endChar,allowed.endChar,start+6000);
        if(end<=start)continue;
        const scope=entry.status==="complete_saved_note_text"?
          "Прочитан сохранённый текст целиком.":"Прочитана только часть сохранённого текста.";
        return extractionSummary(entry.origin)+"\n"+scope+" [[N"+index+":"+start+"-"+end+"]]";
      }
    }
    return fail;
  }
  let shownReply:string|undefined;
  // A rejected calculation blocks unverified prose, not further tool calls.
  let totalsFallback:string|undefined;
  const last=options.history.at(-1);
  const report=options.verifyNotes && last?.role==="assistant" &&
    last.noteSources?.length ? last.articleReadReport:undefined;
  const canCite=()=>citations.length>0;
  function readRange(at:unknown,observed:Parameters<typeof resolveArticleCitation>[0]){
    const m=typeof at==="string" && /^N([1-9]\d*):(0|[1-9]\d{0,6})-([1-9]\d{0,6})$/.exec(at);
    if(!m)return;
    const ref=resolveArticleCitation(observed,{index:Number(m[1]),startChar:Number(m[2]),endChar:Number(m[3])});
    return ref && turn.readNotes.has(ref.id) ? ref : undefined;
  }
  function canTotal(){
    return canCite() && !incompleteValues;
  }
  function limitedFiles(refs:CatalogHandle[]){
    const summaries=new Set<string>();
    for(const entry of turn.articleCoverage.summary(refs).entries){
      const origin="origin" in entry && entry.origin;
      if(origin && (origin.source_unread_files?.length || origin.source_pdf_coverage?.some(
        p=>p.missing_pages.length || p.total_page_count===null)))summaries.add(extractionSummary(origin));
    }
    return summaries;
  }
  async function totals(args:Record<string,unknown>){
    totalsFallback="Не удалось проверить все величины и их единицы. Подытог не рассчитан.";
    const invalid=(reason:string)=>({error:"invalid_quantity_selection",reason,
      hint:"При необходимости дочитай записи через read_local_note с totals=null. Исправь выбор по quantities и повтори totals, если инструмент ещё доступен. Не выдавай непроверенный итог."});
    if(!options.verifyNotes || !canTotal())
      return invalid("Нет согласованного набора прочитанных записей для расчёта.");
    if(Object.keys(args).some(k=>k!=="totals" && args[k]!=null))
      return invalid("При расчёте передай только totals, остальные поля должны быть null.");
    const observed=turn.articleCoverage.report(citations,"cited_note_reads");
    let reason="";
    const explain=(message:string)=>{reason=message;};
    const items=expandQuantityRanges(args.totals,values,
      i=>observed?.entries[i-1]?.status==="complete_saved_note_text",explain);
    if(!items)return invalid(reason);
    const unmeasured=items.filter(n=>n.role==="unmeasured");
    const numeric=items.filter(n=>n.role!=="unmeasured");
    const answer=unmeasured.length && !numeric.length && !values.size ?
      "Нет подтверждённых величин для расчёта." : checkedTotals(numeric,values,explain);
    if(!answer){
      if(numeric.some(n=>n.role==="copy" || n.role==="superseded"))
        totalsFallback="Не удалось подтвердить связь между операциями. Сверьте номера и исправления в источниках. Подытог не рассчитан.";
      return invalid(reason);
    }
    const extra:string[]=[];
    const ranges=new Map<string,NonNullable<ReturnType<typeof readRange>>[]>();
    for(const n of items){
      const ref=readRange(n.at,observed);
      if(!ref)return invalid("Диапазон at не подтверждён прочитанным текстом этой версии.");
      const previous=ranges.get(ref.id)??[];
      if(previous.some(r=>r.startChar<ref.endChar && ref.startChar<r.endChar))
        return invalid("Диапазоны at пересекаются. Используй непересекающиеся фрагменты.");
      previous.push(ref);
      ranges.set(ref.id,previous);
      if(n.role!=="unmeasured")continue;
      const length=ref.endChar-ref.startChar;
      if(n.target!==null || Object.keys(n).length!==3 || length>160)
        return invalid("Для unmeasured нужны target=null и фрагмент до 160 знаков.");
      const excerpt=await turn.verifiedNoteRead({id:ref.id,version:ref.version},ref.startChar,length);
      if(excerpt.content.length!==length || /[\[\]\r\n]/.test(excerpt.content))
        return invalid("Для unmeasured укажи точный фрагмент одной строки без квадратных скобок.");
      extra.push("Без измерения — «"+excerpt.content+"» [["+n.at+"]]");
    }
    await options.verifyNotes!(options.noteSources!);
    if(options.signal?.aborted)throw new Error("aborted");
    shownReply=[answer,...extra,...limitedFiles([...ranges.values()].map(group=>group[0]))].join("\n");
    return {scope:"checked_note_quantities",contentIncluded:false};
  }
  async function shown(args:Record<string,unknown>){
    const fail={error:"ambiguous_or_invalid_selection"};
    shownReply="Уточните, какой список и какие строки использовать.";
    const choice=args.shown as {exclude?:unknown;format?:unknown};
    if(!report || !last || Object.keys(args).some(k=>
        !["totals","shown","id","version","offset","budget","periodFrom","periodBefore","additional"].includes(k)) ||
        Object.keys(args).some(k=>k!=="shown" && args[k]!=null) ||
        !choice || Object.keys(choice).length!==2 ||
        !Array.isArray(choice.exclude) ||
        choice.format!=="numbered" && choice.format!=="table" && choice.format!=="bullet")return fail;
    const shown=shownNoteItems(last.content,report);
    const omit=new Set(choice.exclude);
    if(!shown || omit.size!==choice.exclude.length ||
        choice.exclude.some(n=>!Number.isSafeInteger(n)||n<1||n>shown.items.length))return fail;
    const {items,before,after}=shown;
    const keep=items.filter((_,i)=>!omit.has(i+1));
    if(!keep.length)return fail;
    const calculation=before[0]?.label.startsWith(subtotalPrefix);
    if(calculation && (before.length!==1 || before[0].refs.length))return fail;
    // Do not carry a stale count or a free-form total into a smaller selection.
    if(omit.size && !calculation && (before.length || after.length)){
      shownReply="Уточните, как пересчитать сводку при исключении строк.";
      return fail;
    }
    const selected=[...before,...keep,...after];
    const refs=selected.flatMap(i=>i.refs);
    if(refs.some(ref=>!last.noteSources?.some(n=>n.id===ref.id && n.version===ref.version && !n.event && !n.segment)))return fail;
    // Bound the complete operation before its first read, even for many short rows.
    if(refs.reduce((sum,r)=>sum+r.endChar-r.startChar,0)>6000){
      shownReply="Список слишком велик для одной проверки. Уточните, какие строки оставить.";
      return fail;
    }
    shownReply="Не удалось проверить исходные записи. Список не изменён.";
    const lines:string[]=[];
    const included:Quantity[]=[];
    for(const item of selected){
      const links:string[]=[],passages:string[]=[];
      for(const ref of item.refs){
        const {id,version,startChar,endChar}=ref;
        const read=await turn.verifiedNoteRead({id,version},startChar,endChar-startChar);
        const label=cite(id,version).citeAs;
        if(!label || read.content.length!==endChar-startChar ||
           read.origin?.textRanges && !read.origin.textRanges.some(r=>r.startChar<=startChar && r.endChar>=endChar))
          return fail;
        links.push("[["+label+":"+startChar+"-"+endChar+"]]");
        passages.push(read.content);
      }
      let index=0;
      const line=item.label.replace(ARTICLE_CITATION_RE,()=>links[index++]);
      if(index!==links.length)return fail;
      const position=keep.indexOf(item);
      if(position===-1){
        lines.push(line);
        continue;
      }
      if(calculation){
        // Recreate each addend from the first re-authorized range, never from
        // a rendered total. Remaining references are copies or earlier values.
        const first=passages[0];
        const quantity=quantityEvidence({content:first,offset:0,hasMore:false})[0];
        if(!quantity || quantity.literal!==first || !line.startsWith(first+" "+links[0]))return fail;
        included.push(quantity);
      }
      if(choice.format==="table" && !position)lines.push("| № | Позиция |","| --- | --- |");
      lines.push(choice.format==="table"?"| "+(position+1)+" | "+line+" |":
        choice.format==="bullet"?"- "+line:(position+1)+". "+line);
    }
    if(calculation){
      const result=subtotal(included);
      if(!result || !omit.size && result!==before[0].label)return fail;
      lines[0]=result;
    }
    for(const gap of limitedFiles(refs))if(!lines.join("\n").includes(gap))lines.push(gap);
    if(options.signal?.aborted)throw new Error("aborted");
    await options.verifyNotes!(last.noteSources!);
    if(options.signal?.aborted)throw new Error("aborted");
    shownReply=lines.join("\n");
    return {scope:"shown_note_items",selectedCount:keep.length,contentIncluded:false};
  }
  const searchSpecs:ToolSpec[] = [
    { definition: { name: "search_local_notes", description: `Быстрый поиск по 1–3 словам, до ${SEARCH_PAGE_SIZE} совпадений. Для полного списка используй list_local_notes. Найденный фрагмент не является полным чтением записи.`, parameters: queryParameters }, effect: "read",
      execute: async args => {
        const query = text(args.query, 120).trim();
        if (query.length < 2) return { error: "invalid_search_query" };
        const key=query.toLowerCase().replace(/\s+/g," ");
        if (searched.has(key)) return {error:"search_already_checked",hint:"Новых сведений нет. Заверши поиск и укажи его границы."};
        options.status?.("Поиск в памяти телефона");
        const matches = await options.lookup(query);
        if (!Array.isArray(matches) || matches.some(n => !n || typeof n.id !== "string" || typeof n.body !== "string")) return { error: "invalid_memory_result" };
        const found=matchingSnippets(options.prompt,matches,query);
        found.forEach(turn.trackNote);
        const labels=usedNotes(found,"assistant").map(rememberSource);
        found.forEach(admitNoteHandle);
        found.forEach(n=>{ if (n.photos) turn.photoNotes.add(n.id); });
        found.forEach(edits.searched);
        web.addNotes(found);
        searched.add(key); // Only a completed lookup, including an empty one, exhausts a query.
        options.diagnostic?.("memory.tool_search", { queryChars: query.length, found: found.length, noteIds: found.map(n => n.id), excerptCount: found.filter(n => n.excerptOnly).length }, { query });
        // Include a ready single-read call only for an unambiguous result.
        // This is a hint, never a capability. verifiedNoteRead still checks the source.
        const one=found.length===1 && options.read ? found[0] : undefined;
        const limited=matches.length>=SEARCH_PAGE_SIZE && !!options.list;
        const hints=[...(limited ? [SEARCH_LIMIT_HINT] : []),
          ...(options.readObservations && found.some(n=>n.event) ? ["eventText показывает одно совпадение. "+OBSERVATION_READ_HINT] : [])];
        return { notes: inEventOrder(found.map((n,i)=>({...n,linkAs:labels[i]}))),
          ...(limited?{limitReached:true}:{}), ...(hints.length?{hint:hints.join(" ")}:{}), ...(one && one.version && turn.noteHandles.get(one.id)===one.version
          ? {read_local_note:{id:one.id,version:one.version,offset:0,budget:null,additional:null,periodFrom:null,periodBefore:null,
              ...(readEvents?{observations:one.event?true:null}:{}),...(readVersions?{versions:null}:{}),
              ...(report?{shown:null}:{}),...(canTotal()?{totals:null}:{})}}
          : {}) };
      }, verify: r => Array.isArray(r.notes) ? r.notes.length ? "found" : "empty" : "failed" },
  ];
  const readSpecs:ToolSpec[] = [
    ...(options.read ? [{
      get definition(){
        const offerTotal=canTotal();
        return { name: "read_local_note", description: "Дочитать разрешённую заметку по id/version из поиска или каталога. Полный текст НЕ ограничен начальным контекстом 24 000 символов. readCoverage относится к заметке. noteCreatedAt — сохранение, versionRecordedAt — запись текущей версии. Для событий проверяй сами утверждения, учитывай и более поздние поправки. Для вопроса об известном тогда используй knownBefore в списке. Учитывай пропуски origin.original и origin.source_pdf_coverage, origin.source_unread_files. comment — слова в заметке, не текст сайта. Читай до hasMore=false с offset=nextOffset; если бюджет вызовов кончился, явно говори о частичном охвате. Каждый вызов максимум 6000 символов; версия/ACL проверяются заново. Для списка укажи в каждой строке проверенные места из этого хода по citeAs, например [[N1:0-20]].", parameters: {
        type: "object", properties: {
          id: { type: options.verifyNotes?["string","null"]:"string" }, version: { type: options.verifyNotes?["integer","null"]:"integer" },
          ...(offerTotal?{totals:totalsField}:{}),
          ...(report?{shown:{type:["object","null"],
            description:"Для смены формы или исключения строк одного последнего показанного списка или расчёта. Сохраняет оговорки, пересчитывает подытог. exclude — номера с 1, [] сохраняет состав. Остальные поля null. Уточни при неоднозначности. Приложение само покажет проверенный список без записи. Для обычного чтения shown=null.",
            properties:{exclude:{type:"array",items:{type:"integer"}},format:{type:"string",enum:["numbered","table","bullet"]}},
            required:["exclude","format"],additionalProperties:false}}:{}),
          ...(readEvents?{observations:{type:["boolean","null"],description:
            "true — текстовые наблюдения одной записи. Один id/version, без периода, offset=0, далее nextOffset. Одинаковый observation объединяет фрагменты события. При partial=true укажи пропуски. Цитируй linkAs. Для чтения самой заметки null."}}:{}),
          ...(readVersions?{versions:{type:["boolean","null"],description:
            "true — прежние тексты одной записи с version больше 1, от новых к старым. Один id/version, остальные поля null. recordedAt и replacedAt — время записи и замены текста, не дата события. Замена не говорит, была ли это поправка или смена состояния. При partial=true укажи пропуски. Для чтения самой записи null."}}:{}),
          additional:{type:["array","null"],maxItems:5,description:"До 5 других записей из текущего поиска или списка. Только с offset=0, budget 100–2200 на запись и до 6000 суммарно. Для одиночного чтения null.",
            items:{type:"object",properties:{id:{type:"string"},version:{type:"integer"}},required:["id","version"],additionalProperties:false}},
          periodFrom:{...optionalText,description:"Начало периода событий YYYY-MM-DD. Даты в тексте — подсказки, проверь их смысл, план, отрицание, пересечение и поправки."},
          periodBefore:{...optionalText,description:"День после конца периода YYYY-MM-DD. Для чтения без периода оба поля null."},
          offset: { type: ["integer", "null"] }, budget: { type: ["integer", "null"], maximum: 6000 } },
        required: ["id", "version", "additional", "periodFrom", "periodBefore", "offset", "budget",...(readEvents?["observations"]:[]),...(readVersions?["versions"]:[]),...(report?["shown"]:[]),...(offerTotal?["totals"]:[])], additionalProperties: false,
        } };
      },
      effect: "read" as const,
      execute: async (args: Record<string, unknown>) => {
        if(args.observations!=null && (typeof args.observations!=="boolean" ||
          (args.observations && (args.totals!=null || args.shown!=null))))return {error:"invalid_memory_read_request"};
        if(args.versions!=null && (typeof args.versions!=="boolean" ||
          (args.versions && (args.totals!=null || args.shown!=null || args.observations===true))))return {error:"invalid_memory_read_request"};
        if(args.correction!=null)return {error:"invalid_memory_read_request"};
        if(args.totals!=null)return options.verifyNotes ? totals(args) : {error:"missing_quantities"};
        if(args.shown!=null)return report ? shown(args) : {error:"missing_shown_list"};
        const id = text(args.id, 128);
        const version = args.version;
        const offset = args.offset ?? 0;
        const budget = args.budget ?? 4000;
        if (!id || !Number.isSafeInteger(version) || Number(version) < 1 ||
            !Number.isSafeInteger(offset) || Number(offset) < 0 ||
            !Number.isSafeInteger(budget) || Number(budget) < 1 || Number(budget) > 6000)
          return { error: "invalid_memory_read_request" };
        const {periodFrom,periodBefore}=args;
        if(args.versions===true){
          if(!readVersions || args.id!==id || turn.noteHandles.get(id)!==version || offset!==0 ||
             args.additional!=null || periodFrom!=null || periodBefore!=null)
            return {error:"invalid_memory_read_request"};
          const ref={id,version:Number(version)};
          const page=await readVersions(id,ref.version,Number(args.budget??6000));
          turn.trackNote(ref);
          // The source opens the current note, where the owner sees the same journal.
          return {scope:"note_versions",...ref,...page,
            ...(page.entries.length?{linkAs:rememberSource({...ref,title:"История записи",via:"assistant"})}:{})};
        }
        if(args.observations===true){
          const prior=eventPages.get(id);
          if(!readEvents || args.id!==id || turn.noteHandles.get(id)!==version ||
             args.additional!=null || periodFrom!=null || periodBefore!=null || Number(budget)<EXCERPT_CHARS ||
             (offset!==0 && (!prior || prior.version!==version || prior.nextOffset!==offset)))
            return {error:"invalid_memory_read_request"};
          const page=await readEvents(id,Number(version),Number(offset),Number(budget));
          const parent={id,version:Number(version)};
          turn.trackNote(parent);
          const entries=page.entries.map(({event,...row})=>{
            const ref={...parent,event};
            turn.trackNote(ref);
            const linkAs=rememberSource({...ref,title:"Наблюдение "+row.observation,via:"assistant"});
            return {...row,field:event.field,startChar:event.startChar,linkAs};
          });
          eventPages.set(id,{version:parent.version,nextOffset:page.nextOffset,partial:page.partial});
          return {scope:"note_observations",...parent,...page,entries};
        }
        const period=periodFrom!=null || periodBefore!=null;
        if(period && (typeof periodFrom!=="string" || typeof periodBefore!=="string" ||
          !isCalendarDate(periodFrom) || !isCalendarDate(periodBefore) || periodFrom>=periodBefore))
          return {error:"invalid_memory_read_request"};
        if(args.additional!=null){
          const extra=args.additional;
          if(!Array.isArray(extra)||!extra.length||extra.length>5||offset!==0||args.id!==id)
            return {error:"invalid_memory_read_request"};
          const perNote=Number(args.budget??Math.min(1800,Math.floor(6000/(1+extra.length))));
          if(perNote<100||perNote>2200||perNote*(1+extra.length)>6000)
            return {error:"invalid_memory_read_request"};
          const chosen=[{id,version},...extra];
          if(chosen.some(n=>!n || typeof n.id!=="string" || !Number.isSafeInteger(n.version) ||
             Object.keys(n).length!==2 || turn.noteHandles.get(n.id)!==n.version) ||
             new Set(chosen.map(n=>n.id)).size!==chosen.length)return {error:"invalid_memory_read_request"};
          const batch=await turn.verifiedBatch(chosen,0,perNote,{includeNoteTimes:true,
            window:period?{from:String(periodFrom),before:String(periodBefore)}:undefined});
          batch.entries.forEach((row,i)=>Object.assign(row,cite(chosen[i].id,chosen[i].version,row)));
          return {scope:"current_note_handles",checked:chosen.length,...batch};
        }
        const result=await turn.verifiedNoteRead({id,version:Number(version)},Number(offset),Number(budget));
        return {...result,...cite(id,Number(version),result),
          ...(period?{calendar:calendarMentions(result,String(periodFrom),String(periodBefore))}:{})};
      },
      verify: (r: Record<string, unknown>) => (r.scope==="note_observations" || r.scope==="note_versions") && Array.isArray(r.entries)
        ? (r.entries.length?"read" as const:"empty" as const) : (r.scope==="checked_note_quantities" || r.scope==="shown_note_items" && Number(r.selectedCount)>0)
        && r.contentIncluded===false ? "read" as const : r.scope==="current_note_handles" && Array.isArray(r.entries) &&
        r.checked===r.entries.length ? (r.readTextCount ? "read" as const : "empty" as const) :
        typeof r.content === "string" &&
        typeof r.revision === "number" && typeof r.hasMore === "boolean" ? "read" as const : "failed" as const,
    }] : []),
  ];
  const windows:SavedWindows=new Map();
  // A complete metadata page alone does not prove a complete read. Recheck
  // coverage after any additional reads, including the tail of a long note.
  const pageReviews=new Map<string,{records:CatalogHandle[];complete:boolean}>();
  function coverageWarning(){
    const warnings:string[]=[];
    if([...eventPages.values()].some(p=>p.nextOffset!=null || p.partial))
      warnings.push("Наблюдения проверены частично.");
    for(const {records,complete} of pageReviews.values())
      if(!complete)warnings.push("Обход записей не завершён. Просмотрено записей по фильтру — "+records.length+".");
    return [...new Set(warnings)].join(" ");
  }
  // Only counters, never a user-provided filter or note text, enter the instructions.
  function readCoverage(){
    const pending:string[]=[];
    let index=0;
    for(const {records} of pageReviews.values()){
      index++;
      const gaps=records.length-turn.articleCoverage.summary(records).fullyReadCount;
      if(gaps)pending.push("выборка "+index+" — "+gaps+" из "+records.length);
    }
    return pending.length ? "\nНеполное чтение записей по фильтрам list_local_notes в порядке первого запроса ("+
      pending.join(", ")+"). Оцени, влияют ли пропуски на ответ. При необходимости дочитай записи или объясни, что осталось неизвестным. Если пропуски несущественны, не упоминай их." : "";
  }
  let continuation:{filter:string;cursor:string;records:CatalogHandle[];review?:ReturnType<typeof reviewDates>}|undefined;
  let listing:ChatListing|undefined;
  const listingSpecs:ToolSpec[] = [
    ...(options.list ? [{
      definition: { name: "list_local_notes", description: "Список разрешённых заметок. limit до 50, с readPage=true до 200. Для обзора событий укажи periodFrom и periodBefore. Без периода и readPage текст не читается. query — точная фраза FTS. Для следующей страницы сохраняй фильтры и nextCursor. Только metadataCoverage=complete_for_filter подтверждает перечень по фильтру. Это не охват всей темы или содержимого.", parameters: {
        type:"object",properties:{...filterFields,...pageFields},
        required:[...Object.keys(filterFields),...Object.keys(pageFields)], additionalProperties: false,
      } }, effect: "read" as const,
      execute: async (raw: Record<string, unknown>) => {
        const args=blanksAsNull(raw);
        const scope=noteFilter(args,windows,true);
        if(typeof scope==="string")return catalogError(scope);
        const {beforeUpdatedAt,beforeCreatedAt,beforeId,limit,readPage}=args;
        if(readPage!=null && typeof readPage!=="boolean")return catalogError("flag_type");
        if(limit!=null && (typeof limit!=="number" || !Number.isSafeInteger(limit) || limit<1 || limit>PAGE_SIZE*(readPage===true ? REVIEW_PAGES:1)))
          return catalogError("limit_range");
        const {periodFrom,periodBefore}=args;
        const review=periodFrom!=null || periodBefore!=null;
        const withText=review || readPage===true;
        if(withText && scope.knownBefore)return catalogError("text_with_known");
        if(withText && (!options.read || !options.verifyNotes ||
            !(scope.query || scope.queryTerms || (readPage===true && (review || scope.collectionId || scope.savedFrom || scope.publicationFrom)))))
          return catalogError("text_needs_filter");
        if(review && (scope.sortBySaved || scope.unknownPublicationOnly))return catalogError("review_conflict");
        if(review && (typeof periodFrom!=="string" || typeof periodBefore!=="string" ||
            !isCalendarDate(periodFrom) || !isCalendarDate(periodBefore) || periodFrom>=periodBefore))
          return catalogError("date_range");
        const filter=JSON.stringify([scope,periodFrom??null,periodBefore??null,readPage===true]);
        const cursor=(o:NotePageOptions)=>JSON.stringify([o.beforeUpdatedAt,o.beforeCreatedAt,o.beforeId]);
        const next=beforeId!=null || beforeUpdatedAt!=null || beforeCreatedAt!=null;
        const opts:NotePageOptions={...scope,...(typeof limit==="number"?{limit}:{}),
          ...(typeof beforeUpdatedAt==="string"?{beforeUpdatedAt}:{}),
          ...(typeof beforeCreatedAt==="string"?{beforeCreatedAt}:{}),
          ...(typeof beforeId==="string"?{beforeId}:{})};
        if(next && (typeof beforeId!=="string" ||
          (scope.sortBySaved ? typeof beforeCreatedAt!=="string" || beforeUpdatedAt!=null :
            typeof beforeUpdatedAt!=="string" || beforeCreatedAt!=null) ||
          continuation?.filter!==filter || continuation.cursor!==cursor(opts)))return {error:"invalid_catalog_cursor",reason:"cursor",hint:"Курсор действует только в текущем ответе и с теми же фильтрами. Передай nextCursor последней страницы без изменений или начни с первой страницы."};
        const prior=next?continuation?.records:undefined;
        const reviewed=next?continuation?.review:undefined;
        continuation=undefined;
        let page:Record<string,unknown>, c:NotePageOptions|undefined, records=prior;
        let request=opts;
        const added:CatalogHandle[]=[];
        const pages=Math.ceil((opts.limit??PAGE_SIZE)/PAGE_SIZE);
        for(let i=0;;i++){
          if(options.signal?.aborted)throw new Error("aborted");
          const remaining=(opts.limit??PAGE_SIZE)-added.length;
          if(opts.limit)request={...request,limit:Math.min(PAGE_SIZE,remaining)};
          page=await options.list!(request,records);
          c=page.nextCursor as NotePageOptions|undefined;
          const checked=page.scope==="standard_active_notes" && Array.isArray(page.records) &&
            checkedPage(records||[],page.records,page.hasMore as boolean,c?.beforeId);
          if(!checked || checked.added.length>(request.limit??PAGE_SIZE) ||
              (page.hasMore && !(scope.sortBySaved?c?.beforeCreatedAt:c?.beforeUpdatedAt)))
            return {error:"invalid_catalog_result"};
          records=checked.records;
          added.push(...checked.added);
          if(!page.hasMore || !c || i+1>=pages || added.length>=(opts.limit??PAGE_SIZE))break;
          // Carry over only the issued keyset, never filters from the response.
          request={...scope,beforeId:c.beforeId,...(scope.sortBySaved ?
            {beforeCreatedAt:c.beforeCreatedAt}:{beforeUpdatedAt:c.beforeUpdatedAt})};
        }
        added.forEach(n=>{turn.trackNote(n);admitNoteHandle(n);});
        const overview=withText ? await turn.verifiedBatch(added,0,
          Math.min(500,Math.floor(PAGE_CHARS*pages/Math.max(1,added.length))),
          {includeNoteTimes:true,window:review?{from:periodFrom as string,before:periodBefore as string}:undefined}) : undefined;
        const summary=overview && review ? reviewDates(overview.entries,reviewed):undefined;
        if(page.hasMore && c)continuation={filter,cursor:cursor(c),records,review:summary};
        // Only the owner-visible filter and counters. Ids and text stay out.
        const {beforeUpdatedAt:_u,beforeCreatedAt:_c,beforeId:_i,limit:_l,...conditions}=args;
        listing=parseListing({received:records.length,hasMore:page.hasMore,
          conditions:Object.fromEntries(Object.entries(conditions).filter(([,x])=>x!=null && x!==false))});
        if(!overview)return page;
        const {entries,...counts}=overview;
        pageReviews.set(filter,{records,complete:!page.hasMore && page.metadataCoverage==="complete_for_filter"});
        return {...page,contentIncluded:true,review:{...counts,...summary?.progress,scope:review?"date_mentions_only":"note_text",
          hint:"Счётчики дат накопительные. Пары с тем же кодом, датой и пометкой копии — подсказки, сохрани оба источника. Проверь смысл даты и дубли. Без даты или при пропуске укажи неопределённость. Перечень совпадений не доказывает охват темы."},
          records:entries.map(row=>{
            const {id,version,content,status,linkAs,calendar,origin,nextOffset,title,
              noteCreatedAt,versionRecordedAt,noteEventDate}=row;
            return {id,version,title,content,status,linkAs,calendar,origin,nextOffset,noteCreatedAt,versionRecordedAt,noteEventDate,
              ...cite(String(id),Number(version),row)};
          })};
      },
      verify: (r: Record<string, unknown>) => Array.isArray(r.records) &&
        typeof r.hasMore === "boolean" && (r.contentIncluded === false || (r.contentIncluded===true && !!r.review)) ? "read" as const : "failed" as const,
    }] : []),
    ...(options.count ? [{
      definition: { name: "count_local_notes", description: "Количество только разрешённых активных заметок. При collectionId по умолчанию считаются только непосредственные записи. Если пользователь спрашивает обо всём дереве, укажи includeDescendants=true: поиск по вложенным разделам с сохранением ACL. Не интерпретируй ноль в приватном/недоступном разделе как отсутствие записей; query — точная FTS-фраза.", parameters: {
        type:"object",properties:filterFields,
        required:Object.keys(filterFields), additionalProperties: false,
      } }, effect: "read" as const,
      execute: async (args: Record<string, unknown>) => {
        const scope=noteFilter(blanksAsNull(args),windows);
        return typeof scope==="string" ? catalogError(scope) : options.count!(scope);
      },
      verify: (r: Record<string, unknown>) => typeof r.count === "number" &&
        r.scope === "standard_active_notes" ? "read" as const : "failed" as const,
    }] : []),
  ];
  const duplicates:ToolSpec[] = options.findDuplicates && !options.skipLocalMemory ? [{
    definition:{
      name:"find_duplicate_candidates",
      description:"Найти только точные дубли активных обычных заметок на телефоне: одинаковый source_url или SHA-256 нормализованного текста. Возвращает до 10 групп (2–5 записей), версии, названия, количество вложений; без текстов и без изменения записей. incomplete/partial не являются исчерпывающим результатом. Для объединения понадобится отдельное предложение и подтверждение пользователя.",
      parameters:{type:"object",properties:{
        kind:{type:"string",enum:["same_url","same_text"],
          description:"same_url — точное совпадение адреса; same_text — совпадение текста после нормализации регистра/пробелов"},
        limit:{type:"integer",minimum:1,maximum:10},
      },required:["kind","limit"],additionalProperties:false},
    },
    effect:"read" as const,
    execute:async args=>{
      if(Object.keys(args).sort().join(",")!=="kind,limit" ||
         (args.kind!=="same_url" && args.kind!=="same_text") ||
         !Number.isSafeInteger(args.limit) || Number(args.limit)<1 || Number(args.limit)>10)
        return {error:"invalid_duplicate_candidate_arguments"};
      if(options.signal?.aborted)throw new Error("aborted");
      options.status?.("Ищу точные дубли в памяти");
      const page=await options.findDuplicates!(args.kind as "same_url"|"same_text",args.limit as number);
      if(options.signal?.aborted)throw new Error("aborted");
      if(page.scope!=="standard_active_notes" || page.kind!==args.kind ||
         !Array.isArray(page.groups) || page.groups.length>Number(args.limit) ||
         page.contentIncluded!==false || typeof page.partial!=="boolean" ||
         typeof page.hasMoreGroups!=="boolean" ||
         !Number.isSafeInteger(page.scanned) || page.scanned<0 ||
         page.groups.some(group=>!group || !Array.isArray(group.records) ||
           group.records.length<2 || group.records.length>5 ||
           !Number.isSafeInteger(group.totalCount) ||
           group.totalCount<group.records.length || typeof group.complete!=="boolean" ||
           group.complete && group.totalCount!==group.records.length))
        return {error:"invalid_duplicate_candidate_result"};
      // Only complete groups can authorize a proposal in this very turn.
      // A subsequent search invalidates old handles so the model cannot
      // mix candidate sets from different discovery calls.
      for(const group of page.groups) group.records.forEach(turn.trackNote);
      turn.duplicateGroups.splice(0,turn.duplicateGroups.length,
        ...page.groups.filter(g=>g.complete===true));
      return page;
    },
    verify:r=>Array.isArray(r.groups) && r.scope==="standard_active_notes" ?
      r.groups.length ? "found" as const : "empty" as const : "failed" as const,
  }] : [];
  return {search:searchSpecs[0],read:readSpecs,listing:listingSpecs,duplicates,citations,coverageReply,coverageWarning,readCoverage,
    get answerOverride(){return shownReply??totalsFallback;},
    get lastListing(){return listing;},
    get shownReply(){return shownReply;}};
}
