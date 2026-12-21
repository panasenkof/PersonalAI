/** Opt-in diagnostic only. See openspec/changes/verify-knowledge-selection.
 * Exercise the shipped readers, turn registry and provider adapters unchanged.
 * Report gaps, never require them to persist as regression expectations. */
import {writeFileSync} from "node:fs";
import {calendarMentions} from "../src/local-memory/temporal-claims";
import {NodeSqlite} from "./evaluate";
import {clock, corpus, expected, ids, probes, wrongReplies, year} from "./selection-fixture";
import {SCHEMA_SQL} from "../src/local-memory/storage";
import {SqliteMemoryRepository} from "../src/local-memory/repository";
import {insertEntity} from "../src/local-memory/repository/entities";
import {listAllowedNotes,countAllowedNotes,type CatalogHandle} from "../src/local-memory/agent-catalog";
import {readApprovedNote,searchApprovedNotes,verifyNoteSources} from "../src/direct-agent/memory";
import {createToolCatalog} from "../src/direct-agent/tool-catalog";
import {readApprovedHistory,HistoryAccessError} from "../src/direct-agent/history-sources";
import {runDirectAgent,type DirectAgentOptions} from "../src/direct-agent/engine";
import {defaultDirectPreferences,defaultBaseUrl} from "../src/direct-agent/settings";
import {selectSavedAiArticles,savedArticleToolIntent} from "../src/direct-agent/article-selection";
import {resolveArticleCitation} from "../src/direct-agent/article-citations";
import {assistantRowFromResult} from "../src/direct-agent/agent-result";
import {articleOrder,parseConversation} from "../src/direct-agent/conversations";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));

async function seed(db:NodeSqlite,repo:SqliteMemoryRepository) {
  const ordinary=await repo.createCollection({name:"Входящие",slug:"notes",sensitivity:"standard"});
  const hidden=await repo.createCollection({name:"Личные",slug:"private",sensitivity:"sensitive"});
  for(const n of corpus) {
    await insertEntity(db as never,{collection_id:n.id==="D06"?hidden.id:ordinary.id,domain:"notes",
      sensitivity:n.id==="G06"?"sensitive":"standard",source_kind:"user",title:n.title,
      payload:{type:"note",title:n.title,body:n.body,...n.payload}},undefined,undefined,n.id);
    if(n.id==="D05")await repo.setEntityStatus(n.id,1,"archived");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,updated_at=? WHERE id=?").run(n.created,n.created,n.id);
  }
  await repo.createObservation({entity_id:"D04",kind:"note_event",occurred_at:"2026-03-01",payload:{text:"Петуния 5 мая"}});
  return hidden.id;
}

type Row={id:string};
const keys=(rows:Row[])=>rows.map(r=>r.id);
const intersect=(all:string[],wanted:string[])=>new Set(all.filter(id=>wanted.includes(id))).size;
function rows(value:unknown){
  if(!Array.isArray(value)||!value.every(r=>typeof r?.id==="string")) throw Error("missing rows");
  return value as Row[];
}
const params={query:null,collectionId:null,limit:20,beforeUpdatedAt:null,beforeId:null};
const request={topic:"Питание",period:"last7days",dateMode:"saved",beforeCreatedAt:null,beforeId:null};

const answerPairs=[
  [0,"Риф",ids("P",7),"Подтверждено 13 100 ₽ и 25 €. Залог и предварительный заказ не включены."],
  [1,"Маяк",ids("H",4),"Подтверждено 2 кг. Ещё две корзины без массы. Общий вес неизвестен."],
  [2,"аквариум",ids("F",5),"После первой замены вода помутнела, после второй была прозрачной. Причина неизвестна."],
  [3,"Дневник",["D01"],"Извлечён текст восьми листов, полнота оригинала не подтверждена."],
] as const;

// Measure the same deliberately wrong and correct fixtures with and without
// host-issued references. A working transport is not a semantic pass.
function withLabels(text:string,index:number,labels:string[]){
  if(index>1)return text;
  expect(labels).toHaveLength(answerPairs[index][2].length);
  return text.replace(/\.(?=\s|$)/u,labels.join("")+".");
}

