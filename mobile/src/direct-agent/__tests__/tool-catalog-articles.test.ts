import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentSettings } from "../settings";

const settings: DirectAgentSettings = {
  provider: "openai", baseUrl: "https://api.openai.com/v1", model: "test-model",
  apiKey: "test", webSearchKey: "", allowWeb: false,
};
const request = { topic: "ИИ", period: "last7days", dateMode: "published",
  beforeCreatedAt: null, beforeId: null };
const page = {
  scope: "standard_active_saved_links" as const,
  matchMode: "one_of_fts_phrases" as const, count: 10,
  records: [{ id: "note-1", version: 3, title: "ИИ сегодня", section: "Статьи",
    createdAt: "2026-09-01T12:00:00.000Z", publicationDay: "2026-11-05",
    duplicateCount: 1 }],
  hasMore: true,
  nextCursor: { beforeCreatedAt: "2026-09-01T12:00:00.000Z", beforeId: "note-1" },
  unknownPublicationCount: 4,
};
function harness(enabled = true, verifyHistory?:()=>Promise<void>) {
  const selectArticles = jest.fn().mockResolvedValue(page);
  const opts = { settings, prompt: "Обобщи мои статьи об ИИ за неделю",
    history: [], lookup: jest.fn().mockResolvedValue([]),
    propose: jest.fn(), verifyHistory, ...(enabled ? {selectArticles} : {}) };
  return { selectArticles, catalog: createToolCatalog(opts, [], [], []) };
}

test("9T0 availability: tool is absent without authorized application adapter", async () => {
  const { catalog, selectArticles } = harness(false);
  expect(catalog.definitions.some(x => x.name === "select_local_articles")).toBe(false);
  expect(await catalog.run("select_local_articles", request)).toEqual({ error: "tool_not_allowed" });
  expect(selectArticles).not.toHaveBeenCalled();
});

test("9T1: one model call gets only ACL-scoped article metadata, count, evidence and handle for full read", async () => {
  const {catalog,selectArticles}=harness();
  expect(catalog.definitions.some(x=>x.name==="select_local_articles")).toBe(true);
  const result=await catalog.run("select_local_articles",request);
  expect(selectArticles).toHaveBeenCalledWith(expect.objectContaining({
    dateMode:"published",topic:"ai",queryTerms:expect.arrayContaining(["нейросеть"]),
  }),undefined);
  expect(result).toMatchObject({
    outcome:"found",count:10,hasMore:true,contentIncluded:false,
    unknownPublicationCount:4,selection:{dateMode:"published",
      dateEvidence:"html_meta_source_claim"},
    records:[{id:"note-1",version:3,publicationDay:"2026-11-05"}],
  });
  expect(JSON.stringify(result)).not.toContain("body");
  expect(JSON.stringify(result)).not.toContain("source_url");
});

test("9T1: no broadening for invalid topic/cursor/unknown args; no extra calls", async () => {
  const {catalog,selectArticles}=harness();
  expect(await catalog.run("select_local_articles",{...request,topic:"ИИ кроме чего-то"}))
    .toMatchObject({error:"invalid_article_tool_arguments"});
  expect(await catalog.run("select_local_articles",{...request,extra:"unsafe"}))
    .toMatchObject({error:"invalid_article_tool_arguments"});
  expect(await catalog.run("select_local_articles",{...request,beforeCreatedAt:"2026-09-01T12:00:00.000Z"}))
    .toMatchObject({error:"invalid_article_cursor"});
  expect(await catalog.run("select_local_articles",{...request,beforeCreatedAt:"not-a-date",beforeId:"note-1"}))
    .toMatchObject({error:"invalid_article_cursor"});
  expect(selectArticles).not.toHaveBeenCalled();
});

