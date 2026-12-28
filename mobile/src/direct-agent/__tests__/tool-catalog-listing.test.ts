import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentSettings } from "../settings";

const settings: DirectAgentSettings = {
  provider: "openai-compatible", baseUrl: "https://model.example/v1", model: "test-model",
  apiKey: "test", webSearchKey: "", 
};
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
    lookup:jest.fn(),propose:jest.fn(),list,read},[]);
  const call=(offset:number,budget:number)=>catalog.run("read_local_note",{...handle,offset,budget});
  const args={query:"Билеты",collectionId:null,limit:10,beforeId:null,beforeUpdatedAt:null};
  expect(await catalog.run("list_local_notes",args)).toMatchObject({contentIncluded:false,metadataCoverage:"complete_for_filter"});
  expect(await call(20,40)).toMatchObject({hasMore:false,readCoverage:"partial_saved_note"});
  expect(await call(0,20)).toMatchObject({readCoverage:"complete_saved_note_text"});
  expect(await catalog.run("list_local_notes",{...args,query:"Чеки",beforeId:"travel",beforeUpdatedAt:"2026-04-04T00:00:00Z"}))
    .toMatchObject({error:"invalid_catalog_cursor"});
  expect(list).toHaveBeenCalledTimes(1);
});

test("GAP-2: a second catalogue page cannot silently repeat a row or change its version",async()=>{
  const cursor={beforeUpdatedAt:"2026-03-01T12:00:00.000Z",beforeId:"a"};
  const first={scope:"standard_active_notes",records:[{id:"a",version:1}],hasMore:true,
    nextCursor:cursor,contentIncluded:false};
  for(const version of [1,2]){
    const list=jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({
      ...first,hasMore:false,records:[{id:"a",version}],nextCursor:undefined});
    const catalog=createToolCatalog({settings,prompt:"Покажи список",history:[],lookup:jest.fn(),propose:jest.fn(),list},[]);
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
    read,list,count,verifyNotes:jest.fn()},[]);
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

const saved = {savedFrom:"2026-12-14",savedBefore:"2026-12-21"};
const articles = Array.from({length:3},(_,i)=>({id:"article-"+i,version:1,title:"Статья "+i,createdAt:`2026-12-${20-i}T09:00:00.000Z`}));
const bodies = ["Орион быстрее Веги","Орион медленнее Веги","https://example.test/link"];
function library() {
  const list=jest.fn(async(o:any)=>{
    const from=o.beforeId ? articles.findIndex(n=>n.id===o.beforeId)+1 : 0;
    const records=articles.slice(from,from+(o.limit??50)),hasMore=from+records.length<articles.length;
    const last=records.at(-1)!;
    return {scope:"standard_active_notes",records,hasMore,contentIncluded:false,metadataCoverage:"complete_for_filter",
      ...(hasMore?{nextCursor:{beforeCreatedAt:last.createdAt,beforeId:last.id}}:{})};
  });
  const read=jest.fn(async(id:string,revision:number,offset=0,budget=6000)=>{
    const body=bodies[Number(id.at(-1))],content=body.slice(offset,offset+budget),end=offset+content.length;
    return {id,revision,title:"Статья "+id.at(-1),content,offset,totalChars:body.length,hasMore:end<body.length,
      ...(end<body.length?{nextOffset:end}:{}),
      evidence:{recordId:id,recordVersion:revision,startChar:offset,endChar:end,
        coverage:!offset && end===body.length?"complete":"excerpt"}};
  });
  const turn=(prompt:string,history:any[]=[])=>createToolCatalog({settings,prompt,history,lookup:jest.fn(),propose:jest.fn(),
    list,read,count:jest.fn(),verifyNotes:jest.fn()} as any,[]);
  return {list,read,turn};
}

test("saved articles use the ordinary list and reader across «покажи ещё» and a summary",async()=>{
  const {list,turn}=library();
  const filter={queryTerms:["Орион"],linksOnly:true,...saved};
  const first=turn("Покажи статьи про Орион, сохранённые за неделю");
  const page=await first.run("list_local_notes",{...filter,limit:2,query:null,readPage:false});
  // The next turn learns the conditions and the position, never ids or text.
  expect(first.finish().listing).toEqual({conditions:filter,received:2,hasMore:true});
  expect(page).toMatchObject({hasMore:true,contentIncluded:false});
  expect(list.mock.calls[0][0]).toMatchObject({linkedOnly:true,sortBySaved:true,queryTerms:["Орион"]});
  // A new turn repeats the filter from the dialogue. An old cursor alone is not accepted.
  const more=turn("Покажи ещё");
  expect(await more.run("list_local_notes",{...filter,limit:2,...page.nextCursor as object})).toHaveProperty("error","invalid_catalog_cursor");
  const again=await more.run("list_local_notes",{...filter,limit:2});
  const rest=await more.run("list_local_notes",{...filter,limit:2,...again.nextCursor as object});
  expect((rest.records as any[]).map(n=>n.id)).toEqual(["article-2"]);
  expect(more.finish().listing).toEqual({conditions:filter,received:3,hasMore:false});
  const digest=turn("Сделай выжимку из них");
  const read=await digest.run("list_local_notes",{...filter,readPage:true});
  expect(read).toMatchObject({contentIncluded:true,review:{readTextCount:2,linkOnlyCount:1}});
  const text=digest.finalReply("Источники расходятся. Быстрее [[N1:0-18]], медленнее [[N2:0-20]].")!;
  expect(text).toContain("[[S1:0-18]]");
  expect(digest.finish().articleReadReport).toMatchObject({kind:"cited_note_reads",
    entries:[{id:"article-0",status:"complete_saved_note_text"},{id:"article-1",status:"complete_saved_note_text"}]});
  // An address without text cannot support a statement.
  expect(digest.finalReply("Вывод [[N3:0-10]].")).toBe("Вывод 〔источник не проверен〕.");
  expect(digest.finish().articleReadReport).toBeUndefined();
});

test("a links filter combines with dates, reads text only within bounds and rejects a knowledge window",async()=>{
  const {list,turn}=library();
  const c=turn("Что я сохранил за неделю?");
  expect(await c.run("list_local_notes",{linksOnly:true,readPage:true,...saved})).toHaveProperty("contentIncluded",true);
  expect(await c.run("list_local_notes",{linksOnly:true})).toHaveProperty("records");
  expect(list.mock.calls.at(-1)![0]).toEqual({linkedOnly:true,sortBySaved:true});
  const calls=list.mock.calls.length;
  for(const bad of [{linksOnly:true,readPage:true},{linksOnly:"да"},{linksOnly:true,knownBefore:"2026-12-01"}])
    expect(await c.run("list_local_notes",bad)).toHaveProperty("error","invalid_catalog_arguments");
  expect(list).toHaveBeenCalledTimes(calls);
});

test("a rejected list names one cause, unused fields do not reject it, and phrases stay out of the log",async()=>{
  const list=jest.fn().mockResolvedValue({scope:"standard_active_notes",records:[],hasMore:false,
    metadataCoverage:"complete_for_filter",contentIncluded:false});
  const count=jest.fn().mockResolvedValue({count:0,scope:"standard_active_notes"}),diagnostic=jest.fn();
  const c=createToolCatalog({settings,prompt:"Покажи",history:[],lookup:jest.fn(),propose:jest.fn(),
    list,count,read:jest.fn(),verifyNotes:jest.fn(),diagnostic},[]);
  const day={savedFrom:"2026-12-01",savedBefore:"2026-12-08"};
  for(const [args,reason] of [
    [{topic:"СЕКРЕТ"},"unknown_field"],
    [{query:"СЕКРЕТ",queryTerms:["СЕКРЕТ"]},"query_or_terms"],
    [{queryTerms:["Я"]},"query_or_terms"],
    [{linksOnly:"да"},"flag_type"],[{readPage:"да"},"flag_type"],
    [{includeDescendants:true,collectionId:""},"section_missing"],
    [{linksOnly:true,knownBefore:"2026-12-01"},"links_with_known"],
    [{...day,knownBefore:"2026-12-01"},"one_date_filter"],
    [{savedFrom:"2026-12-01"},"date_range"],[{savedFrom:day.savedBefore,savedBefore:day.savedFrom},"date_range"],
    [{query:"СЕКРЕТ",periodFrom:"2026-12-01"},"date_range"],
    [{query:"СЕКРЕТ",limit:51},"limit_range"],
    [{readPage:true},"text_needs_filter"],
    [{readPage:true,knownBefore:"2026-12-01"},"text_with_known"],
    [{...day,query:"СЕКРЕТ",periodFrom:"2026-12-01",periodBefore:"2026-12-08"},"review_conflict"],
  ] as const)expect(await c.run("list_local_notes",args))
    .toMatchObject({error:"invalid_catalog_arguments",reason,hint:expect.any(String)});
  expect(await c.run("list_local_notes",{query:"СЕКРЕТ",beforeId:"x",beforeUpdatedAt:"y"}))
    .toMatchObject({error:"invalid_catalog_cursor",reason:"cursor"});
  expect(list).not.toHaveBeenCalled();
  expect(await c.run("count_local_notes",{savedFrom:"2026-12-01"})).toMatchObject({reason:"date_range"});
  expect(diagnostic.mock.calls.filter(([e])=>e==="tool.outcome_verified").every(([,d])=>typeof d.reason==="string")).toBe(true);
  // The third argument is written only when the owner has allowed content in diagnostics.
  expect(JSON.stringify(diagnostic.mock.calls.map(([event,data])=>[event,data]))).not.toContain("СЕКРЕТ");
  // Unused fields as "" or null mean "no filter".
  const unused={query:"",queryTerms:null,collectionId:"",includeDescendants:null,knownBefore:"",savedFrom:"",savedBefore:null,
    publicationFrom:"",publicationBefore:"",linksOnly:null,unknownPublicationOnly:null};
  expect(await c.run("list_local_notes",{...unused,periodFrom:"",periodBefore:"",readPage:null,limit:null,
    beforeId:"",beforeUpdatedAt:"",beforeCreatedAt:""})).toHaveProperty("records");
  expect(list).toHaveBeenLastCalledWith({},undefined);
  expect(await c.run("count_local_notes",unused)).toHaveProperty("count",0);
  expect(count).toHaveBeenLastCalledWith({});
});