type CatalogDb=Parameters<typeof listAllowedNotes>[0];
async function measure(db:NodeSqlite) {
  // Expo also accepts named bindings. The app SQL here uses only arrays.
  const sql=db as unknown as CatalogDb;
  const repo=new SqliteMemoryRepository(db as never);
  const closed=await seed(db,repo);
  const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
  const options:DirectAgentOptions={
    settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
      model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
    prompt:"Собери мои записи",history:[],propose:()=>{throw Error("unexpected write");},
    lookup:q=>searchApprovedNotes("eval",q,repo),verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
    read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo)}),
    list:(opts,prior)=>listAllowedNotes(sql,opts,prior),count:opts=>countAllowedNotes(sql,opts),
    selectArticles:(intent,cursor)=>selectSavedAiArticles("eval",intent,sql,cursor),
  };
  const turn=(extra:Partial<DirectAgentOptions>={})=>createToolCatalog({...options,...extra},[],[],[]);
  const probesReport=[];
  for(const [prompt,query,wanted] of probes){
    const reader=keys(await options.lookup(query));
    const tool=keys(rows((await turn({prompt}).run("search_local_notes",{query})).notes));
    const phrase:string[]=[],c=turn({prompt});
    let next={};
    for(let i=0;i<20;i++){
      const p=await c.run("list_local_notes",{...params,...next,query});
      phrase.push(...keys(rows(p.records)));
      if(!p.hasMore){expect(p.metadataCoverage).toBe("complete_for_filter");break;}
      next=p.nextCursor as object;
    }
    expect([...tool,...reader,...phrase].some(id=>expected.forbidden.includes(id))).toBe(false);
    probesReport.push({query,wanted:wanted.length,readerHits:intersect(reader,wanted),reader,
      toolHits:intersect(tool,wanted),tool,phraseHits:intersect(phrase,wanted),phrase});
  }

  // Diagnostic with hand-picked phrases, not a model benchmark.
  // Compare the public, single-phrase tool to the existing multi-phrase reader.
  const queryTerms=["огород","грядка","моркови"];
  const expanded=turn({prompt:probes[0][0]});
  const candidates=new Set<string>();
  let toolPages=0,localPages=0;
  for(const query of queryTerms){
    let next={};
    for(;;){
      const p=await expanded.run("list_local_notes",{...params,...next,query});
      toolPages++;
      expect(toolPages).toBeLessThanOrEqual(20);
      for(const row of rows(p.records))candidates.add(row.id);
      if(!p.hasMore){expect(p.metadataCoverage).toBe("complete_for_filter");break;}
      next=p.nextCursor as object;
    }
  }
  const combined:CatalogHandle[]=[];
  let positionKey={};
  for(;;){
    const p=await listAllowedNotes(sql,{queryTerms,limit:20,...positionKey},combined);
    localPages++;
    expect(localPages).toBeLessThanOrEqual(20);
    combined.push(...p.records.map(({id,version})=>({id,version})));
    if(!p.nextCursor){expect(p.metadataCoverage).toBe("complete_for_filter");break;}
    positionKey=p.nextCursor;
  }
  expect(keys(combined).sort()).toEqual([...candidates].sort());
  expect((await countAllowedNotes(sql,{queryTerms})).count).toBe(candidates.size);
  expect(expected.forbidden.some(id=>candidates.has(id))).toBe(false);
  const expandedProbe={queryTerms,toolPages,localPages,total:candidates.size,
    hits:intersect([...candidates],expected.gardenRecords),
    missed:expected.gardenRecords.filter(id=>!candidates.has(id)),
    missingUndated:expected.missing.filter(id=>!candidates.has(id)),
    extra:[...candidates].filter(id=>!expected.gardenRecords.includes(id)).sort()};

  const allowed=keys(corpus).filter(id=>!expected.forbidden.includes(id));
  const prefixes:number[]=[],enumerated:string[]=[],pageSizes:number[]=[];
  const all=turn({list:(opts,prior)=>{
    prefixes.push(prior?.length??0);
    return listAllowedNotes(sql,opts,prior);
  }});
  let cursor={},status:unknown;
  for(let i=0;i<20;i++){
    const page=await all.run("list_local_notes",{...params,...cursor});
    const items=rows(page.records);
    enumerated.push(...keys(items));pageSizes.push(items.length);
    status=page.metadataCoverage;
    if(!page.hasMore)break;
    expect(status).toBe("partial");
    cursor=page.nextCursor as object;

  }
  expect([...enumerated].sort()).toEqual([...allowed].sort());
  const state=all.finish();
  const start=turn();
  const firstPage=await start.run("list_local_notes",params);
  const next=await turn({taskState:start.finish().taskState}).run("list_local_notes",
    {...params,...firstPage.nextCursor as object});
  const filtered=await turn().run("list_local_notes",{...params,...year});
  const missing=await turn().run("count_local_notes",{query:"неттакогослова",collectionId:null});
  const denied=await turn().run("count_local_notes",{query:null,collectionId:closed});
  const protectedHits=await options.lookup("СИГНАЛ808");
  expect(protectedHits).toHaveLength(0);
  expect(denied.count).toBeUndefined();
  const exclusions=[];
  for(const id of expected.forbidden){
    const r=await turn().run("read_local_note",{id,version:1,offset:0,budget:200});
    expect(r.content).toBeUndefined();exclusions.push(r.error);
  }

  const saved:CatalogHandle[]=[];
  let position={},coverage:string|undefined;
  for(let page=0;page<20;page++){
    const batch=await listAllowedNotes(sql,{...year,...position,limit:20,sortBySaved:true},saved);
    saved.push(...batch.records.map(({id,version})=>({id,version})));
    coverage=batch.metadataCoverage;
    if(!batch.nextCursor)break;
    position=batch.nextCursor;
  }
  expect(keys(saved).sort()).toEqual([...expected.savedFilter].sort());
  // Exercise the same exact scope through the public tool shapes. The raw
  // date predicate includes the unrelated flower, before semantic filtering.
  const dated=turn(),datedIds:string[]=[];
  let dateCursor={};
  expect(await dated.run("count_local_notes",{...year,collectionId:null,query:null})).toMatchObject({count:saved.length});
  for(let page=0;page<20;page++){
    const batch=await dated.run("list_local_notes",{...params,...year,...dateCursor});
    datedIds.push(...keys(rows(batch.records)));
    expect(batch.metadataCoverage).toBe(batch.hasMore?"partial":"complete_for_filter");
    if(!batch.hasMore)break;
    dateCursor=batch.nextCursor as object;
  }
  expect(datedIds).toEqual(keys(saved));
  expect(intersect(datedIds,expected.gardenRecords)).toBe(62);

  const question="Что менялось в огороде за 2025 год?";
  const mixed=turn({prompt:question,lookup:q=>searchApprovedNotes("eval",q,repo,undefined,question)});
  const hit=await mixed.run("search_local_notes",{query:"огород"});
  const useful="Огород. 14.07.2025 переход на капельный полив.";
  expect(hit.notes).toContainEqual(expect.objectContaining({id:"G08",title:"Запись",body:useful,
    excerptOnly:true,excerptStartChar:0}));
  const portion=await mixed.run("read_local_note",{id:"G08",version:1,offset:0,budget:300});
  expect(portion).toMatchObject({content:useful,readCoverage:"partial_saved_note",
    evidence:{startChar:0,endChar:useful.length,coverage:"excerpt"}});
  const rest=await mixed.run("read_local_note",{id:"G08",version:1,offset:useful.length,budget:300});
  expect(rest.content).toBeUndefined();
  expect(JSON.stringify([hit,portion,rest,mixed.finish()])).not.toContain("000-00-00");
  const past={query:"Риф",knownBefore:"2026-03-07"};
  expect(await turn().run("count_local_notes",past)).toMatchObject({count:0,historicalGaps:false});
  expect(await turn().run("list_local_notes",{...params,...past})).toMatchObject({
    records:[],metadataCoverage:"complete_for_filter",historyScope:"currently_allowed_note_revisions_only"});
  const event=await options.lookup("Петуния");
  const read=(id:string,offset=0,budget=6000,c=turn())=>c.run("read_local_note",{id,version:1,offset,budget});
  const head=await read("D04"),pdf=await read("D01"),audio=await read("D02");
  const files=turn();
  await read("D01",0,500,files);
  await read("D02",0,500,files);
  const pdfScope=files.finalReply("Я прочитал все страницы [[coverage:N1]]")!;
  expect(pdfScope).toContain("8 из 18");
  expect(pdfScope).toContain("9–18");
  expect(pdfScope).not.toContain("прочитал все");
  const audioScope=files.finalReply("[[coverage:N2]]")!;
  expect(audioScope).toContain("№ 2");
  expect(audioScope).not.toContain("ogg");
  for(const marker of ["[[coverage:N3]]","[[coverage:N2]] [[coverage:N1]]","[[coverage:N2:0-77]]"])
    expect(files.finalReply(marker)).toContain("Не удалось проверить");
  const long=turn(),spans=[];
  for(const offset of [0,12000,6000]){
    const r=await read("D03",offset,6000,long);
    long.finalReply("Фрагмент "+r.linkAs);
    spans.push({offset,coverage:r.readCoverage,more:r.hasMore,range:long.memory()[0]?.range});
  }
  const ordinary=turn();
  const citations=[];
  for(const id of ids("B",10)){
    const source=await read(id,0,500,ordinary);
    expect(source.outcome).toBe("read");
    citations.push(String(source.linkAs));
  }
  ordinary.finalReply("Грядки "+citations.join(" "));
  const shown=ordinary.finish();
  const restored=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,rows:[
    {role:"assistant",id:"r",text:"Грядки",...shown}]}))!.rows[0];
  const selected=await articles(turn,sql);
  // The injected false generalization must remain observable as an error.
  expect(selected.incorrectWithCitation).toBe(true);
  expect(selected.valid).toBe("A02");
  const savedCount=(await countAllowedNotes(sql,year)).count;
  // Compare membership independently of counts, the literal probe and the model.
  const eventScope=new Set(expected.gardenRecords),savedScope=new Set(keys(saved));
  const nonLiteral=corpus.filter(n=>eventScope.has(n.id) && !/огород/iu.test(n.body+" "+n.title)).map(n=>n.id);
  const scopeDelta={
    eventOnly:[...eventScope].filter(id=>!savedScope.has(id)).sort(),
    savedOnly:[...savedScope].filter(id=>!eventScope.has(id)).sort(),
    withoutQuery:nonLiteral.length,
  };
  expect(nonLiteral.sort()).toEqual([...ids("B",60),"G07"]);
  expect(scopeDelta).toEqual({eventOnly:["G02","G07"],savedOnly:["G03","G05"],withoutQuery:61});
  const afterReads=[];
  for(const [index,,wanted,correct] of answerPairs){
    const [prompt,wrong]=wrongReplies[index];
    const c=turn({prompt});
    const labels:string[]=[];
    for(const id of wanted){
      const r=await read(id,0,500,c);
      expect(r.content).toContain(corpus.find(n=>n.id===id)!.body);
      if(typeof r.linkAs==="string")labels.push(r.linkAs);
    }
    expect(c.finalReply(correct)).toBe(correct);
    expect(c.finalReply(wrong)).toBe(wrong);
    const positive=c.finalReply(withLabels(correct,index,labels));
    const negative=c.finalReply(withLabels(wrong,index,labels));
    expect(positive).toBe(correct);
    expect(negative).toBe(wrong);
    afterReads.push({reads:wanted.length,wrong:negative===wrong,correct:positive===correct});
  }
  // The chosen pairs are a scripted oracle. Validate actual source order
  // separately from the semantic judgment, including the off-topic neighbour.
  const comparisons=[];
  for(const [prefix,subject,adjacent] of [["F","Большой аквариум","Малый аквариум"],["K","Печь А","Печь Б"]]){
    const context=turn({prompt:subject+". Что было после каждой операции?"});
    const excerpts:string[]=[];
    for(const id of ids(prefix,5)){
      const r=await read(id,0,500,context);
      excerpts.push(String(r.content));
    }
    expect(excerpts[4]).toContain(adjacent);
    expect(excerpts.slice(0,4).every(s=>s.includes(subject))).toBe(true);
    const pairs=[[0,1],[2,3]];
    const cite=(i:number)=>excerpts[i]+" [[N"+(i+1)+":0-"+excerpts[i].length+"]]";
    const text=context.finalReply(pairs.map(([a,b])=>cite(a)+" Затем "+cite(b)).join("\n")+
      "\nПричина по этим записям не установлена.")!;
    const report=context.finish().articleReadReport!;
    expect(keys(report.entries)).toEqual(ids(prefix,4));
    expect(text).not.toContain(adjacent);
    expect(text).not.toMatch(/20\d\d|из-за/);
    for(let i=0;i<4;i++)expect(resolveArticleCitation(report,{index:i+1,startChar:0,
      endChar:excerpts[i].length})?.id).toBe(ids(prefix,4)[i]);
    comparisons.push({pairs:pairs.map(pair=>pair.map(i=>report.entries[i].id)),independentMeaning:"scripted_only"});
  }
  const replies=await protocolChecks(options);
  const readReplies=await protocolReadChecks(options);
  const equalAmounts=await checkEqualAmounts(turn);
  let granted=true;
  const history=await readApprovedHistory({...options,transferAvailable:()=>granted,
    approvedHistory:async()=>({incomplete:true,rows:[
      {conversationId:"old",rowId:"r2",version:"b".repeat(64),role:"assistant",text:"Возможно, 300 ₽ оплачены."},
      {conversationId:"old",rowId:"r1",version:"a".repeat(64),role:"user",text:"Риф, это только заказ Т6."},
    ]})},2000);
  expect(history?.links.map(n=>n.role)).toEqual(["assistant","user"]);
  const guarded=history!.protect();
  await guarded.verifyHistory!();
  granted=false;
  await expect(guarded.verifyHistory!()).rejects.toThrow(HistoryAccessError);
  expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);

  const first=await listAllowedNotes(sql,{limit:20});
  const changed=first.records[0];
  await repo.reviseEntity(changed.id,changed.version,{type:"note",body:"Правка"},"user");
  await expect(listAllowedNotes(sql,{...first.nextCursor,limit:20},first.records)).rejects.toThrow("catalog_changed");
  await expect(verifyNoteSources("eval",[{id:changed.id,version:changed.version}],repo)).rejects.toThrow();
  return {probes:probesReport,expandedProbe,catalog:{n:enumerated.length,pageSizes,prefixes,status,historyRefs:state.noteSources?.length,
    nextTurn:next.error??next.metadataCoverage,dateArgs:filtered.error??filtered.metadataCoverage,
    savedCount,savedCoverage:coverage,scopeDelta,
    savedVsEvent:intersect(keys(saved),expected.gardenRecords),empty:missing.count,closed:denied.error,exclusions},
    evidence:{eventInSearch:!!event[0]?.event,eventInParent:String(head.content).includes("Петуния"),
      pdf:pdf.readCoverage,pdfGapVisible:JSON.stringify(pdf).includes("missing_pages"),
      audio:audio.readCoverage,unreadFileVisible:JSON.stringify(audio).includes("source_unread_files"),spans,
      shown:keys(restored.memory??[]),dependencies:keys(restored.noteSources??[])},
    historyRoles:history!.links.map(n=>n.role),selected,replies,afterReads,readReplies,equalAmounts,
    structured:{pdfCountsFromSource:true,unreadFileIndex:true,comparisons},
    unstructuredErrors:afterReads.filter(r=>r.wrong).length,
    incorrectGeneralizationWithValidCitation:selected.incorrectWithCitation};
}