test("9T1: bounded pages, repeated cursor and failed ACL reader are fail-closed", async () => {
  const {catalog,selectArticles}=harness();
  const first=await catalog.run("select_local_articles",request);
  expect(first).toMatchObject({outcome:"found"});
  expect(await catalog.run("select_local_articles",request))
    .toMatchObject({error:"article_page_already_requested"});
  const cursor=(id:string)=>({...request,beforeCreatedAt:"2026-09-01T12:00:00.000Z",beforeId:id});
  // Three real pages must advance. Replayed pages are tested separately below.
  for(const id of ["note-2","note-3"])selectArticles.mockResolvedValueOnce({...page,
    records:[{...page.records[0],id}],nextCursor:{...page.nextCursor,beforeId:id}});
  expect(await catalog.run("select_local_articles",cursor("note-1"))).toMatchObject({outcome:"found"});
  expect(await catalog.run("select_local_articles",cursor("note-2"))).toMatchObject({outcome:"found"});
  expect(catalog.forRequest(1).definitions.map(t=>t.name)).not.toContain("select_local_articles");
  expect(await catalog.run("select_local_articles",cursor("note-3")))
    .toMatchObject({error:"article_page_budget_exhausted"});
  expect(selectArticles).toHaveBeenCalledTimes(3);
  const denied=harness();
  denied.selectArticles.mockRejectedValueOnce(new Error("application_locked"));
  expect(await denied.catalog.run("select_local_articles",request))
    .toMatchObject({error:"tool_failed_or_unavailable"});
});

test("9T1: empty is not invented as a read article", async () => {
  const {catalog,selectArticles}=harness();
  selectArticles.mockResolvedValueOnce({...page,count:0,records:[],hasMore:false,nextCursor:undefined});
  const result=await catalog.run("select_local_articles",{...request,dateMode:"saved"});
  expect(result).toMatchObject({outcome:"empty",count:0,records:[],contentIncluded:false});
});

test.each([true,false])("9T1: exact Show More cursor with protected context=%s",async protectedTurn=>{
  const {catalog}=harness(true,protectedTurn?async()=>{}:undefined);
  const result=await catalog.run("select_local_articles",request);
  expect(result).toMatchObject({outcome:"found",hasMore:true});
  const saved=catalog.finish().articlePage;
  expect(saved).toMatchObject({
    kind:"saved_ai_links",dateMode:"published",savedFrom:expect.any(String),
    savedBefore:expect.any(String),startLocal:expect.any(String),endLocal:expect.any(String),
    nextCursor:page.nextCursor,
  });
});

test.each(["Продолжи ту подборку","Покажи ещё","Ещё, пожалуйста","Следующую страницу"])("9T1: %s keeps old topic, date mode and exact week across later model turns",async prompt=>{
  const previous={
    kind:"saved_topic_links" as const,dateMode:"published" as const,
    topic:"космос",queryTerms:["космос"],
    savedFrom:"2026-10-30T21:00:00.000Z",
    savedBefore:"2026-11-06T21:00:00.000Z",
    startLocal:"2026-10-31",endLocal:"2026-11-06",
    nextCursor:{beforeCreatedAt:"2026-11-03T09:00:00.000Z",beforeId:"note-12"},
  };
  const selectArticles=jest.fn().mockResolvedValue(page);
  for(const [question,continuation,allowed] of [[prompt,undefined,false],["А теперь за эту неделю",previous,true]] as const){
    const c=createToolCatalog({settings,prompt:question,history:[],lookup:jest.fn(),propose:jest.fn(),
      articleContinuation:continuation,selectArticles},[],[],[]);
    expect(c.definitions.some(x=>x.name==="select_local_articles")).toBe(allowed);
    expect(await c.run("continue_local_articles",{})).toHaveProperty("error");
  }
  const catalog=createToolCatalog({
    settings,prompt,history:[],
    lookup:jest.fn().mockResolvedValue([]),propose:jest.fn(),
    articleContinuation:previous,selectArticles,
  },[],[],[]);
  expect(catalog.definitions.some(x=>x.name==="continue_local_articles")).toBe(true);
  expect(catalog.definitions.some(x=>x.name==="select_local_articles")).toBe(false);
  expect(await catalog.run("select_local_articles",request)).toEqual({error:"tool_not_allowed"});
  expect(selectArticles).not.toHaveBeenCalled();
  expect(await catalog.run("continue_local_articles",{topic:"другое"}))
    .toMatchObject({error:"invalid_article_tool_arguments"});
  const result=await catalog.run("continue_local_articles",{});
  expect(result).toMatchObject({outcome:"found",selection:{topic:"космос",dateMode:"published"}});
  expect(selectArticles).toHaveBeenCalledWith(expect.objectContaining({
    topic:"космос",queryTerms:["космос"],dateMode:"published",
    savedFrom:previous.savedFrom,savedBefore:previous.savedBefore,
    publicationFrom:"2026-10-31",publicationBefore:"2026-11-07",
  }),previous.nextCursor);
  expect(catalog.finish().articlePage).toMatchObject({
    kind:"saved_topic_links",topic:"космос",dateMode:"published",
    savedFrom:previous.savedFrom,savedBefore:previous.savedBefore,nextCursor:page.nextCursor,
  });
});

