import { checkedTotals,quantityEvidence,totalsField,type Quantity } from "../verified-quantities";
import { extractionSummary, type NoteReadOrigin } from "../article-read-coverage";
import { resolveArticleCitation, shownNoteItems } from "../article-citations";
import type { DirectAgentOptions } from "../engine";
import type { CatalogHandle, NoteFilter, NotePageOptions } from "../../local-memory/agent-catalog";
import { calendarMentions, calendarBoundary, isCalendarDate, isRecordedInstant } from "../../local-memory/temporal-claims";
import { matchingSnippets } from "../../local-memory/query";
import { usedNotes } from "../context";
import type { ToolSpec, TurnState } from "./types";
import { checkedPage, queryParameters, text } from "./helpers";

const optionalText={type:["string","null"]};
const filterFields={
  query:optionalText,collectionId:optionalText,
  includeDescendants:{type:"boolean",description:"Включить вложенные разделы только с collectionId"},
  knownBefore:{...optionalText,description:"Что было известно до местного дня YYYY-MM-DD исключительно. Без других дат. Только доступные сейчас версии записей. historicalGaps=true означает неполную историю. Фраза ищется в текущем индексе, для всех записей укажи query=null. Не доказывает отсутствие событий."},
  savedFrom:{...optionalText,description:"Дата сохранения с местного дня YYYY-MM-DD включительно. Не дата события."},
  savedBefore:{...optionalText,description:"До местного дня YYYY-MM-DD исключительно. Укажи обе границы."},
  publicationFrom:{...optionalText,description:"Для ссылок с заявленной датой публикации. День YYYY-MM-DD включительно, отдельно от сохранения."},
  publicationBefore:{...optionalText,description:"Конечный день публикации YYYY-MM-DD исключительно."},
  unknownPublicationOnly:{type:"boolean",description:"Только ссылки без надёжной даты публикации, без других дат."},
};
const pageFields={limit:{type:["integer","null"]},beforeUpdatedAt:optionalText,beforeCreatedAt:optionalText,beforeId:optionalText};

type SavedWindows=Map<string,Pick<NoteFilter,"savedFrom"|"savedBefore"|"knownBefore">>;
function noteFilter(args:Record<string,unknown>,windows:SavedWindows,paged=false):NoteFilter|undefined {
  if(Object.keys(args).some(k=>!Object.hasOwn(filterFields,k) && !(paged && Object.hasOwn(pageFields,k))))return;
  const {query,collectionId,includeDescendants,knownBefore,savedFrom,savedBefore,publicationFrom,publicationBefore,unknownPublicationOnly}=args;
  if((query!=null && (typeof query!=="string" || !query.trim() || query.length>200)) ||
    (collectionId!=null && (typeof collectionId!=="string" || !collectionId)) ||
    (includeDescendants!==undefined && typeof includeDescendants!=="boolean") ||
    (includeDescendants && !collectionId) ||
    (unknownPublicationOnly!==undefined && typeof unknownPublicationOnly!=="boolean"))return;
  const base:NoteFilter={...(typeof query==="string"?{query:query.trim()}:{}),
    ...(typeof collectionId==="string"?{collectionId}:{}),...(includeDescendants?{includeDescendants:true}:{})};
  const saved=savedFrom!=null || savedBefore!=null,published=publicationFrom!=null || publicationBefore!=null;
  if(Number(saved)+Number(published)+Number(!!unknownPublicationOnly)+Number(knownBefore!=null)>1)return;
  if(knownBefore!=null){
    if(typeof knownBefore!=="string" || !isCalendarDate(knownBefore))return;
    const key="known/"+knownBefore;
    if(!windows.has(key)){
      try { windows.set(key,{knownBefore:calendarBoundary(knownBefore).toISOString()}); }
      catch { return; }
    }
    return {...base,sortBySaved:true,...windows.get(key)};
  }
  if(saved){
    if(typeof savedFrom!=="string" || typeof savedBefore!=="string" || savedFrom>=savedBefore)return;
    if(isCalendarDate(savedFrom) && isCalendarDate(savedBefore)) {
      // Keep the original absolute interval for count and all pages of this turn.
      const key=savedFrom+"/"+savedBefore;
      let interval=windows.get(key);
      if(!interval){
        try {
          const from=calendarBoundary(savedFrom).toISOString(),before=calendarBoundary(savedBefore).toISOString();
          if(from>=before)return;
          interval={savedFrom:from,savedBefore:before};
          windows.set(key,interval);
        } catch { return; }
      }
      return {...base,sortBySaved:true,...interval};
    }
    if(isRecordedInstant(savedFrom) && isRecordedInstant(savedBefore))
      return {...base,sortBySaved:true,savedFrom,savedBefore};
    return;
  }
  if(published) {
    if(typeof publicationFrom!=="string" || typeof publicationBefore!=="string" ||
      !isCalendarDate(publicationFrom) || !isCalendarDate(publicationBefore) || publicationFrom>=publicationBefore)return;
    return {...base,linkedOnly:true,sortBySaved:true,publicationFrom,publicationBefore};
  }
  return unknownPublicationOnly ? {...base,linkedOnly:true,sortBySaved:true,unknownPublicationOnly:true} : base;
}