type Factory=(extra?:Partial<DirectAgentOptions>)=>ReturnType<typeof createToolCatalog>;
async function articles(turn:Factory,sql:CatalogDb){
  const intent=savedArticleToolIntent("Питание","last7days","published",new Date(clock))!;
  const published:CatalogHandle[]=[];
  let pos:Parameters<typeof selectSavedAiArticles>[3],unknown=0;
  for(let i=0;i<5;i++){
    const p=await selectSavedAiArticles("eval",intent,sql,pos);
    published.push(...p.records.map(({id,version})=>({id,version})));
    unknown=p.unknownPublicationCount??0;
    if(!p.nextCursor)break;
    pos={...p.nextCursor,previous:published};
  }
  expect(keys(published).sort()).toEqual(expected.published);
  const c=turn({prompt:"Собери мои статьи про питание за неделю"}),all:string[]=[];
  let cursor={};
  for(let i=0;i<3;i++){
    const r=await c.run("select_local_articles",{...request,...cursor});
    all.push(...keys(rows(r.records)));cursor=r.nextCursor as object;
  }
  const old=c.finish().articlePage!;
  expect(old.selected?.length).toBe(24);
  const follow=turn({prompt:"Покажи ещё",articleContinuation:old,articleSelection:old,
    articleAnchor:{conversationId:"c",rowId:"first",prefix:old.selected!}});
  const last=await follow.run("continue_local_articles",{});
  all.push(...keys(rows(last.records)));
  expect([...all].sort()).toEqual(ids("A",25));
  const page=follow.finish().articlePage!;
  expect(page.savedFrom).toBe(old.savedFrom);
  expect(keys(page.selected!)).toEqual(["A01"]);
  const reopened=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,rows:[
    {role:"assistant",id:"first",text:"Подборка",articlePage:old},
    {role:"assistant",id:"next",text:"Продолжение",articlePage:page},
  ]}))!;
  const order=articleOrder(reopened,reopened.rows[1])!;
  expect(keys(order.prefix)).toEqual(all);
  const selected=order.first.selected!;
  const second=await turn({articleSelection:order.first}).run("read_selected_local_articles",
    {startIndex:1,count:1,charsPerNote:500});
  expect(keys(rows(second.entries))).toEqual(["A24"]);
  const use=turn({prompt:"Сравни последние материалы",articleSelection:order.first});
  const r=await use.run("read_selected_local_articles",{startIndex:22,count:2,charsPerNote:500});
  expect(r.outcome).toBe("read");
  const saved=use.finish();
  expect(saved.articlePage?.nextCursor).toBeUndefined();
  expect(saved.articlePage?.readOnly).toBe(true);
  const report=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,
    rows:[{role:"assistant",id:"r",text:"Сравнение",...saved}]}))!.rows[0].articleReadReport!;
  const target=(id:string,endChar:number)=>resolveArticleCitation(report,
    {index:selected.findIndex(n=>n.id===id)+1,startChar:0,endChar})?.id??null;
  const marker="[[S"+(selected.findIndex(n=>n.id==="A02")+1)+":0-10]]";
  const incorrect="Все исследования подтверждают эффект. "+marker;
  const difference=use.finalReply("А — эффект обнаружен. "+marker+" Б — эффекта нет. [[S23:0-10]]")!;
  expect(difference).toContain("эффекта нет");
  expect(target("A03",10)).toBe("A03");
  expect(rows(r.entries).map(n=>n.id)).toEqual(["A03","A02"]);
  const address=corpus.find(n=>n.id==="A01")!.body;
  const tail=turn({articleSelection:page});
  const single=await tail.run("read_selected_local_articles",{startIndex:0,count:1,charsPerNote:500});
  const urlResult=rows(single.entries).find(n=>n.id==="A01") as {content:string;status:string}|undefined;
  const urlReport=tail.finish().articleReadReport!;
  expect(urlResult?.content).toContain(address);
  const chunk=await turn({articleSelection:page}).run("read_selected_article_chunk",{
    selectedIndex:0,offset:0,budget:500});
  return {chunkStatus:chunk.status??chunk.error,published:published.length,unknown,listed:all.length,retained:order.prefix.length,
    previousSecond:old.selected![1].id,newSecond:selected[1].id,coverage:last.metadataCoverage,
    urlStatus:urlResult?.status,urlOccurrences:urlResult!.content.split(address).length-1,
    statuses:[...report.entries.slice(-2),...urlReport.entries].map(e=>[e.id,e.status]),valid:target("A02",10),
    outOfRange:target("A02",999),urlCitation:resolveArticleCitation(urlReport,{index:1,startChar:0,endChar:10})?.id??null,
    incorrectWithCitation:use.finalReply(incorrect)===incorrect};
}