test("9T1: mixed LLM article themes cannot silently save an incorrect continuation",async()=>{
  const selectArticles=jest.fn().mockResolvedValue(page);
  const catalog=createToolCatalog({settings,prompt:"Две подборки",history:[],
    lookup:jest.fn().mockResolvedValue([]),propose:jest.fn(),selectArticles,
  },[],[],[]);
  await catalog.run("select_local_articles",request);
  await catalog.run("select_local_articles",{...request,topic:"космос"});
  expect(catalog.finish().articlePage).toBeUndefined();
});

test("9B: selected article handles contain only ID/version and deduplicate across model pages",async()=>{
  const {catalog,selectArticles}=harness();
  await catalog.run("select_local_articles",request);
  selectArticles.mockResolvedValueOnce({...page,hasMore:false,nextCursor:undefined,records:[
    {id:"note-1",version:3,title:"Повтор",section:"ИИ",createdAt:"2026-09-01T12:00:00.000Z"},
    {id:"note-2",version:1,title:"Новая",section:"ИИ",createdAt:"2026-08-30T12:00:00.000Z"},
  ]});
  await catalog.run("select_local_articles",{...request,beforeCreatedAt:"2026-09-01T12:00:00.000Z",beforeId:"note-1"});
  expect(catalog.finish().articlePage?.selected).toEqual([
    {id:"note-1",version:3},{id:"note-2",version:1},
  ]);
  expect(JSON.stringify(catalog.finish().articlePage?.selected)).not.toContain("Повтор");
});

test("a catalogue page proves metadata only, note reads account for gaps by version",async()=>{
  const handle={id:"travel",version:2};
  const list=jest.fn().mockResolvedValue({scope:"standard_active_notes",records:[handle],
    hasMore:false,metadataCoverage:"complete_for_filter",contentIncluded:false});
  const body="Проезд 120 ₽. Запись об отмене. Чек 41.";
  const read=async(id:string,revision:number,offset=0,budget=4000)=>({
    id,revision,title:"Билеты",content:body.slice(offset,offset+budget),offset,totalChars:body.length,
    evidence:{recordId:id,recordVersion:revision,startChar:offset,endChar:Math.min(body.length,offset+budget),coverage:"excerpt"},
    nextOffset:offset+budget,hasMore:offset+budget<body.length});
  const catalog=createToolCatalog({settings,prompt:"Проверь все расходы",history:[],
    lookup:jest.fn(),propose:jest.fn(),list,read},[],[],[]);
  const call=(offset:number,budget:number)=>catalog.run("read_local_note",{...handle,offset,budget});
  const args={query:"Билеты",collectionId:null,limit:10,beforeId:null,beforeUpdatedAt:null};
  expect(await catalog.run("list_local_notes",args)).toMatchObject({contentIncluded:false,metadataCoverage:"complete_for_filter"});
  expect(await call(20,40)).toMatchObject({hasMore:false,readCoverage:"partial_saved_note"});
  expect(await call(0,20)).toMatchObject({readCoverage:"complete_saved_note_text"});
  expect(await catalog.run("list_local_notes",{...args,query:"Чеки",beforeId:"travel",beforeUpdatedAt:"2026-04-04T00:00:00Z"}))
    .toMatchObject({error:"invalid_catalog_cursor"});
  expect(list).toHaveBeenCalledTimes(1);
});

