import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentSettings } from "../settings";

const settings: DirectAgentSettings={
  provider:"openai",baseUrl:"https://api.openai.com/v1",
  model:"test-model",apiKey:"test",webSearchKey:"",allowWeb:false,
};

test("read_local_note can read a long note beyond prefetch and records the actual source first",async()=>{
  const initial=Array.from({length:8},(_,i)=>({
    id:"prefetch-"+i,title:"Found "+i,via:"search" as const,
  }));
  const read=jest.fn().mockImplementation(async(id:string,version:number,offset=0,budget=4000)=>({
    id,revision:version,title:"Long evidence",content:"A".repeat(Math.min(6000,budget)),
    offset,totalChars:52_000,hasMore:true,nextOffset:offset+Math.min(6000,budget),
    evidence:{recordId:id,recordVersion:version,startChar:offset,
      endChar:offset+Math.min(6000,budget),coverage:"excerpt",originalPage:null,originalTime:null},
  }));
  const catalog=createToolCatalog({settings,prompt:"Разбери позднюю часть записи",
    history:[],lookup:jest.fn().mockResolvedValue([]),propose:jest.fn(),read,
  },[],[],initial);
  const first=await catalog.run("read_local_note",{
    id:"deep",version:7,offset:30_000,budget:6000,
  });
  expect(first).toMatchObject({outcome:"read",offset:30_000,hasMore:true,nextOffset:36_000});
  expect(read).toHaveBeenCalledWith("deep",7,30_000,6000);
  expect(catalog.memory()[0]).toEqual({id:"deep",version:7,title:"Long evidence",via:"assistant",range:{startChar:30000,endChar:36000}});
  expect(await catalog.run("read_local_note",{
    id:"deep",version:7,offset:36_000,budget:6001,
  })).toMatchObject({error:"invalid_memory_read_request"});
  expect(read).toHaveBeenCalledTimes(1);
});

test("stale/mismatched read response cannot be claimed as a used note",async()=>{
  const catalog=createToolCatalog({settings,prompt:"Найди источник",history:[],
    lookup:jest.fn().mockResolvedValue([]),propose:jest.fn(),
    read:jest.fn().mockResolvedValue({id:"another",revision:7,title:"Incorrect",
      content:"Wrong text",hasMore:false}),
  },[],[],[]);
  await catalog.run("read_local_note",{id:"expected",version:7,offset:0,budget:4000});
  expect(catalog.memory()).toEqual([]);
});

const picked={attachmentId:"doc",extractionId:"run",segmentId:"s",sourceVersion:"a".repeat(64)};
const coordinates={...picked,recordId:"n",recordVersion:2,location:{kind:"page",page:3},
  sourceCheck:"part_manifest_revision",locationConfidence:"producer_reported",status:"partial",coverage:"partial"};
const sourceArgs={id:"n",version:2,attachmentId:"doc",extractionId:"run",segmentId:"s",offset:1,budget:3};
function segments(patch:Record<string,unknown>={}) {
  const readSource=jest.fn().mockResolvedValue({...coordinates,offset:1,content:"ABC",
    totalChars:6,hasMore:true,nextOffset:4,...patch});
  const listSources=jest.fn().mockResolvedValue({metadataOnly:true,scope:"standard_active_notes",
    recordId:"n",recordVersion:2,segments:[{...coordinates,preview:"first"}]});
  const catalog=createToolCatalog({settings,prompt:"Проверь документ",history:[],lookup:jest.fn(),
    propose:jest.fn(),readSource,listSources,verifyNotes:jest.fn().mockResolvedValue(undefined)},[],[],[]);
  return {catalog,readSource};
}

test("segment coordinates cannot be guessed, spliced or truncated",async()=>{
  const {catalog,readSource}=segments();
  expect(await catalog.run("read_local_source_segment",sourceArgs)).toHaveProperty("error");
  await catalog.run("list_local_sources",{id:"n",version:2});
  for(const delta of [{version:1},{id:"other"},{attachmentId:"doc2"},{extractionId:"new"},
    {segmentId:"s2"},{id:"n".padEnd(130," ")}]){
    expect(await catalog.run("read_local_source_segment",{...sourceArgs,...delta})).toHaveProperty("error");
  }
  expect(readSource).not.toHaveBeenCalled();
  expect(catalog.memory()).toEqual([]);
});