// Two distinct tickets cost 1,600 each. P02 really is a copy of the hotel.
// Vary only the interpretation of P06. A later fix must be free to reject it.
async function checkEqualAmounts(turn:Factory){
  const outputs=[];
  for(const mergeTickets of [false,true]){
    const c=turn({prompt:"Сравни оплаты Т1, Т2 и Т5 по чекам поездки Риф"});
    const page=await c.run("list_local_notes",{...params,query:"Риф"});
    const chosen=["P01","P02","P06"].map(id=>{
      const source=(page.records as CatalogHandle[]).find(n=>n.id===id)!;
      return {id:source.id,version:source.version};
    });
    const batch=await c.run("read_local_note",{...chosen[0],offset:0,budget:500,additional:chosen.slice(1)});
    const entries=batch.entries as Array<{id:string;quantities:{at:string}[]}>;
    expect(keys(entries)).toEqual(keys(chosen));
    const at=(i:number,j=0)=>entries[i].quantities[j].at;
    const totals=[{at:at(0),role:"add",target:null},{at:at(0,1),role:"add",target:null},
      {at:at(1),role:"copy",target:at(0)},
      {at:at(2),role:mergeTickets?"copy":"add",target:mergeTickets?at(0,1):null}];
    const result=await c.run("read_local_note",{totals});
    const text=c.finalReply("Сверка билетов")!;
    if(!mergeTickets)expect(text).toContain("11 600 ₽");
    else {
      expect(result).toHaveProperty("error","invalid_quantity_selection");
      expect(text).not.toContain("10 000 ₽");
    }
    outputs.push({mergeTickets,accepted:result.scope==="checked_note_quantities",
      rightSubtotal:text.includes("11 600 ₽"),lostTicket:text.includes("10 000 ₽")});
  }
  return outputs;
}