test("GAP-2: no fabricated article cursor, repeated page or stale handle may advance",async()=>{
  for(const mode of ["fabricated","repeat","changed","other filter"]){
    const {catalog,selectArticles}=harness();
    await catalog.run("select_local_articles",request);
    const cursor={...request,...page.nextCursor};
    if(mode==="fabricated")cursor.beforeId="note-2";
    if(mode==="other filter")cursor.topic="машины";
    if(mode==="changed")selectArticles.mockResolvedValueOnce({...page,records:[{...page.records[0],version:99}]});
    expect(await catalog.run("select_local_articles",cursor)).toHaveProperty("error");
    expect(selectArticles).toHaveBeenCalledTimes(mode==="fabricated"||mode==="other filter"?1:2);
    expect(catalog.finish().articlePage?.selected).toEqual([{id:"note-1",version:3}]);
  }
});

test("GAP-2: a second catalogue page cannot silently repeat a row or change its version",async()=>{
  const cursor={beforeUpdatedAt:"2026-03-01T12:00:00.000Z",beforeId:"a"};
  const first={scope:"standard_active_notes",records:[{id:"a",version:1}],hasMore:true,
    nextCursor:cursor,contentIncluded:false};
  for(const version of [1,2]){
    const list=jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({
      ...first,hasMore:false,records:[{id:"a",version}],nextCursor:undefined});
    const catalog=createToolCatalog({settings,prompt:"Покажи список",history:[],lookup:jest.fn(),propose:jest.fn(),list},[],[],[]);
    expect(await catalog.run("list_local_notes",{})).toHaveProperty("records");
    expect(await catalog.run("list_local_notes",cursor)).toHaveProperty("error");
    expect(await catalog.run("list_local_notes",cursor)).toHaveProperty("error");
    expect(list).toHaveBeenCalledTimes(2);
  }
});

test("alternative phrases and review window bind both the visible page and its continuation",async()=>{
  const cursor={beforeUpdatedAt:"2026-03-01T12:00:00.000Z",beforeId:"a"};
  const list=jest.fn().mockResolvedValue({scope:"standard_active_notes",records:[{id:"a",version:1}],
    hasMore:true,nextCursor:cursor,contentIncluded:false});
  const read=jest.fn(),count=jest.fn();
  const c=createToolCatalog({settings,prompt:"Сравни события",history:[],lookup:jest.fn(),propose:jest.fn(),
    read,list,count,verifyNotes:jest.fn()},[],[],[]);
  const queryTerms=["проект","счёт"],when={periodFrom:"2026-01-01",periodBefore:"2027-01-01"};
  for(const bad of [{queryTerms:[]},{queryTerms:["ab",null]},{queryTerms:["  "]},{queryTerms:Array(13).fill("abc")},
    {queryTerms,query:"счёт"},{queryTerms,knownBefore:"2026-01-01"}]){
    for(const name of ["count_local_notes","list_local_notes"])
      expect(await c.run(name,bad)).toHaveProperty("error");
  }
  for(const bad of [when,{queryTerms,...when,periodBefore:"2026-01-01"},{queryTerms,...when,
    savedFrom:"2025-01-01",savedBefore:"2026-01-01"}])expect(await c.run("list_local_notes",bad)).toHaveProperty("error");
  expect(count).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(await c.run("list_local_notes",{queryTerms})).toMatchObject({hasMore:true,contentIncluded:false});
  for(const changed of [{queryTerms,...when},{queryTerms:["акт"]}]){
    expect(await c.run("list_local_notes",{...cursor,...changed})).toHaveProperty("error","invalid_catalog_cursor");
  }
  expect(list).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});