test.each([{recordId:"another"},{recordVersion:3},{attachmentId:"b"},{extractionId:"r"},
  {segmentId:"other"},{sourceVersion:"b".repeat(64)},{offset:0},{totalChars:3},
  {hasMore:false},{nextOffset:6},{content:"ABCD"},{sourceCheck:"unchecked"},
  {location:{kind:"page",page:-1}},{location:{kind:"time",startMs:150,endMs:90}}])(
  "a mismatched source read cannot authorize a fragment %#",async patch=>{
    const {catalog}=segments(patch);
    await catalog.run("list_local_sources",{id:"n",version:2});
    const result=await catalog.run("read_local_source_segment",sourceArgs);
    expect(result).toHaveProperty("error");
    expect(result).not.toHaveProperty("content");
    expect(catalog.memory()).toEqual([]);
  });

test("only coordinates of the read segment survive chat reload and malformed ones fail closed",async()=>{
  const {catalog}=segments();
  await catalog.run("list_local_sources",{id:"n",version:2});
  expect(await catalog.run("read_local_source_segment",sourceArgs)).toMatchObject({outcome:"read",content:"ABC"});
  const ref={id:"n",version:2,segment:picked};
  const link={...ref,range:{startChar:1,endChar:4}};
  expect(catalog.memory()).toMatchObject([link]);
  const {parseConversation}=require("../conversations");
  const persisted=(segment:object)=>parseConversation(JSON.stringify({id:"c",createdAt:"now",updatedAt:"now",
    rows:[{id:"r",role:"assistant",text:"Итог",...catalog.finish(),
      memory:catalog.memory().map(m=>({...m,segment})),
      noteSources:catalog.finish().noteSources?.map(n=>({...n,segment}))}]})).rows[0];
  const row=persisted({...picked,privateText:"PRIVATE"});
  expect(row.memory).toMatchObject([link]);
  expect(row.noteSources).toEqual([ref]);
  expect(JSON.stringify(row)).not.toMatch(/PRIVATE|ABC|first/);
  const damaged=persisted({...picked,sourceVersion:"bad"});
  expect(damaged.noteSources).toEqual([]);
  expect(damaged).not.toHaveProperty("memory");
});

test("search can supply two disjoint pieces of the same original without merging their ranges",async()=>{
  const readSource=jest.fn().mockImplementation(async(_id,_v,_a,_r,_s,offset)=>({
    ...coordinates,offset,content:"АБ",totalChars:6,hasMore:offset<4,...(offset<4?{nextOffset:offset+2}:{})}));
  const searchSources=jest.fn().mockResolvedValue({scope:"standard_active_notes",matchMode:"exact_fts_phrase",
    segments:[{...coordinates,preview:"first"}]});
  const catalog=createToolCatalog({settings,prompt:"Проверь документ",history:[],lookup:jest.fn(),
    propose:jest.fn(),readSource,searchSources,verifyNotes:jest.fn().mockResolvedValue(undefined)},[],[],[]);
  await catalog.run("search_local_source_segments",{query:"first"});
  for(const offset of [0,4])expect(await catalog.run("read_local_source_segment",
    {...sourceArgs,offset,budget:2})).toMatchObject({outcome:"read"});
  expect(catalog.memory().map(link=>link.range)).toEqual([{startChar:4,endChar:6},{startChar:0,endChar:2}]);
  expect(catalog.finish().noteSources).toEqual([{id:"n",version:2,segment:picked}]);
});

test("GAP-1: event window checks literal dates in the verified passage, never its creation time",async()=>{
  const content="08.03.2026 уточнение за 2026-03-05. Сумма 42. Ошибка 31.02.2026.";
  const read=jest.fn().mockResolvedValue({id:"n",revision:2,offset:0,content,totalChars:content.length,
    title:"Тариф",noteCreatedAt:"2026-03-05T00:00:00.000Z",hasMore:false,
    evidence:{recordId:"n",recordVersion:2,startChar:0,endChar:content.length,coverage:"complete"}});
  const catalog=createToolCatalog({settings,prompt:"Уточни оплату",history:[],lookup:jest.fn(),propose:jest.fn(),read},[],[],[]);
  const args={id:"n",version:2,periodFrom:"2026-03-05",periodBefore:"2026-03-06"};
  for(const periodBefore of [null,"2026-03-04","2026-02-31",7]){
    expect(await catalog.run("read_local_note",{...args,periodBefore})).toHaveProperty("error");
  }
  expect(read).not.toHaveBeenCalled();
  const result=await catalog.run("read_local_note",args);
  expect(result).toMatchObject({content,calendar:{scope:"date_mentions_only",
    mentions:[{day:"2026-03-08",startChar:0,endChar:10,inWindow:false},
      {day:"2026-03-05",startChar:content.indexOf("2026-03"),endChar:content.indexOf("2026-03")+10,inWindow:true}],
    invalid:true}});
  expect(await catalog.run("read_local_note",{id:"n",version:2})).not.toHaveProperty("calendar");
});