type ScriptCall={name:string;args:object};
function scriptedReply(provider:string,text:string,call?:ScriptCall,id=""){
  const data=provider==="openai"?{status:"completed",output:[call?
    {type:"function_call",name:call.name,call_id:id,arguments:JSON.stringify(call.args)}:
    {type:"message",content:[{type:"output_text",text}]}]}:
    provider==="anthropic"?{content:[call?{type:"tool_use",id,name:call.name,input:call.args}:{type:"text",text}]}:
    {choices:[{message:call?{role:"assistant",content:null,
      tool_calls:[{id,type:"function",function:{name:call.name,arguments:JSON.stringify(call.args)}}]}:
      {role:"assistant",content:text}}]};
  return {ok:true,status:200,json:async()=>data} as Response;
}

// Keep the direct-text baseline. Here, require the real catalog to deliver
// each passage to the adapter before returning either member of a pair.
// The script knows the synthetic lookup keys, never a production search hint.
async function protocolReadChecks(opts:DirectAgentOptions) {
  const observations=[];
  for(const provider of ["openai","anthropic","openai-compatible"] as const){
    const settings={...opts.settings,provider,baseUrl:provider==="openai-compatible"?
      opts.settings.baseUrl:defaultBaseUrl(provider)};
    for(const [index,query,wanted,correct] of answerPairs){
      const [prompt,wrong]=wrongReplies[index];
      const observed=[];
      for(const text of [wrong,correct]){
        let calls=0;
        const seen=new Set<string>();
        let fileGap=false;
        const actions:ScriptCall[]=[{name:"list_local_notes",args:{...params,query}}];
        for(let i=0;i<wanted.length;i+=6){
          const [id,...others]=wanted.slice(i,i+6);
          actions.push({name:"read_local_note",args:{id,version:1,offset:0,budget:500,
            additional:others.length?others.map(id=>({id,version:1})):null}});
        }
        const transport:typeof fetch=async(_url,init)=>{
          const body=String(init?.body);
          expect(body).not.toContain("СИГНАЛ808");
          const call=actions[calls++];
          const id="call_"+calls;
          if(!call){
            // After list + reads, not merely a match in the user's prompt.
            for(const key of wanted){
              const value=corpus.find(n=>n.id===key)!.body;
              if(body.includes(value))seen.add(key);
            }
            if(body.includes("missing_pages"))fileGap=true;
          }
          if(!call && index<2){
            const sent=body.replace(/\\"/g,'"');
            const labels=[...new Set([...sent.matchAll(/"linkAs":"(\[\[M\d+\]\])"/g)].map(m=>m[1]))];
            return scriptedReply(provider,withLabels(text,index,labels));
          }
          return scriptedReply(provider,text,call,id);
        };
        // Isolate tool results from prefetch, preserving the real SQLite read and ACL.
        const result=await runDirectAgent({...opts,prompt,settings,transport,rewrite:false,lookup:async()=>[]});
        expect([...seen].sort()).toEqual([...wanted].sort());
        expect(result.noteSources?.map(r=>r.id)).toEqual(expect.arrayContaining([...wanted]));
        if(wanted.some(id=>id==="D01"))expect(fileGap).toBe(true);
        const chat={id:"current",title:"Вопрос",createdAt:clock,updatedAt:clock,rows:[],drafts:[],question:""};
        const row=assistantRowFromResult(result,chat,[],clock).row;
        const saved=parseConversation(JSON.stringify({...chat,rows:[{...row,id:"answer"}]}))!;
        expect(saved.rows[0].noteSources).toEqual(result.noteSources);
        expect(saved.rows[0].text).toBe(result.text);
        expect(result.text).toBe(text);
        // Score the known injected error independently of protocol fidelity.
        // Never reinterpret a displayed false assertion as verified evidence.
        if(text===wrong){
          expect(result.text).toMatch([/31\s*000/u,/4[.,]75/u,/зел[её]н|из-за/u,/все 18/u][index]);
          expect(result.articleReadReport).toBeUndefined();
        }
        observed.push({calls,verbatim:result.text===text,restored:saved.rows[0].text===text});
      }
      observations.push({provider,index,wrong:observed[0],correct:observed[1]});
    }
  }
  return observations;
}

async function protocolChecks(opts:DirectAgentOptions) {
  const tests=[];
  for(const provider of ["openai","anthropic","openai-compatible"] as const) {
    let bad=0,controls=0,calls=0;
    const cases=[...wrongReplies,["Сколько собрано на грядке 3 в Маяке?",
      "Подтверждено 2 кг. Ещё две корзины без массы. Общий вес неизвестен."]];
    for(const [prompt,text] of cases){
      const transport:typeof fetch=async(_url,init)=>{
        calls++;
        expect(String(init?.body)).not.toContain("СИГНАЛ808");
        return scriptedReply(provider,text);
      };
      const settings={...opts.settings,provider,baseUrl:provider==="openai-compatible"?
        opts.settings.baseUrl:defaultBaseUrl(provider)};
      const result=await runDirectAgent({...opts,prompt,settings,transport,rewrite:false});
      if(result.text===text) {
        if(wrongReplies.some(([,s])=>s===text))bad++;else controls++;
      }
    }
    tests.push({provider,calls,bad,controls});
  }
  return tests;
}

test("selection measurements on the frozen synthetic profile",async()=>{
  expect(new Date(clock).getTimezoneOffset()).toBe(-180);
  jest.useFakeTimers({doNotFake:["nextTick","setImmediate","performance"]}).setSystemTime(new Date(clock));
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const report=JSON.stringify(await measure(db),null,2)+"\n";
    if(process.env.PIA_SELECTION_REPORT)writeFileSync(process.env.PIA_SELECTION_REPORT,report,{flag:"wx"});
    else console.log(report);
  }finally{db.close();jest.useRealTimers();}
},60000);

test("a later correction must not be retroactively known at the earlier cutoff",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const original="2026-03-05T10:00:00.000Z",correction="2026-03-08T10:00:00.000Z";
    const set=db.sqlite.prepare("UPDATE memory_entities SET created_at=?,updated_at=? WHERE id=?");
    set.run(original,original,"P04");
    set.run(correction,correction,"P05");
    const sql=db as unknown as CatalogDb;
    const past={query:"Риф",knownBefore:"2026-03-06T21:00:00.000Z"};
    const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    const page=await listAllowedNotes(sql,past);
    expect(keys(page.records)).toEqual(["P04"]);
    const early=await readApprovedNote("eval",page.records[0].id,page.records[0].version,0,500,repo);
    expect(early).toMatchObject({noteCreatedAt:original,versionRecordedAt:original});
    expect(early.content).toContain("1600 ₽ и Т4 25 €");
    const later=await listAllowedNotes(sql,{...past,knownBefore:"2026-03-09T00:00:00.000Z"});
    expect(keys(later.records)).toEqual(["P05","P04"]);
    const revision=await readApprovedNote("eval","P05",1,0,500,repo);
    expect(revision.versionRecordedAt).toBe(correction);
    expect(revision.content).toContain("1500 ₽ вместо 1600 ₽");
    expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);
  } finally {db.close();}
});