/** ARCH-2: note search/read/list/count still use the same host ACL readers. */
export function memoryTools(
  options: DirectAgentOptions, turn: TurnState, correctionSlots=()=>0,
): {search:ToolSpec;read:ToolSpec[];listing:ToolSpec[];duplicates:ToolSpec[];citations:CatalogHandle[];readonly shownReply?:string;readonly correction?:import("../note-correction").CorrectionProposal;coverageReply:(raw:string)=>string} {
  const {web, rememberSource, admitNoteHandle} = turn;
  const searched=new Set<string>();
  const citations:CatalogHandle[]=[];
  const values=new Map<string,Quantity>();
  let incompleteValues=false;
  function cite(id:string,version:number,passage?:Record<string,unknown>):Record<string,unknown>&{citeAs?:string}{
    if(!options.verifyNotes || !turn.readNotes.has(id))return {};
    let slot=citations.findIndex(n=>n.id===id);
    if(slot<0 && citations.length<24)slot=citations.push({id,version})-1;
    if(citations[slot]?.version!==version)return {};
    const citeAs="N"+(slot+1);
    if(!passage || typeof passage.content!=="string")return {citeAs};
    const matches=quantityEvidence({content:passage.content,offset:Number(passage.offset??0),
      hasMore:passage.hasMore===true,origin:passage.origin as NoteReadOrigin|undefined});
    const quantities=matches.map(q=>{
      const at=citeAs+":"+q.startChar+"-"+q.endChar;
      if(values.has(at) && values.get(at)!.literal!==q.literal || !values.has(at) && values.size>=24)
        incompleteValues=true;
      else values.set(at,q);
      return {at,literal:q.literal};
    });
    if(matches.length>=12)incompleteValues=true;
    const origin=passage.origin as NoteReadOrigin|undefined;
    return {citeAs,...(quantities.length?{quantities,limited:incompleteValues}:{}),
      ...(origin?.source_pdf_coverage || origin?.source_unread_files ?
        {coverageReply:"Для ответа об охвате оригинала верни только [[coverage:"+citeAs+"]]. Приложение покажет подтверждённые границы."}:{})};
  }
  function coverageReply(raw:string){
    const fail="Не удалось проверить охват исходного материала.";
    const markers=[...raw.matchAll(/\[\[coverage:N([1-9]\d?)\]\]/g)];
    if(markers.length!==1 || turn.usedSelectedArticleTool || turn.mixedArticleFilters)return fail;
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
  const last=options.history.at(-1);
  const report=options.verifyNotes && last?.role==="assistant" &&
    last.noteSources?.length ? last.articleReadReport:undefined;
  let correction:import("../note-correction").CorrectionProposal|undefined;
  const canCite=()=>citations.length>0 && !turn.usedSelectedArticleTool && !turn.mixedArticleFilters;
  const canCorrect=()=>Boolean(canCite() && correctionSlots() && options.verifyNotes && options.previewCorrection);
  function readRange(at:unknown,observed:Parameters<typeof resolveArticleCitation>[0]){
    const m=typeof at==="string" && /^N([1-9]\d?):(0|[1-9]\d{0,6})-([1-9]\d{0,6})$/.exec(at);
    if(!m)return;
    const ref=resolveArticleCitation(observed,{index:Number(m[1]),startChar:Number(m[2]),endChar:Number(m[3])});
    return ref && turn.readNotes.has(ref.id) ? ref : undefined;
  }
  async function review(args:Record<string,unknown>){
    const fail={error:"unverified_correction"};
    shownReply="Не удалось проверить место правки. Откройте запись и проверьте текст. Ничего не изменено.";
    if(!canCorrect() || !options.noteSources?.length ||
       Object.keys(args).some(k=>k!=="correction" && args[k]!=null))return fail;
    const value=args.correction as Record<string,unknown>;
    if(!value || typeof value!=="object" || Object.keys(value).length!==4)return fail;
    const {at,original,kind,replacement:proposed}=value;
    if(typeof original!=="string" || typeof proposed!=="string" || !proposed.trim() ||
       (kind!=="error" && kind!=="transition"))return fail;
    const ref=readRange(at,turn.articleCoverage.report(citations,"cited_note_reads"));
    if(!ref || ref.index>correctionSlots())return fail;
    let replacement=proposed;
    if(kind==="transition"){
      // The model selects one intact statement. Neither invent a day nor
      // copy unrelated requests from the rest of the message into the note.
      const statements=options.prompt.trim().split(/(?<=[.!?…])\s+/u);
      if(options.attachments?.length || statements.filter(s=>s===proposed).length!==1)return fail;
      replacement=original+" (прежнее значение, изменение — «"+proposed+"»)";
    }
    const {id,version,startChar,endChar}=ref;
    const preview=await options.previewCorrection!({id,version,startChar,endChar,original,replacement},options.noteSources);
    if(!preview || preview.change.id!==id || preview.change.version!==version ||
       preview.change.startChar!==startChar || preview.change.endChar!==endChar ||
       preview.change.original!==original || preview.change.replacement!==replacement)return fail;
    correction=kind==="transition"?Object.freeze({...preview,transition:true}):preview;
    shownReply="Проверьте фрагмент перед исправлением.";
    return {scope:"correction_preview",saved:false,requiresUserTap:true};
  }
  function canTotal(){
    return canCite() && !incompleteValues;
  }
  async function totals(args:Record<string,unknown>){
    shownReply="Не удалось проверить все величины и их единицы. Подытог не рассчитан.";
    if(!options.verifyNotes || !canTotal() ||
       Object.keys(args).some(k=>k!=="totals" && args[k]!=null))return {error:"invalid_quantity_selection"};
    const invalid={error:"invalid_quantity_selection"};
    const items=args.totals;
    if(!Array.isArray(items) || items.length>24 || items.some(n=>!n || typeof n!=="object"))return invalid;
    const unmeasured=items.filter(n=>n.role==="unmeasured");
    if(unmeasured.length>6)return invalid;
    const observed=turn.articleCoverage.report(citations,"cited_note_reads");
    const numeric=items.filter(n=>n.role!=="unmeasured");
    const answer=unmeasured.length && !numeric.length && !values.size ?
      "Нет подтверждённых величин для расчёта." : checkedTotals(numeric,values);
    if(!answer)return invalid;
    const extra:string[]=[];
    const ranges:NonNullable<ReturnType<typeof readRange>>[]=[];
    for(const n of items){
      const ref=readRange(n.at,observed);
      if(!ref || ranges.some(r=>r.id===ref.id && r.startChar<ref.endChar && ref.startChar<r.endChar))return invalid;
      ranges.push(ref);
      if(n.role!=="unmeasured")continue;
      const length=ref.endChar-ref.startChar;
      if(n.target!==null || Object.keys(n).length!==3 || length>160)return invalid;
      const excerpt=await turn.verifiedNoteRead({id:ref.id,version:ref.version},ref.startChar,length);
      if(excerpt.content.length!==length || /[\[\]\r\n]/.test(excerpt.content))return invalid;
      extra.push("Без измерения — «"+excerpt.content+"» [["+n.at+"]]");
    }
    await options.verifyNotes!(options.noteSources!);
    shownReply=[answer,...extra].join("\n");
    return {scope:"checked_note_quantities",contentIncluded:false};
  }
  async function shown(args:Record<string,unknown>){
    const fail={error:"ambiguous_or_invalid_selection"};
    shownReply="Уточните, какой список и какие строки использовать.";
    const choice=args.shown as {exclude?:unknown;format?:unknown};
    if(!report || !last || turn.usedSelectedArticleTool || turn.persistedArticle || Object.keys(args).some(k=>
        !["totals","correction","shown","id","version","offset","budget","periodFrom","periodBefore","additional"].includes(k)) ||
        Object.keys(args).some(k=>k!=="shown" && args[k]!=null) ||
        !choice || Object.keys(choice).length!==2 ||
        !Array.isArray(choice.exclude) || choice.exclude.length>24 ||
        choice.format!=="numbered" && choice.format!=="table")return fail;
    const items=shownNoteItems(last.content,report);
    const omit=new Set(choice.exclude);
    if(!items || omit.size!==choice.exclude.length ||
        choice.exclude.some(n=>!Number.isSafeInteger(n)||n<1||n>items.length))return fail;
    const keep=items.filter((_,i)=>!omit.has(i+1));
    if(!keep.length)return fail;
    const refs=keep.flatMap(i=>i.refs);
    if(refs.some(ref=>!last.noteSources?.some(n=>n.id===ref.id && n.version===ref.version && !n.event && !n.segment)))return fail;
    // Bound the complete operation before its first read, even for many short rows.
    if(refs.length>24 || refs.reduce((sum,r)=>sum+r.endChar-r.startChar,0)>6000){
      shownReply="Список слишком велик для одной проверки. Уточните, какие строки оставить.";
      return fail;
    }
    shownReply="Не удалось проверить исходные записи. Список не изменён.";
    const lines:string[]=[];
    for(const item of keep){
      const links:string[]=[];
      for(const ref of item.refs){
        const {id,version,startChar,endChar}=ref;
        const read=await turn.verifiedNoteRead({id,version},startChar,endChar-startChar);
        const label=cite(id,version).citeAs;
        if(!label || read.content.length!==endChar-startChar ||
           read.origin?.textRanges && !read.origin.textRanges.some(r=>r.startChar<=startChar && r.endChar>=endChar))
          return fail;
        links.push("[["+label+":"+startChar+"-"+endChar+"]]");
      }
      const line=item.label+" "+links.join(" ");
      lines.push(choice.format==="table"?"| "+(lines.length+1)+" | "+line+" |":(lines.length+1)+". "+line);
    }
    if(options.signal?.aborted)throw new Error("aborted");
    await options.verifyNotes!(last.noteSources!);
    shownReply=(choice.format==="table"?"| № | Позиция |\n| --- | --- |\n":"")+lines.join("\n");
    return {scope:"shown_note_items",selectedCount:lines.length,contentIncluded:false};
  }
  const searchSpecs:ToolSpec[] = [
    { definition: { name: "search_local_notes", description: "Найти заметки на телефоне по 1–3 ключевым словам. Найденный фрагмент не является полным чтением записи.", parameters: queryParameters }, effect: "read",
      execute: async args => {
        const query = text(args.query, 120).trim();
        if (query.length < 2) return { error: "invalid_search_query" };
        const key=query.toLowerCase().replace(/\s+/g," ");
        if (searched.has(key)) return {error:"search_already_checked",hint:"Новых сведений нет. Заверши поиск и укажи его границы."};
        searched.add(key);
        options.status?.("Поиск в памяти телефона");
        const matches = await options.lookup(query);
        if (!Array.isArray(matches) || matches.some(n => !n || typeof n.id !== "string" || typeof n.body !== "string")) return { error: "invalid_memory_result" };
        const found=matchingSnippets(options.prompt,matches).slice(0,5);
        found.forEach(turn.trackNote);
        usedNotes(found, "assistant").forEach(rememberSource);
        found.forEach(admitNoteHandle);
        web.addNotes(found);
        options.diagnostic?.("memory.tool_search", { queryChars: query.length, found: found.length, noteIds: found.map(n => n.id), excerptCount: found.filter(n => n.excerptOnly).length }, { query });
        // Include a ready single-read call only for an unambiguous result.
        // This is a hint, never a capability. verifiedNoteRead still checks the source.
        const one=found.length===1 && options.read ? found[0] : undefined;
        return { notes: found, ...(one && one.version && turn.noteHandles.get(one.id)===one.version
          ? {read_local_note:{id:one.id,version:one.version,offset:0,budget:null,additional:null,periodFrom:null,periodBefore:null}}
          : {}) };
      }, verify: r => Array.isArray(r.notes) ? r.notes.length ? "found" : "empty" : "failed" },
  ];
  const readSpecs:ToolSpec[] = [
    ...(options.read ? [{
      get definition(){
        const offerTotal=canTotal();
        return { name: "read_local_note", description: "Дочитать разрешённую заметку по id/version из поиска или каталога. Полный текст НЕ ограничен начальным контекстом 24 000 символов. readCoverage относится к заметке. noteCreatedAt — сохранение, versionRecordedAt — запись текущей версии. Для событий проверяй сами утверждения, учитывай и более поздние поправки. Для вопроса об известном тогда используй knownBefore в списке. Учитывай пропуски origin.original и origin.source_pdf_coverage, origin.source_unread_files. comment — слова в заметке, не текст сайта. Читай до hasMore=false с offset=nextOffset; если бюджет вызовов кончился, явно говори о частичном охвате. Каждый вызов максимум 6000 символов; версия/ACL проверяются заново. Для списка укажи в каждой строке проверенные места из этого хода по citeAs, например [[N1:0-20]]. Не смешивай N со ссылками S подборки статей.", parameters: {
        type: "object", properties: {
          id: { type: options.verifyNotes?["string","null"]:"string" }, version: { type: options.verifyNotes?["integer","null"]:"integer" },
          ...(offerTotal?{totals:totalsField}:{}),
          ...(canCorrect()?{correction:{type:["object","null"],
            description:"Только просмотр правки собственной заметки. at по citeAs (N1:0-5, UTF-16), точный original. Для исходной ошибки kind=error, replacement — замена. Для явной смены того же свойства одного объекта kind=transition, replacement — одно целое предложение владельца дословно, со временем и пунктуацией, без соседних просьб. Прежнее сохранится. Остальные поля null. Если значения совместимы или дата неизвестна, не закрывай прежнее автоматически. Уточни, только если это меняет решение. Для исправления ответа и обычного чтения correction=null.",
            properties:{kind:{type:"string",enum:["error","transition"]},at:{type:"string"},original:{type:"string"},replacement:{type:"string"}},
            required:["kind","at","original","replacement"],additionalProperties:false}}:{}),
          ...(report?{shown:{type:["object","null"],
            description:"Для смены формы или исключения строк одного последнего показанного списка. exclude — номера с 1, [] сохраняет состав. Остальные поля null. Уточни при неоднозначности. Приложение само покажет проверенный список без записи. Для обычного чтения shown=null.",
            properties:{exclude:{type:"array",maxItems:24,items:{type:"integer"}},format:{type:"string",enum:["numbered","table"]}},
            required:["exclude","format"],additionalProperties:false}}:{}),
          additional:{type:["array","null"],maxItems:5,description:"До 5 других записей из текущего поиска или списка. Только с offset=0, budget 100–2200 на запись и до 6000 суммарно. Для одиночного чтения null.",
            items:{type:"object",properties:{id:{type:"string"},version:{type:"integer"}},required:["id","version"],additionalProperties:false}},
          periodFrom:{...optionalText,description:"Начало периода событий YYYY-MM-DD. Даты в тексте — подсказки, проверь их смысл, план, отрицание, пересечение и поправки."},
          periodBefore:{...optionalText,description:"День после конца периода YYYY-MM-DD. Для чтения без периода оба поля null."},
          offset: { type: ["integer", "null"] }, budget: { type: ["integer", "null"], maximum: 6000 } },
        required: ["id", "version", "additional", "periodFrom", "periodBefore", "offset", "budget",...(report?["shown"]:[]),...(offerTotal?["totals"]:[]),...(canCorrect()?["correction"]:[])], additionalProperties: false,
        } };
      },
      effect: "read" as const,
      execute: async (args: Record<string, unknown>) => {
        if(args.correction!=null)return review(args);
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
          const batch=await turn.verifiedBatch(chosen,0,perNote,
            period?{from:String(periodFrom),before:String(periodBefore)}:undefined);
          batch.entries.forEach((row,i)=>Object.assign(row,cite(chosen[i].id,chosen[i].version,row)));
          return {scope:"current_note_handles",checked:chosen.length,...batch};
        }
        const result=await turn.verifiedNoteRead({id,version:Number(version)},Number(offset),Number(budget));
        return {...result,...cite(id,Number(version),result),
          ...(period?{calendar:calendarMentions(result,String(periodFrom),String(periodBefore))}:{})};
      },
      verify: (r: Record<string, unknown>) => r.scope==="correction_preview" && r.saved===false && r.requiresUserTap===true ?
        "pending_confirmation" as const : (r.scope==="checked_note_quantities" || r.scope==="shown_note_items" && Number(r.selectedCount)>0)
        && r.contentIncluded===false ? "read" as const : r.scope==="current_note_handles" && Array.isArray(r.entries) &&
        r.checked===r.entries.length ? (r.readTextCount ? "read" as const : "empty" as const) :
        typeof r.content === "string" &&
        typeof r.revision === "number" && typeof r.hasMore === "boolean" ? "read" as const : "failed" as const,
    }] : []),
  ];
  const windows:SavedWindows=new Map();
  let continuation:{filter:string;cursor:string;records:CatalogHandle[]}|undefined;
  const listingSpecs:ToolSpec[] = [
    ...(options.list ? [{
      definition: { name: "list_local_notes", description: "Постраничный список метаданных только разрешённых активных заметок. Не является полным чтением. query — точная фраза FTS. Для следующей страницы сохраняй фильтры и nextCursor. Только metadataCoverage=complete_for_filter подтверждает перечень по фильтру. Это не охват всей темы или содержимого.", parameters: {
        type:"object",properties:{...filterFields,...pageFields},
        required:[...Object.keys(filterFields),...Object.keys(pageFields)], additionalProperties: false,
      } }, effect: "read" as const,
      execute: async (args: Record<string, unknown>) => {
        const scope=noteFilter(args,windows,true);
        const {beforeUpdatedAt,beforeCreatedAt,beforeId,limit}=args;
        if(!scope || (limit!=null && (typeof limit!=="number" || !Number.isSafeInteger(limit) || limit<1 || limit>50)))
          return {error:"invalid_catalog_arguments"};
        const filter=JSON.stringify(scope);
        const cursor=(o:NotePageOptions)=>JSON.stringify([o.beforeUpdatedAt,o.beforeCreatedAt,o.beforeId]);
        const next=beforeId!=null || beforeUpdatedAt!=null || beforeCreatedAt!=null;
        const opts:NotePageOptions={...scope,...(typeof limit==="number"?{limit}:{}),
          ...(typeof beforeUpdatedAt==="string"?{beforeUpdatedAt}:{}),
          ...(typeof beforeCreatedAt==="string"?{beforeCreatedAt}:{}),
          ...(typeof beforeId==="string"?{beforeId}:{})};
        if(next && (typeof beforeId!=="string" ||
          (scope.sortBySaved ? typeof beforeCreatedAt!=="string" || beforeUpdatedAt!=null :
            typeof beforeUpdatedAt!=="string" || beforeCreatedAt!=null) ||
          continuation?.filter!==filter || continuation.cursor!==cursor(opts)))return {error:"invalid_catalog_cursor"};
        const prior=next?continuation?.records:undefined;
        continuation=undefined;
        const page=await options.list!(opts,prior);
        const c=page.nextCursor as typeof opts|undefined;
        const checked=page.scope==="standard_active_notes" && Array.isArray(page.records) &&
          checkedPage(prior||[],page.records,page.hasMore as boolean,c?.beforeId);
        if(!checked || (page.hasMore && !(scope.sortBySaved?c?.beforeCreatedAt:c?.beforeUpdatedAt)))
          return {error:"invalid_catalog_result"};
        checked.added.forEach(n=>{turn.trackNote(n);admitNoteHandle(n);});
        if(page.hasMore && c)continuation={filter,cursor:cursor(c),records:checked.records};
        return page;
      },
      verify: (r: Record<string, unknown>) => Array.isArray(r.records) &&
        typeof r.hasMore === "boolean" && r.contentIncluded === false ? "read" as const : "failed" as const,
    }] : []),
    ...(options.count ? [{
      definition: { name: "count_local_notes", description: "Количество только разрешённых активных заметок. При collectionId по умолчанию считаются только непосредственные записи. Если пользователь спрашивает обо всём дереве, укажи includeDescendants=true: поиск по вложенным разделам с сохранением ACL. Не интерпретируй ноль в приватном/недоступном разделе как отсутствие записей; query — точная FTS-фраза.", parameters: {
        type:"object",properties:filterFields,
        required:Object.keys(filterFields), additionalProperties: false,
      } }, effect: "read" as const,
      execute: async (args: Record<string, unknown>) => {
        const scope=noteFilter(args,windows);
        return scope ? options.count!(scope) : {error:"invalid_catalog_arguments"};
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
  return {search:searchSpecs[0],read:readSpecs,listing:listingSpecs,duplicates,citations,coverageReply,get correction(){return correction;},get shownReply(){return shownReply;}};
}