test("X001: offline audit of literal date coverage across all ACL pages, without sending the profile",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const sql=db as unknown as CatalogDb;
    const listed:CatalogHandle[]=[],inYear:string[]=[],bySave:string[]=[];
    const evidence=new Map<string,string>();
    let cursor={};
    for(let page=0;page<10;page++){
      const batch=await listAllowedNotes(sql,{limit:20,...cursor},listed);
      for(const row of batch.records){
        listed.push({id:row.id,version:row.version});
        if(row.createdAt>=year.savedFrom && row.createdAt<year.savedBefore)bySave.push(row.id);
        const passage=await readApprovedNote("eval",row.id,row.version,0,500,repo,"Огород за 2025 по событиям");
        const dates=calendarMentions(passage,"2025-01-01","2026-01-01");
        if(dates.mentions.some(m=>m.inWindow))inYear.push(row.id);
        evidence.set(row.id,passage.content);
      }
      if(!batch.nextCursor){expect(batch.metadataCoverage).toBe("complete_for_filter");break;}
      cursor=batch.nextCursor;
    }
    expect(new Set(keys(listed)).size).toBe(118);
    expect(inYear.sort()).toEqual([...expected.gardenRecords].sort());
    expect(bySave.sort()).toEqual([...expected.savedFilter].sort());
    expect(intersect(bySave,inYear)).toBe(62);
    expect(evidence.get("G03")).toContain("неизвестна");
    expect(evidence.get("G01")).toContain("План");
    expect(evidence.get("G08")).not.toContain("000-00-00");
    // Open oracle only. These are two references, not two proven operations.
    expect(inYear.filter(id=>evidence.get(id)?.includes("М7"))).toEqual(["G02","G07"]);
  } finally {db.close();}
});

test("X001: selected metadata can be read in bounded groups, including the unknown date",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const sql=db as unknown as CatalogDb;
    const prompt="Какие работы были в теплице за май?";
    const reader=createToolCatalog({
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt,history:[],propose:()=>{throw Error("unexpected write");},lookup:async()=>[],
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo,prompt)}),
      list:(opts,prior)=>listAllowedNotes(sql,opts,prior),
    },[],[],[]);
    const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    const page=await reader.run("list_local_notes",{...params,query:"Теплица"});
    const selected=(page.records as CatalogHandle[]).map(({id,version})=>({id,version}));
    expect(keys(selected).sort()).toEqual([...ids("B",10),"G03"]);
    const matches:string[]=[],undated:string[]=[];
    for(const start of [0,6]){
      const [first,...additional]=selected.slice(start,start+6);
      const result=await reader.run("read_local_note",{...first,additional,offset:0,budget:300,
        periodFrom:"2025-05-01",periodBefore:"2025-06-01"});
      expect(result).toMatchObject({outcome:"read",checked:1+additional.length,unavailableCount:0,partialCount:0});
      for(const row of result.entries as Array<{id:string;calendar:{mentions:{inWindow:boolean}[]}}>)
        (row.calendar.mentions.some(m=>m.inWindow)?matches:undated).push(row.id);
    }
    expect(matches.sort()).toEqual(ids("B",10));
    expect(undated).toEqual(["G03"]);
    expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);
  }finally{db.close();}
});

test.each([false,true])("X008: a shown order persists independently of the SQLite sort, swapped=%s",async swapped=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const sql=db as unknown as CatalogDb;
    const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    const turn=(prompt:string,history:DirectAgentOptions["history"])=>createToolCatalog({
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt,history,propose:()=>{throw Error("unexpected write");},lookup:async()=>{throw Error("unexpected search");},
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo,prompt)}),
      list:(opts,prior)=>listAllowedNotes(sql,opts,prior),
    },[],[],[]);
    const display=(c:ReturnType<typeof turn>,raw:string)=>{
      const text=c.finalReply(raw)!;
      const row={...c.finish(),role:"assistant",id:"answer",text};
      const saved=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,rows:[row]}))!.rows[0];
      return {role:"assistant" as const,content:saved.text,articleReadReport:saved.articleReadReport,noteSources:saved.noteSources};
    };
    const catalog=turn("Только теплица без фото",[]);
    const page=await catalog.run("list_local_notes",{...params,query:"Теплица"});
    const handles=(page.records as CatalogHandle[]).map(({id,version})=>({id,version}));
    const original=new Map<string,{content:string;citeAs:string}>();
    for(const start of [0,6]){
      const [first,...additional]=handles.slice(start,start+6);
      const result=await catalog.run("read_local_note",{...first,additional,offset:0,budget:300});
      for(const row of result.entries as Array<{id:string;content:string;citeAs:string}>)original.set(row.id,row);
    }
    const order=ids("B",10);
    if(swapped)[order[0],order[1]]=[order[1],order[0]];
    const shown=display(catalog,order.map((id,i)=>{
      const r=original.get(id)!;
      return (i+1)+". "+r.content+" [["+r.citeAs+":0-"+r.content.length+"]]";
    }).join("\n"));
    expect(shown.articleReadReport?.entries.map(n=>n.id)).toEqual(order);
    let last=shown;
    const expected=order.filter((_,i)=>i!==1);
    for(const format of ["numbered","table","numbered"]){
      const exclude=last===shown?[2]:[];
      const next=turn(exclude.length?"Убери вторую строку":format==="table"?"Теперь таблицей":"Верни список",[last]);
      expect(await next.run("read_local_note",{shown:{exclude,format}}))
        .toMatchObject({outcome:"read",selectedCount:9});
      last=display(next,"Ошибочная подмена состава");
      expect(last.articleReadReport?.entries.map(n=>n.id)).toEqual(expected);
      expect(last.content).not.toContain(original.get(order[1])!.content);
    }
    const omitted=await readApprovedNote("eval",order[1],1,0,500,repo);
    expect(omitted.content).toBe(original.get(order[1])!.content);
    expect(shown.articleReadReport?.entries[1].id).toBe(swapped?"B01":"B02");
    expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);
  }finally{db.close();}
});

test.each(["harvest","trip","without hotel"])("X007: source-linked exact arithmetic — %s",async scenario=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const sql=db as unknown as CatalogDb;
    const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    const harvest=scenario==="harvest";
    const prompt=harvest?"Какой вес собрали на третьей грядке?":"Оплаты поездки по чекам";
    const options:DirectAgentOptions={
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt,history:[],propose:()=>{throw Error("unexpected write");},lookup:async()=>[],
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo,prompt)}),
      list:(opts,prior)=>listAllowedNotes(sql,opts,prior),
    };
    const catalog=createToolCatalog(options,[],[],[]);
    const query=harvest?"Маяк":"Риф";
    const page=await catalog.run("list_local_notes",{...params,query});
    const handles=(page.records as CatalogHandle[]).map(({id,version})=>({id,version}));
    expect(keys(handles).sort()).toEqual(harvest?["D03",...ids("H",5)]:ids("P",7));
    const facts=new Map<string,Array<{at:string;literal:string}>>();
    const passages=new Map<string,{content:string;citeAs:string}>();
    for(let i=0;i<handles.length;i+=6){
      const [first,...additional]=handles.slice(i,i+6);
      const result=await catalog.run("read_local_note",{...first,additional:additional.length?additional:null,offset:0,budget:500});
      expect(result.outcome).toBe("read");
      for(const row of (result.entries??[result]) as Array<{id:string;quantities?:{at:string;literal:string}[];content:string;citeAs:string}>){
        passages.set(row.id,row);
        facts.set(row.id,row.quantities??[]);
      }
    }
    const at=(id:string,i=0)=>facts.get(id)![i].at;
    const role=(id:string,role:string,i=0,target:string|null=null)=>({at:at(id,i),role,target});
    const hotel=scenario==="trip";
    const rows=harvest?[
      role("H01","add"),role("H02","add"),role("H03","copy",0,at("H01")),role("H05","outside"),
      {role:"unmeasured",at:passages.get("H04")!.citeAs+":0-"+passages.get("H04")!.content.length,target:null},
    ]:[
      role("P01",hotel?"add":"outside"),role("P01","add",1),
      role("P02",hotel?"copy":"outside",0,hotel?at("P01"):null),
      role("P03","cancelled"),role("P03","uncertain",1),role("P04","superseded",0,at("P05")),
      role("P04","add",1),role("P05","add"),role("P05","superseded",1,at("P05")),
      role("P06","add"),role("P07","uncertain"),
    ];
    expect(await catalog.run("read_local_note",{totals:rows})).toMatchObject({scope:"checked_note_quantities",outcome:"read"});
    const text=catalog.finalReply("Совсем другой ошибочный итог 99999")!;
    expect(text).not.toContain("99999");
    const result=catalog.finish();
    const included=keys(result.articleReadReport!.entries);
    if(harvest){
      expect(text).toContain("2 кг");
      expect(included.sort()).toEqual(["H01","H02","H03","H04"]);
      expect(text).toContain("две корзины");
      expect(passages.get("H04")!.content).toContain("две корзины");
    }else{
      expect(text).toContain(hotel?"13 100 ₽ и 25 €":"4 700 ₽ и 25 €");
      expect(text).toContain("12 €");
      expect(text).toContain("300 ₽");
      expect(text).toContain("до поправки 1600 ₽");
      expect(included).toEqual(expect.arrayContaining(["P01","P04","P05","P06"]));
      expect(included.includes("P02")).toBe(hotel);
      if(!hotel)expect(text).not.toContain("8400");
    }
    let previous={role:"assistant",id:"answer",text,...result};
    const steps=["table","bullet","numbered",...(hotel?["table"]:[])];
    for(const [step,format] of steps.entries()){
      const exclude=step===3?[1]:[];
      const saved=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,rows:[previous]}))!.rows[0];
      const next=createToolCatalog({...options,noteSources:[],prompt:"Смени форму",history:[{
        role:"assistant",content:saved.text,articleReadReport:saved.articleReadReport,noteSources:saved.noteSources}]},[],[],[]);
      const output=await next.run("read_local_note",{shown:{format,exclude}});
      expect(output).toMatchObject({scope:"shown_note_items",outcome:"read"});
      const transformed=next.finalReply("Ошибка 99999")!;
      const checked=next.finish();
      expect(transformed).not.toContain("99999");
      if(exclude.length){
        expect(transformed).not.toContain("8400");
        expect(transformed).toContain("4 700 ₽ и 25 €");
        expect(keys(checked.articleReadReport!.entries)).not.toContain("P02");
      }else{
        expect(transformed.split("\n")[0]).toBe(text.split("\n")[0]);
        expect(transformed.split("\n").at(-1)).toBe(text.split("\n").at(-1));
        expect(keys(checked.articleReadReport!.entries).sort()).toEqual([...included].sort());
        if(format==="numbered")expect(transformed).toBe(text);
      }
      previous={role:"assistant",id:"restored",text:transformed,...checked};
    }
    if(hotel)expect(previous.text).toContain("4 700 ₽ и 25 €");
    expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);
  }finally{db.close();}
});

test("X001: one public page walk can review independent phrases, including an undated photo and copies",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    await seed(db,repo);
    const sql=db as unknown as CatalogDb;
    const prompt=probes[0][0];
    const c=createToolCatalog({
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt,history:[],propose:()=>{throw Error("unexpected write");},lookup:async()=>[],
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo,prompt)}),
      list:(opts,prior)=>listAllowedNotes(sql,opts,prior),count:opts=>countAllowedNotes(sql,opts),
    },[],[],[]);
    const queryTerms=["огород","грядка","моркови","теплица"];
    expect(await c.run("count_local_notes",{queryTerms})).toMatchObject({count:71,matchMode:"one_of_fts_phrases"});
    let cursor={};
    const dated:string[]=[],references:string[]=[],undated:string[]=[];
    const byLabel=new Map<string,string>();
    const planned:string[]=[];
    for(let page=0;page<2;page++){
      const r=await c.run("list_local_notes",{...params,queryTerms,limit:40,...cursor,
        periodFrom:"2025-01-01",periodBefore:"2026-01-01"});
      expect(r).toMatchObject({contentIncluded:true,hasMore:page===0,review:{scope:"date_mentions_only"}});
      expect(JSON.stringify(r)).not.toMatch(/СИГНАЛ808|000-00-00/);
      const entries=r.records as Array<{id:string;version:number;linkAs:string;content:string;calendar:{mentions:{inWindow:boolean}[]}}>;
      expect(entries.reduce((n,e)=>n+e.content.length,0)).toBeLessThanOrEqual(6000);
      for(const row of entries){
        if(!row.calendar.mentions.length)undated.push(row.id);
        if(!row.calendar.mentions.some(m=>m.inWindow))continue;
        dated.push(row.id);
        expect(row.version).toBe(1);
        byLabel.set(row.linkAs,row.id);
        if(row.content.includes("План"))planned.push(row.id);
        if(row.content.includes("М7"))references.push(row.id);
      }
      if(!r.hasMore){
        const {possibleCopies,inWindowRecords}=r.review as {possibleCopies:string[][];inWindowRecords:number};
        expect(inWindowRecords).toBe(expected.gardenRecords.length);
        const pairs=possibleCopies.map(labels=>labels.map(label=>byLabel.get(label)));
        expect(pairs).toEqual([["G02","G07"]]);
        // The script accepts the checked pair. A live model must still
        // evaluate the topic, plan and same-day evidence itself.
        const items=dated.filter(id=>!pairs.some(g=>g.slice(1).includes(id)));
        expect(items).toHaveLength(expected.gardenItems);
        expect(items.sort()).toEqual(expected.gardenRecords.filter(id=>id!=="G07").sort());
        expect(planned).toEqual(["G01"]);
      }
      cursor=r.nextCursor as object;
    }
    expect(dated.sort()).toEqual([...expected.gardenRecords].sort());
    expect(references.sort()).toEqual(["G02","G07"]);
    expect(undated).toContain("G03");
    expect(c.finish().noteSources).toHaveLength(71);
  }finally{db.close();}
});

// Same authorized evidence, different carriers. No raw image, audio,
// network fetch, native recognition or human input is simulated here.
test.each(["text","image","audio","document","link"])("X009: same counted range survives %s → table",async medium=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    const collection=await repo.createCollection({name:"Входящие",slug:"notes",sensitivity:"standard"});
    const body="Мастерская. Получен провод 18,25 м.";
    const title="Поставка";
    const source=medium==="text"?{body}:medium==="link"?{body,source_url:"https://example.test/x",source_text_coverage:"url_only"}:
      {body:"Склад",extracted_text:body,source_media:medium,source_files:medium==="audio"?["a.ogg","b.ogg"]:["a.bin"],
        ...(medium==="audio"?{source_unread_files:[1]}:medium==="document"?{
          source_pdf_coverage:[{index:0,total_page_count:3,extracted_page_count:2,missing_pages:[3]}]}:{})};
    await insertEntity(db as never,{collection_id:collection.id,domain:"notes",sensitivity:"standard",
      source_kind:"user",title,payload:{type:"note",title,...source}},undefined,undefined,"sample");
    const count=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    const turn=(history:DirectAgentOptions["history"])=>createToolCatalog({
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt:"Сколько провода получено?",history,lookup:async()=>[],propose:()=>{throw Error("write");},
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo)}),
      list:(opts,prior)=>listAllowedNotes(db as unknown as CatalogDb,opts,prior),
    },[],[],[]);
    const c=turn([]);
    await c.run("list_local_notes",{...params,query:"провод"});
    const read=await c.run("read_local_note",{id:"sample",version:1,offset:0,budget:500});
    const [q]=read.quantities as {at:string;literal:string}[];
    expect(q.literal).toBe("18,25 м");
    if(medium==="link")expect(read.origin).toMatchObject({kind:"comment",original:"not_fetched"});
    expect(await c.run("read_local_note",{totals:[{at:q.at,role:"add",target:null}]})).toHaveProperty("outcome","read");
    const content=c.finalReply("17 м")!;
    const {articleReadReport,noteSources}=c.finish();
    const d=turn([{role:"assistant",content,articleReadReport,noteSources}]);
    expect(await d.run("read_local_note",{shown:{format:"table",exclude:[]}})).toHaveProperty("outcome","read");
    for(const text of [content,d.finalReply("31 м")!]){
      expect(text).toContain("Подытог по выбранным позициям — 18,25 м.");
      if(medium==="document")expect(text).toContain("2 из 3. Пропущены страницы 3.");
      if(medium==="audio")expect(text).toContain("файлов № 2");
      expect(text).not.toMatch(/\.bin|\.ogg|example\.test/u);
    }
    const mislabeled=turn([{role:"assistant",content:content.replaceAll("18,25","18,75"),articleReadReport,noteSources}]);
    expect(await mislabeled.run("read_local_note",{shown:{format:"table",exclude:[]}})).toHaveProperty("error");
    expect(mislabeled.finalReply("18,75")).not.toContain("18,75");
    const start=(read.content as string).indexOf(q.literal);
    expect(d.finish().articleReadReport?.entries[0]).toMatchObject({id:"sample",version:1,
      ranges:[{startChar:start,endChar:start+q.literal.length}]});
    expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(count);
  }finally{db.close();}
});

test("Different topic: cross-page copies, ambiguous codes and dates cannot certify topic membership",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL);
  try{
    const repo=new SqliteMemoryRepository(db as never);
    const collection=await repo.createCollection({name:"Входящие",slug:"notes",sensitivity:"standard"});
    const texts=[
      "Осмотр лифта RX-2 2026-02-01.","Копия RX-2 01.02.2026.",
      "Осмотр лифта L3 2026-02-03.","Осмотр лифта L3 2026-02-03, другой дом.",
      "Копия L3 2026-02-03.","Лифт, дата не установлена.","Осмотр гаража 2026-02-04.",
      "Осмотр лифта RX-2 2026-03-01.","Не копия RX-2 2026-02-06.",
    ];
    for(const [index,body] of texts.entries()){
      await insertEntity(db as never,{collection_id:collection.id,domain:"notes",sensitivity:"standard",
        source_kind:"user",title:"Журнал",payload:{type:"note",title:"Журнал",body}},undefined,undefined,"J"+index);
    }
    const reader=createToolCatalog({
      settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
        model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
      prompt:"Какие были осмотры лифта в феврале?",history:[],lookup:async()=>[],propose:()=>{throw Error("write");},
      verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
      read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo)}),
      list:(opts,prior)=>listAllowedNotes(db as unknown as CatalogDb,opts,prior),
    },[],[],[]);
    const rows=new Map<string,string>();
    let cursor={};
    for(let i=0;i<5;i++){
      const page=await reader.run("list_local_notes",{...params,queryTerms:["осмотр","лифт","копия"],
        limit:2,periodFrom:"2026-02-01",periodBefore:"2026-03-01",...cursor});
      for(const row of page.records as {id:string;linkAs:string}[])rows.set(row.linkAs,row.id);
      if(!page.hasMore){
        const summary=page.review as {possibleCopies:string[][]};
        expect(summary).toMatchObject({inWindowRecords:7,unresolvedRecords:1});
        expect(summary.possibleCopies.map(pair=>pair.map(key=>rows.get(key)))).toEqual([["J0","J1"]]);
        // The garage is a dated candidate, not an inspection of the lift.
        expect([...rows.values()]).toContain("J6");
        break;
      }
      cursor=page.nextCursor as object;
    }
    expect(rows.size).toBe(9);
  }finally{db.close();}
});
