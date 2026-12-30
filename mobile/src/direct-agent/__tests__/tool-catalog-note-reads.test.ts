import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentSettings } from "../settings";

const settings: DirectAgentSettings={
  provider:"openai-compatible",baseUrl:"https://model.example/v1",
  model:"test-model",apiKey:"test",webSearchKey:"",
};

test.each([
  "Я ошибся. Исправь и запомни правильное время.",
  "Я ошибся, занятия Алисы начинаются в 19 часов. Исправь.",
  "Я неправильно указал время репетиций Алисы. Они начинаются в 17 часов. Исправь.",
  "Я ошиблась, показание было 280. Поправь, пожалуйста. Когда делали ТО?",
  "Я ошибся. Исправь ошибку и запомни правильное время.",
  "В заметке замени понедельник на вторник.",
])("X005: words about edits never select or perform a write: %s",async prompt=>{
  const propose=jest.fn().mockReturnValue("new-draft");
  const catalog=createToolCatalog({settings,prompt,history:[],lookup:jest.fn(),propose},[]);
  expect(catalog.definitions.map(d=>d.name)).toContain("draft_memory_fact");
  expect(propose).not.toHaveBeenCalled();
  expect(catalog.finalReply("Цена не изменилась, 700 ₽ в месяц.")).toBe("Цена не изменилась, 700 ₽ в месяц.");
  expect(catalog.finalReply("Я исправил запись. Тренер изменил цену до 700 ₽.")).toContain("Тренер изменил цену до 700 ₽.");
  expect(catalog.finalReply("Я исправил запись.")).toBe("Я исправил запись.");
  for(const name of ["draft_memory_fact","draft_local_note"]){
    expect(await catalog.run(name,{title:"Новое",body:"Текст"}))
      .toMatchObject({outcome:"pending_confirmation",saved:false});
  }
  expect(propose).toHaveBeenCalledTimes(1);
  expect(catalog.finish().correctionProposals?.[0]).toBeUndefined();
});

test.each(["Исправь, пожалуйста, опечатки и создай новую заметку", "Сохрани цитату «Я ошибся. Исправь.»"])(
  "X005: independent creation stays available: %s",prompt=>{
    const catalog=createToolCatalog({settings,prompt,history:[],lookup:jest.fn(),propose:jest.fn()},[]);
    expect(catalog.definitions.map(d=>d.name)).toContain("draft_memory_fact");
  });

test("read_local_note can read a long note beyond the search page and records the actual source first",async()=>{
  const initial=Array.from({length:8},(_,i)=>({
    id:"found-"+i,title:"Found "+i,body:"Начало записи",
  }));
  const read=jest.fn().mockImplementation(async(id:string,version:number,offset=0,budget=4000)=>({
    id,revision:version,title:"Long evidence",content:"A".repeat(Math.min(6000,budget)),
    offset,totalChars:52_000,hasMore:true,nextOffset:offset+Math.min(6000,budget),
    evidence:{recordId:id,recordVersion:version,startChar:offset,
      endChar:offset+Math.min(6000,budget),coverage:"excerpt",originalPage:null,originalTime:null},
  }));
  const catalog=createToolCatalog({settings,prompt:"Разбери позднюю часть записи",
    history:[],lookup:jest.fn().mockResolvedValue(initial),propose:jest.fn(),read,
  },[]);
  await catalog.run("search_local_notes",{query:"запись"});
  const first=await catalog.run("read_local_note",{
    id:"deep",version:7,offset:30_000,budget:6000,
  });
  expect(first).toMatchObject({outcome:"read",offset:30_000,hasMore:true,nextOffset:36_000});
  expect(read).toHaveBeenCalledWith("deep",7,30_000,6000);
  expect(catalog.memory()).toEqual([]);
  expect(first.linkAs).toBe("[[M9]]");
  catalog.finalReply("В конце есть ответ. [[M9]]");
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
  },[]);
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
    propose:jest.fn(),readSource,listSources,verifyNotes:jest.fn().mockResolvedValue(undefined)},[]);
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
  catalog.finalReply("В приложении. [[M1]]");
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
    propose:jest.fn(),readSource,searchSources,verifyNotes:jest.fn().mockResolvedValue(undefined)},[]);
  await catalog.run("search_local_source_segments",{query:"first"});
  for(const offset of [0,4])expect(await catalog.run("read_local_source_segment",
    {...sourceArgs,offset,budget:2})).toMatchObject({outcome:"read"});
  catalog.finalReply("Второй и первый фрагменты. [[M2]][[M1]]");
  expect(catalog.memory().map(link=>link.range)).toEqual([{startChar:4,endChar:6},{startChar:0,endChar:2}]);
  expect(catalog.finish().noteSources).toEqual([{id:"n",version:2,segment:picked}]);
});

test("GAP-1: event window checks literal dates in the verified passage, never its creation time",async()=>{
  const content="08.03.2026 уточнение за 2026-03-05. Сумма 42. Ошибка 31.02.2026.";
  const read=jest.fn().mockResolvedValue({id:"n",revision:2,offset:0,content,totalChars:content.length,
    title:"Тариф",noteCreatedAt:"2026-03-05T00:00:00.000Z",hasMore:false,
    evidence:{recordId:"n",recordVersion:2,startChar:0,endChar:content.length,coverage:"complete"}});
  const catalog=createToolCatalog({settings,prompt:"Уточни оплату",history:[],lookup:jest.fn(),propose:jest.fn(),read},[]);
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

test("GAP-1: bounded note batches accept only current handles and preserve each actual read",async()=>{
  const keys=Array.from({length:7},(_,i)=>({id:"ref"+i,version:i+1}));
  const read=jest.fn().mockImplementation(async(id:string,v:number)=>{
    if(id==="ref1")throw new Error("stale_memory_version");
    const content="План на 2025-03-04.";
    return {id,revision:v,title:"Работы",content,offset:0,totalChars:content.length,hasMore:false,
      evidence:{recordId:id,recordVersion:v,startChar:0,endChar:content.length,coverage:"complete"}};
  });
  const catalog=createToolCatalog({settings,prompt:"Проверь подборку",history:[],
    lookup:jest.fn(),read,propose:jest.fn(),
    list:jest.fn().mockResolvedValue({scope:"standard_active_notes",records:keys,hasMore:false,contentIncluded:false}),
  },[]);
  const args={...keys[0],offset:0,budget:400,additional:keys.slice(1,3),
    periodFrom:"2025-03-01",periodBefore:"2025-04-01"};
  expect(await catalog.run("read_local_note",args)).toHaveProperty("error");
  await catalog.run("list_local_notes",{});
  for(const patch of [{additional:[keys[0]]},{additional:[keys[2],keys[2]]},{additional:keys.slice(1)},
    {additional:[{id:"invented",version:1}]},{additional:[{...keys[3],version:99}]},
    {additional:[{...keys[1],offset:3}]},{additional:"ref3"},{offset:4},{budget:2201},
    {additional:keys.slice(1,6),budget:1001},{id:" ref0 "},{additional:[]},{additional:[null]}]){
    expect(await catalog.run("read_local_note",{...args,...patch})).toHaveProperty("error");
  }
  // Too much text at once: the refusal names the allowed volume.
  for(const [patch,allowed] of [[{budget:4000},"budget до 2000"],[{additional:keys.slice(1,6),budget:1500},"budget до 1000"]] as const)
    expect((await catalog.run("read_local_note",{...args,...patch})).hint).toContain(allowed);
  expect(read).not.toHaveBeenCalled();
  expect(await catalog.run("read_local_note",args)).toMatchObject({
    outcome:"read",checked:3,readTextCount:2,unavailableCount:1,
    entries:[{id:"ref0",status:"complete_saved_note_text",calendar:{mentions:[{inWindow:true}]}},
      {id:"ref1",status:"not_available_or_stale"},{id:"ref2",version:3,selectedIndex:2}]});
  expect(read.mock.calls).toEqual(keys.slice(0,3).map(k=>[k.id,k.version,0,400]));
  catalog.finalReply("Две записи. [[M1]][[M2]]");
  expect(catalog.memory().map(n=>n.id).sort()).toEqual(["ref0","ref2"]);
  read.mockClear().mockRejectedValue(new Error("memory_read_not_available"));
  expect(await catalog.run("read_local_note",{...args,additional:keys.slice(1,6),budget:null}))
    .toMatchObject({outcome:"empty",checked:6,unavailableCount:6,readTextCount:0});
  expect(read.mock.calls).toEqual(keys.slice(0,6).map(k=>[k.id,k.version,0,1000]));
  expect(catalog.memory()).toEqual([]);
});

test("GAP-1: cancellation inside the batch stops the remaining readers",async()=>{
  const control=new AbortController();
  const keys=[{id:"x",version:1},{id:"y",version:1}];
  const read=jest.fn().mockImplementation(async()=>{control.abort();return {};});
  const cat=createToolCatalog({settings,prompt:"Сравни",signal:control.signal,history:[],
    lookup:jest.fn(async()=>keys.map(n=>({...n,title:"План",body:"Описание"}))),propose:jest.fn(),read},[]);
  await cat.run("search_local_notes",{query:"план"});
  const run=cat.run("read_local_note",{...keys[0],budget:100,additional:[keys[1]]});
  await expect(run).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
  expect(cat.memory()).toEqual([]);
});

test.each([false,true])("X008: a list in a different visible order excludes its own second, then stays fixed in a table (%s)",async reversed=>{
  const refs=Array.from({length:10},(_,i)=>({id:"plot-"+(i+1),version:1}));
  const lines=refs.map((_,i)=>({text:"Работа "+(i+1),n:i+1}));
  if(reversed)[lines[0],lines[1]]=[lines[1],lines[0]];
  const dropped=lines[1],remain=lines.filter(x=>x!==dropped);
  const initial=lines.map((l,i)=>(i+1)+". "+l.text+" [[S"+l.n+":0-4]]").join("\n");
  const articleReadReport={kind:"cited_note_reads" as const,selectedCount:10,
    entries:refs.map((n,i)=>({...n,selectedIndex:i,status:"complete_saved_note_text" as const,
      verifiedChars:4,totalChars:4,ranges:[{startChar:0,endChar:4}]}))};
  const propose=jest.fn(),lookup=jest.fn(),verifyNotes=jest.fn().mockResolvedValue(undefined);
  const read=jest.fn().mockImplementation(async(id,version)=>({id,revision:version,title:"Контроль",
    content:"тест",offset:0,totalChars:4,hasMore:false,evidence:{recordId:id,recordVersion:version,
      startChar:0,endChar:4,coverage:"complete"}}));
  const run=async(content:string,report:typeof articleReadReport|undefined,exclude:number[])=>{
    const row={role:"assistant" as const,content,articleReadReport:report,noteSources:refs};
    const catalog=createToolCatalog({settings,prompt:exclude.length?"Убери вторую строку":"Теперь таблицей",
      history:[row],read,propose,lookup,verifyNotes},[]);
    const args={id:null,version:null,offset:null,budget:null,additional:null,periodFrom:null,periodBefore:null,
      shown:{exclude,format:exclude.length?"numbered":"table"}};
    const result=await catalog.run("read_local_note",args);
    expect(result).toMatchObject({outcome:"read",selectedCount:9});
    expect(JSON.stringify(result)).not.toContain("Работа");
    expect(await catalog.run("search_local_notes",{query:"Другие"})).toHaveProperty("error");
    const text=catalog.finalReply("Сохранил десять строк и старый список.")!;
    expect(text).not.toContain("Сохранил");
    expect(text).not.toContain(dropped.text+" [[");
    const saved=catalog.finish();
    expect(saved.articleReadReport?.entries.map(e=>e.id)).toEqual(remain.map(l=>"plot-"+l.n));
    return {text,report:saved.articleReadReport};
  };
  const page=await run(initial,articleReadReport,[2]);
  expect(page.text.split("\n").filter(l=>l.match(/^\d+\./))).toHaveLength(9);
  const table=await run(page.text,page.report as typeof articleReadReport,[]);
  expect(table.text.split("\n").filter(l=>l.startsWith("|") && l.includes("[[S"))).toHaveLength(9);
  expect(read).toHaveBeenCalledTimes(18);
  expect(propose).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(verifyNotes).toHaveBeenCalled();
  expect(initial).toContain(dropped.text+" [[");
});

test("GAP-2: no fallback to another list, guessed position, stale version or old permission",async()=>{
  const ref={id:"source",version:4};
  const report={kind:"cited_note_reads" as const,selectedCount:1,
    entries:[{...ref,selectedIndex:0,status:"complete_saved_note_text" as const,
      verifiedChars:8,totalChars:8,ranges:[{startChar:0,endChar:8}]}]};
  const content="1. Январь [[S1:0-4]]\n2. Март [[S1:4-8]]";
  for(const [text,exclude] of [[content,[1,1]],[content,[1,2]],[content,[3]],[content,[0]],
    [content,[0.5]],[content,["1"]],[content+"\nДругой список\n"+content,[]],
    [content+"\n3. Без ссылки",[]],[content.replace("4-8","4-9"),[]],
    [content.replace("2.","1."),[]],[content.replace("4-8","0-4"),[]],
    [content.replace("2.","  2."),[]],["Только пересказ",[]]] as const){
    const read=jest.fn(),propose=jest.fn();
    const cat=createToolCatalog({settings,prompt:"Убери вторую",lookup:jest.fn(),read,propose,
      verifyNotes:jest.fn(),history:[{role:"assistant",content:text,noteSources:[ref],articleReadReport:report}]},[]);
    expect(await cat.run("read_local_note",{shown:{format:"numbered",exclude}})).toHaveProperty("error");
    expect(cat.finalReply("Удалено")).toContain("Уточните");
    expect(read).not.toHaveBeenCalled();
    expect(propose).not.toHaveBeenCalled();
    expect(cat.finish().articleReadReport).toBeUndefined();
  }
  for(const kind of ["stale","revoked","cancel"]){
    const abort=new AbortController();
    const verifyNotes=jest.fn().mockResolvedValue(undefined);
    const read=jest.fn().mockImplementation(async()=>{
      if(kind==="cancel")abort.abort();
      if(kind==="stale")throw new Error("stale_memory_version");
      verifyNotes.mockRejectedValue(new Error("locked"));
      return {id:ref.id,revision:4,title:"t",content:"test",offset:0,totalChars:8,hasMore:true,nextOffset:4,
        evidence:{recordId:ref.id,recordVersion:4,startChar:0,endChar:4,coverage:"excerpt"}};
    });
    const cat=createToolCatalog({settings,prompt:"Первую оставь",signal:abort.signal,lookup:jest.fn(),read,propose:jest.fn(),
      verifyNotes,history:[{role:"assistant",content,noteSources:[ref],articleReadReport:report}]},[]);
    const run=cat.run("read_local_note",{shown:{format:"numbered",exclude:[2]}});
    if(kind==="cancel")await expect(run).rejects.toThrow();
    else expect(await run).toHaveProperty("error");
    expect(cat.finalReply(content)).not.toContain("Январь");
    expect(cat.finish().articleReadReport).toBeUndefined();
    expect(cat.memory()).toEqual([]);
  }
});

test("GAP-4: incomplete, forged or stale calculations cannot leave a numeric result or source report",async()=>{
  for(const kind of ["gap","invented","value","stale","missing"]){
    const ref={id:"price",version:2},content="105 ₽";
    const read=jest.fn().mockResolvedValue({...ref,title:"Счёт",revision:2,content,offset:0,totalChars:content.length,
      hasMore:false,evidence:{recordId:ref.id,recordVersion:2,startChar:0,endChar:content.length,coverage:"complete"}});
    const verifyNotes=jest.fn().mockResolvedValue(undefined);
    const cat=createToolCatalog({settings,prompt:"Проверь сумму",history:[],lookup:jest.fn(),read,
      verifyNotes,propose:jest.fn()},[]);
    const first=await cat.run("read_local_note",ref);
    expect(first).toMatchObject({quantities:[{at:"N1:0-5",literal:content}]});
    const value={at:kind==="gap"?"N1:1-5":kind==="invented"?"N2:0-5":"N1:0-5",role:"add",target:null,
      ...(kind==="value"?{amount:999}:{})};
    if(kind==="stale")verifyNotes.mockResolvedValueOnce(undefined).mockRejectedValue(new Error("revoked"));
    const result=await cat.run("read_local_note",{totals:kind==="missing"?[]:[value]});
    expect(result).toHaveProperty("error");
    if(kind!=="stale"){
      expect(result).toMatchObject({error:"invalid_quantity_selection",reason:expect.stringMatching(/\S/),
        hint:expect.stringContaining("read_local_note")});
      expect(JSON.stringify(result)).not.toMatch(/105 ₽|999|N2:0-5/);
      expect(await cat.checkedResult(2,undefined)).toBeUndefined();
    }
    const text=cat.finalReply("Сумма 999 ₽");
    expect(text).not.toContain("₽");
    expect(cat.finish().articleReadReport).toBeUndefined();
    expect(cat.memory()).toEqual([]);
  }
});

test("a calculation is not lost when the model repeats the reading fields in the same call",async()=>{
  const cat=await readExamples(["Спальник 4300 ₽"]);
  expect(await cat.run("read_local_note",{id:"0",version:1,offset:0,budget:6000,totals:[{at:"N1:9-15",role:"add",target:null}]}))
    .toMatchObject({scope:"checked_note_quantities"});
  expect(cat.finalReply("")).toContain("4 300 ₽");
});

test("GAP-4: extraction with unknown total and partial reading never implies an original was fully read",async()=>{
  const read=jest.fn().mockResolvedValue({id:"pdf",title:"Скан",revision:1,offset:0,content:"Текст",
    hasMore:true,totalChars:20,nextOffset:5,
    evidence:{recordId:"pdf",recordVersion:1,startChar:0,endChar:5,coverage:"excerpt"},
    origin:{kind:"saved_text",original:"partial",source_pdf_coverage:[{index:1,total_page_count:null,
      extracted_page_count:3,missing_pages:[]}],source_unread_files:[0]}});
  const cat=createToolCatalog({settings,prompt:"Сколько удалось прочитать?",history:[],lookup:jest.fn(),
    read,verifyNotes:jest.fn(),propose:jest.fn()},[]);
  expect(await cat.run("read_local_note",{id:"pdf",version:1})).toMatchObject({
    coverageReply:expect.stringContaining("[[coverage:N1]]")});
  const text=cat.finalReply("Извлечены все 16 страниц. [[coverage:N1]]")!;
  expect(text).toContain("3 (всего неизвестно)");
  expect(text).toContain("№ 1");
  expect(text).toContain("только часть");
  expect(text).not.toContain("16");
  expect(read).toHaveBeenCalledTimes(1);
});

test("GAP-4: local completion checks all active guards after the call batch and stops on a late cancellation",async()=>{
  for(const reason of ["allowed","notes","history","catalog","aborted","left_app"]){
    const ref={id:"price",version:2},content="105 ₽",controller=new AbortController();
    const read=jest.fn().mockResolvedValue({...ref,title:"Счёт",revision:2,content,offset:0,totalChars:content.length,
      hasMore:false,evidence:{recordId:ref.id,recordVersion:2,startChar:0,endChar:content.length,coverage:"complete"}});
    let finished=false;
    const guard=async(name:string)=>{
      if(finished && reason===name)throw new Error("revoked");
      if(finished && name==="catalog" && reason==="aborted")controller.abort();
    };
    const cat=createToolCatalog({settings,prompt:"Сложи",history:[],lookup:jest.fn(),read,
      signal:controller.signal,verifyNotes:()=>guard("notes"),verifyCatalog:()=>guard("catalog"),
      verifyHistory:()=>guard("history"),transferAvailable:()=>!finished || reason!=="left_app",
      propose:jest.fn()},[]);
    await cat.run("read_local_note",ref);
    expect(await cat.checkedResult(1,undefined)).toBeUndefined();
    expect(await cat.run("read_local_note",{totals:[{at:"N1:0-5",role:"add",target:null}]}))
      .toHaveProperty("scope","checked_note_quantities");
    finished=true;
    const result=cat.checkedResult(2,undefined);
    if(reason==="allowed" || reason==="left_app")await expect(result).resolves.toMatchObject({
      text:expect.stringContaining("105 ₽"),requests:2,noteSources:[expect.objectContaining(ref)]});
    else await expect(result).rejects.toThrow(/revoked|остановлен/);
  }
});

test.each(["Не создавай запись", "Не надо создавать новую заметку"])(
  "X005: the model gets both card tools and the facts, the wording selects neither — %s",async prompt=>{
    const ref={id:"target",version:2,title:"Встреча",body:"В мае"};
    const catalog=createToolCatalog({settings,prompt,history:[],lookup:jest.fn(async()=>[ref]),propose:jest.fn(),
      verifyNotes:jest.fn(),previewCorrection:jest.fn(),stageHistoryDraft:jest.fn()},[]);
    await catalog.run("search_local_notes",{query:"встреча"});
    const request=catalog.forRequest(2);
    expect(request.definitions.map(t=>t.name)).toEqual(expect.arrayContaining(["propose_note_correction","draft_memory_fact"]));
    expect(request.correction).toContain("пользователь не просил этого не делать");
  });

test.each(["same batch","unread","mixed","out of range","forged","version","other","repeated"] as const)(
  "R1: only delivered, unique and host-verified text supports a correction (%s)",async variant=>{
  const id="synthetic",version=2,content=variant==="repeated"?"порт и порт":"порт";
  const previewCorrection=jest.fn().mockResolvedValue({change:{id:"other",version,startChar:0,endChar:4,original:content,replacement:"сад"}});
  const catalog=createToolCatalog({settings,prompt:"Исправь в заметке ошибку.",
    history:[],lookup:jest.fn(),propose:jest.fn(),verifyNotes:jest.fn(),previewCorrection,
    read:jest.fn().mockResolvedValue({id,revision:version,title:"Место",content,offset:0,totalChars:content.length,
      hasMore:false,evidence:{recordId:id,recordVersion:version,startChar:0,endChar:content.length,coverage:"complete"}}),
  },[]);
  catalog.forRequest(4);
  if(variant!=="unread")expect(await catalog.run("read_local_note",{id,version})).toMatchObject({citeAs:"N1"});
  if(variant!=="same batch")catalog.forRequest(3);
  const correction={kind:"error",id:variant==="other"?"invented":id,version:variant==="version"?3:version,
    original:variant==="out of range"?"порт!":"порт",replacement:"сад"};
  expect(await catalog.run("propose_note_correction",{...correction,...(variant==="mixed"?{totals:[]}: {})}))
    .toMatchObject({error:["same batch","unread"].includes(variant)?"tool_not_allowed":"unverified_correction"});
  expect(await catalog.run("read_local_note",{correction})).toHaveProperty("error");
  expect(previewCorrection).toHaveBeenCalledTimes(variant==="forged"?1:0);
  expect(catalog.finish().correctionProposals?.[0]).toBeUndefined();
  expect(await catalog.checkedResult(2,undefined)).toBeUndefined();
  expect(catalog.finalReply("Я изменил запись. Цена 700 ₽.")).toBe("Я изменил запись. Цена 700 ₽.");
});

test("GAP-4: no second use of a measured or already cited range as an unmeasured position",async()=>{
  for(const extra of [["5-16"],["0-6"],["05-16"],["5-13","9-16"]]){
    const content="50 ₽ две корзины",ref={id:"weigh",version:2};
    const read=jest.fn().mockImplementation(async(id,version,offset,budget)=>{
      const part=content.slice(offset,offset+budget),end=offset+part.length;
      return {id,title:"Рынок",revision:version,offset,content:part,totalChars:content.length,
        hasMore:end<content.length,nextOffset:end,evidence:{recordId:id,recordVersion:version,
          startChar:offset,endChar:end,coverage:!offset&&end===content.length?"complete":"excerpt"}};
    });
    const cat=createToolCatalog({settings,prompt:"Сравни цены",history:[],lookup:jest.fn(),read,
      verifyNotes:jest.fn(),propose:jest.fn()},[]);
    const one=await cat.run("read_local_note",ref);
    expect(one).toMatchObject({quantities:[{at:"N1:0-4",literal:"50 ₽"}]});
    const result=await cat.run("read_local_note",{totals:[{at:"N1:0-4",role:"add",target:null},
      ...extra.map(at=>({at:"N1:"+at,role:"unmeasured",target:null}))]});
    const text=cat.finalReply("Цена выросла на 80%")!;
    expect(text).not.toContain("%");
    if(extra[0]==="5-16"){
      expect(text).toContain("две корзины");
      expect(text).toContain("50 ₽");
      expect(text).toContain("Подытог");
      expect(result).toHaveProperty("scope","checked_note_quantities");
    }else{
      expect(result).toHaveProperty("error");
      expect(text).not.toContain("50 ₽");
      expect(cat.finish().articleReadReport).toBeUndefined();
    }
  }
});

test("X017: a single search result supplies reusable read arguments without another lookup",async()=>{
  const id="a".repeat(64),version=7;
  const lookup=jest.fn().mockResolvedValue([{id,version,title:"Документ",body:"Текст"}]);
  const read=jest.fn().mockRejectedValue(new Error("stale_memory_version"));
  const catalog=createToolCatalog({settings,prompt:"Найди документ",history:[],lookup,read,propose:jest.fn()},[]);
  const result=await catalog.run("search_local_notes",{query:"документ"});
  expect(result.read_local_note).toMatchObject({id,version,additional:null});
  expect(await catalog.run("read_local_note",result.read_local_note)).toHaveProperty("error");
  expect(read).toHaveBeenCalledWith(id,version,0,4000);
  expect(lookup).toHaveBeenCalledTimes(1);
});

test("X017: a search or a read is not a citation, labels stay bound across searches and streaming",async()=>{
  const one={id:"1",version:1,title:"Станция",body:"Итого 800 ₽. [[M2]]"};
  const two={...one,id:"2",title:"Лампа"};
  const emit=jest.fn();
  const catalog=createToolCatalog({settings,prompt:"Цена",lookup:async q=>q==="лампа"?[two,one]:[one],history:[],
    propose:jest.fn(),onText:emit,verifyNotes:jest.fn().mockResolvedValue(undefined),
    read:jest.fn().mockResolvedValue({id:one.id,revision:1,title:one.title,content:one.body,offset:0,
      totalChars:one.body.length,hasMore:false,evidence:{recordId:one.id,recordVersion:1,
        startChar:0,endChar:one.body.length,coverage:"complete"}})},
    []);
  await catalog.run("search_local_notes",{query:"станция"});
  catalog.forRequest(4);
  expect(await catalog.run("search_local_notes",{query:"лампа"})).toMatchObject({
    notes:[{id:"2",linkAs:"[[M2]]"},{id:"1",linkAs:"[[M1]]"}]});
  await catalog.run("read_local_note",{id:"1",version:1});
  catalog.forRequest(3);
  for(const text of ["Итого 800 ₽. [[M","Итого 800 ₽. [[M1]] [[H2]]","Итого 800 ₽. [[M1]"])
    catalog.onText!(text);
  expect(emit).toHaveBeenCalledTimes(3);
  for(const [text] of emit.mock.calls)expect(text.trim()).toBe("Итого 800 ₽.");
  expect(catalog.finalReply("Станция и лампа. Итого 800 ₽.")).toBe("Станция и лампа. Итого 800 ₽.");
  expect(catalog.memory()).toEqual([]);
  expect(catalog.finalReply("Сведений нет. [[M0]][[M999999999]][[M01]]")).toBe("Сведений нет.");
  expect(catalog.memory()).toEqual([]);
  expect(catalog.finalReply("Итого 800 ₽. [[M2]]")).toBe("Итого 800 ₽.");
  expect(catalog.memory().map(n=>n.id)).toEqual(["2"]);
  expect(catalog.finish().noteSources?.map(n=>n.id)).toEqual(["1","2"]);
  catalog.finalReply("Нужно уточнить.");
  expect(catalog.memory()).toEqual([]);
});

test("X005: a correction and a separately cited price should both open, with uncited evidence still guarded",async()=>{
  const notes=["Календарь","Тариф","Похожая услуга"].map((title,i)=>({id:"n"+i,version:4,title,
    body:i===0?"День — среда":"Цена 250 ₽"}));
  const options={settings,prompt:"Исправь день. Сколько стоит занятие?",history:[],lookup:async()=>notes,
    verifyNotes:jest.fn().mockResolvedValue(undefined),propose:jest.fn(),
    previewCorrection:jest.fn(async({id,version,passage},sources)=>({sources,title:notes[0].title,
      change:{id,version,...passage!,left:"День — ",right:"",collectionId:"base"}}))};
  const catalog=createToolCatalog(options,[]);
  catalog.forRequest(4);
  await catalog.run("search_local_notes",{query:"занятие"});
  catalog.forRequest(3);
  const review=await catalog.run("propose_note_correction",{id:"n0",version:4,original:"среда",
    kind:"error",replacement:"пятница"});
  expect(review.scope).toBe("correction_preview");
  catalog.forRequest(2);
  expect(catalog.finalReply("Цена 250 ₽. [[M2]][[M1]]")).toBe("Цена 250 ₽.");
  const answer=catalog.finish();
  expect(answer.memory?.map(m=>m.id)).toEqual(["n0","n1"]);
  expect(answer.noteSources?.map(m=>m.id)).toEqual(["n0","n1","n2"]);
  expect(answer.correctionProposals?.[0]?.sources).toEqual(answer.noteSources);
});

async function readExamples(examples:string[],onText?: (text:string)=>void){
  const read=jest.fn(async(id:string,revision:number)=>{
    const content=examples[Number(id)];
    return {id,revision,title:"Сводка",offset:0,content,totalChars:content.length,hasMore:false,
      evidence:{recordId:id,recordVersion:revision,startChar:0,endChar:content.length,coverage:"complete",
        originalPage:null,originalTime:null}};
  });
  const catalog=createToolCatalog({settings,prompt:"Сделай сводку",history:[],read,onText,
    verifyNotes:jest.fn(),lookup:jest.fn(),propose:jest.fn()},[]);
  for(const [index] of examples.entries())
    expect(await catalog.run("read_local_note",{id:String(index),version:1})).toMatchObject({outcome:"read"});
  return catalog;
}

test("X007: rejected duplicates and unrelated fuel operations can be corrected without losing the reads",async()=>{
  const onText=jest.fn();
  const cat=await readExamples(["A1 20 л.","B2 20 л."],onText);
  const first={at:"N1:3-7",role:"add",target:null},second={...first,at:"N2:3-7"};
  cat.forRequest(3);
  expect(await cat.run("read_local_note",{totals:[first,first]})).toMatchObject({
    error:"invalid_quantity_selection",reason:expect.stringContaining("Повторяется at N1:3-7")});
  expect(await cat.checkedResult(2,undefined)).toBeUndefined();
  cat.onText?.("Итог 99 л");
  expect(onText).not.toHaveBeenCalled();
  cat.forRequest(2);
  expect(await cat.run("read_local_note",{totals:[first,{...second,role:"copy",target:first.at}]}))
    .toMatchObject({error:"invalid_quantity_selection",reason:expect.stringContaining("код операции")});
  expect(await cat.checkedResult(3,undefined)).toBeUndefined();
  cat.forRequest(1);
  expect(await cat.run("read_local_note",{totals:[first,second]})).toHaveProperty("scope","checked_note_quantities");
  const checked=await cat.checkedResult(4,undefined);
  expect(checked?.text).toContain("Подытог по выбранным позициям — 40 л.");
  expect(checked?.articleReadReport?.entries).toHaveLength(2);
});

// Model prose has no authority to calculate a host subtotal. A range proves
// where a citation leads, even if the statement beside it is wrong.
test.each([
  "Итого 150 ₽. [[M1]]",
  "Итого 230 ₽. [[M1]]",
  "Итого 80 ₽. [[M1]]",
  "Итого 230 ₽. [[M1]] [[M2]]",
  "| Смета | Итого 150 ₽ | Мастерская [[M1]] |",
  "| Смета | Итого 230 ₽ | Мастерская [[M1]] |",
  "Итого 150 ₽. [[N1:0-5]]",
  "Итого 150 ₽. [[N1:0-12]]",
  "Итого 50 ₽. [[N1:0-12]]",
  "Итого 150 ₽. [[N1:0-12]] [[N1:14-25]]",
  "Итого 150 ₽. [[N1:0-25]]",
  "Итого 200 ₽. [[N1:0-12]] [[N1:0-12]]",
  "Итого 100 ₽. [[N1:0-12]] [[N1:0-12]]",
  "Итого 150 ₽. [[N1:0-12]] [[M1]]",
  "Итого 230 ₽. [[N1:0-5]]",
  "Итого 150 ₽. [[M1]] В другой смете всего 80 ₽. [[M2]]",
  "Итого 230 ₽. [[M1]] В другой смете всего 80 ₽. [[M2]]",
  "Итого 230 ₽.",
  "Итого 230 ₽. [[M99]]",
  "Итого 280 ₽. [[M99]]",
])("X017: bind only the issued sources, never rewrite an estimate — %s",async answer=>{
  const cat=await readExamples(["Крепёж 100 ₽. Краска 50 ₽.","Кофе 80 ₽."]);
  const visible=answer.replace(/\[\[M\d+\]\]/g,"").replace(/\[\[N1:/g,"[[S1:").trim();
  expect(cat.finalReply(answer)).toBe(visible);
  const expected=[];
  if(answer.includes("[[M1]]") || answer.includes("[[N1:"))expected.push("0");
  if(answer.includes("[[M2]]"))expected.push("1");
  expect(cat.memory().map(n=>n.id)).toEqual(expected);
  expect(cat.finish().noteSources?.map(n=>n.id)).toEqual(["0","1"]);
});

test.each([
  "Сумма за билеты 1300 ₽. Всего 5100 рублей.",
  "Если цена останется прежней, за два месяца всего 7600 рублей.",
  "Фраза «всего 6000 ₽» неверна.",
  "Не все подтверждают повышение цены.",
  "Вероятно, рейс отложили из-за ветра.",
  "По словам диспетчера, рейс отложили из-за ветра.",
  "Сумма 6200 ₽ указана ошибочно.",
  "Всего 6500 рублей?",
  "Оба документа подтверждают стоимость.",
  "Итого 5300 ₽.", "Общая сумма 6 000 рублей.", "Всего 51 €.",
  "Оплачено 200 ₽.", "Всего **5000 руб.**", "Подтверждено 5,1 кг.",
  "Лампа погасла из-за сырости.", "Оба отчёта подтверждают вывод.", "Прочитал всё полностью.",
  "Все материалы прочитаны. Итого 999 ₽. Доставка 30 ₽.",
])("X004: deliver ordinary words in both stream and final reply — %s",async text=>{
  const emit=jest.fn();
  const cat=await readExamples(["Тариф 3800 ₽. Билет 1300 ₽.","Заказ 200 ₽ отменён. Нет оплаты."],emit);
  cat.onText!(text);
  expect(emit).toHaveBeenLastCalledWith(text);
  expect(cat.finalReply(text)).toBe(text);
  expect(cat.memory()).toEqual([]);
  expect(cat.finish().articleReadReport).toBeUndefined();
});

test.each([
  ["Тариф 100 ₽. Установка 50 ₽.","Чай 80 ₽.","₽"],
  ["Грунт 100 кг. Песок 50 кг.","Цемент 80 кг.","кг"],
])("formatting and read order preserve model text and linked records — %s",async(a,b,unit)=>{
  for(const reversed of [false,true]){
    const cat=await readExamples(reversed?[b,a]:[a,b]);
    const [main,other]=reversed?["[[M2]]","[[M1]]"]:["[[M1]]","[[M2]]"];
    const first=String(Number(reversed)),second=String(Number(!reversed));
    for(const prefix of ["","- ","1. "])for(const space of [" ","\n","\r\n  "]){
      for(const amount of [150,230]){
        const phrase=prefix+"**Итого "+amount+" "+unit+"**.";
        expect(cat.finalReply(phrase+space+main)).toBe(phrase);
        expect(cat.memory().map(n=>n.id)).toEqual([first]);
        expect(cat.finalReply(phrase+space+main+space+other)).toBe(phrase);
        expect(cat.memory().map(n=>n.id)).toEqual([first,second]);
      }
    }
    for(const header of ["Итог","Сумма","Ответ"]){
      const table="До\n| Заказ | "+header+" | Откуда |\n|---|---:|---|\n"+
        "| Первый | 230 "+unit+" | А"+main+" |\n| Второй | 80 "+unit+" | Б"+other+" |\nПосле";
      expect(cat.finalReply(table)).toBe(table.replace(main,"").replace(other,""));
      expect(cat.memory().map(n=>n.id)).toEqual([first,second]);
    }
  }
});

test("X004: reported and disputed explanations retain their actual references",async()=>{
  const claim="Вентилятор остановился из-за перегрева.";
  const cat=await readExamples([claim,"Заказ запчастей отправлен."]);
  for(const text of [claim,"Вентилятор остановился из-за поломки."]){
    for(const n of [1,2]){
      expect(cat.finalReply(text+" [[M"+n+"]]")).toBe(text);
      expect(cat.memory().map(note=>note.id)).toEqual([String(n-1)]);
    }
  }
});

test("X009: transfer a forecast as written, recheck its citation and reject a false range",async()=>{
  const source="3800 ₽",ref={id:"0",version:1};
  const first=await readExamples([source]);
  const content=first.finalReply("1. За два месяца 7600 ₽ [[N1:0-6]]")!;
  const saved=first.finish();
  expect(content).toBe("1. За два месяца 7600 ₽ [[S1:0-6]]");
  // A wrong reference loses only itself, never the answer or the right one.
  for(const wrong of ["[[N1:0-9]]","[[N1]]","[[N7:0-2]]"])
    expect(first.finalReply("Цена "+wrong+". Тариф 3800 ₽ [[N1:0-6]]"))
      .toBe("Цена 〔источник не проверен〕. Тариф 3800 ₽ [[S1:0-6]]");
  const read=jest.fn(async()=>({id:"0",revision:1,title:"Тариф",content:source,offset:0,
    totalChars:6,hasMore:false,evidence:{recordId:"0",recordVersion:1,startChar:0,endChar:6,
      coverage:"complete" as const,originalPage:null,originalTime:null}}));
  const verifyNotes=jest.fn().mockResolvedValue(undefined);
  const next=createToolCatalog({settings,prompt:"Теперь таблицей",read,verifyNotes,
    lookup:jest.fn(),propose:jest.fn(),history:[{role:"assistant",content,
      articleReadReport:saved.articleReadReport,noteSources:[ref]}]},[]);
  expect(await next.run("read_local_note",{shown:{format:"table",exclude:[]}})).toMatchObject({outcome:"read"});
  expect(read).toHaveBeenCalledWith("0",1,0,6);
  expect(verifyNotes).toHaveBeenCalledWith([ref]);
  expect(next.finalReply("Другая строка")).toContain("| 1 | За два месяца 7600 ₽ [[S1:0-6]] |");
});

test("paged totals: an interrupted scan stays visibly partial, even for an otherwise valid sum",async()=>{
  const text="2025-02-01 оплата 100 ₽.";
  const page={scope:"standard_active_notes",records:[{id:"receipt",version:1}],hasMore:true,
    metadataCoverage:"partial",nextCursor:{beforeUpdatedAt:"2026-03-01T12:00:00.000Z",beforeId:"receipt"}};
  const list=jest.fn().mockResolvedValue(page);
  const read=jest.fn().mockResolvedValue({id:"receipt",title:"Счёт",revision:1,offset:0,content:text,
    totalChars:text.length,hasMore:false,evidence:{recordId:"receipt",recordVersion:1,startChar:0,endChar:text.length,coverage:"complete"}});
  const catalog=createToolCatalog({settings,prompt:"Итог за 2025 год",history:[],
    lookup:jest.fn(),read,list,verifyNotes:jest.fn(),propose:jest.fn()},[]);
  const scope={readPage:true,periodFrom:"2025-01-01",periodBefore:"2026-01-01"};
  for(const bad of [{readPage:true},{...scope,readPage:"true"},{...scope,readPage:false},
    {...scope,knownBefore:"2025-06-01"},{...scope,periodBefore:scope.periodFrom}]){
    expect(await catalog.run("list_local_notes",bad)).toHaveProperty("error");
  }
  expect(list).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  const result=await catalog.run("list_local_notes",scope);
  expect(result).toMatchObject({records:[{citeAs:"N1",quantities:[{literal:"100 ₽"}]}]});
  expect(await catalog.run("list_local_notes",{...scope,query:"Счёт",...page.nextCursor}))
    .toHaveProperty("error","invalid_catalog_cursor");
  expect(list).toHaveBeenCalledTimes(1);
  expect(catalog.finalReply("Сумма 100 ₽.")).toContain("Обход записей не завершён");
  const start=text.indexOf("100");
  const totals=[{at:"N1:"+start+"-"+(start+5),role:"add",target:null}];
  expect(await catalog.run("read_local_note",{totals})).toHaveProperty("scope","checked_note_quantities");
  const reply=catalog.finalReply("Итого 999 ₽.");
  expect(reply).toContain("Подытог по выбранным позициям — 100 ₽.");
  expect(reply).toContain("Обход записей не завершён");
  expect(reply).not.toContain("999");
});

function reviewTexts(bodies:string[]){
  const records=bodies.map((_,i)=>({id:"note"+i,version:1}));
  const list=jest.fn().mockResolvedValue({scope:"standard_active_notes",records,
    hasMore:false,metadataCoverage:"complete_for_filter"});
  const read=jest.fn().mockImplementation(async(id:string,version:number,offset:number,budget:number)=>{
    const body=bodies[Number(id.slice(4))];
    const content=body.slice(offset,offset+budget),end=offset+content.length,hasMore=end<body.length;
    return {id,title:"Счёт",revision:version,offset,content,totalChars:body.length,hasMore,
      ...(hasMore?{nextOffset:end}:{}),evidence:{recordId:id,recordVersion:version,startChar:offset,endChar:end,
        coverage:offset===0&&!hasMore?"complete":"excerpt"}};
  });
  return createToolCatalog({settings,prompt:"Прочитай счета",history:[],
    lookup:jest.fn(),read,list,verifyNotes:jest.fn(),propose:jest.fn()},[]);
}

test.each([499,500,501,6000])("a single review includes all %i characters within the page",async length=>{
  const content="x".repeat(length-1)+"₽";
  const catalog=reviewTexts([content]);
  expect(await catalog.run("list_local_notes",{query:"Счёт",readPage:true})).toMatchObject({
    records:[{status:"complete_saved_note_text",content}]});
});

test("short notes release space for later notes while the page stays within its budget",async()=>{
  const text="x".repeat(6000);
  const catalog=reviewTexts([text,"Полив",text]);
  expect(await catalog.run("list_local_notes",{query:"Счёт",readPage:true})).toMatchObject({
    records:[{status:"partial_saved_note",nextOffset:2000},
      {status:"complete_saved_note_text",content:"Полив"},
      {status:"partial_saved_note",nextOffset:3995}]});
});

test("the model sees partial reads until the tail is verified, without an automatic answer suffix",async()=>{
  const catalog=reviewTexts(["x".repeat(6000)+" Оплата 100 ₽."]);
  expect(await catalog.run("list_local_notes",{query:"Счёт",readPage:true})).toMatchObject({
    hasMore:false,records:[{status:"partial_saved_note",nextOffset:6000}]});
  expect(catalog.forRequest(1).correction).toContain("выборка 1 — 1 из 1");
  expect(catalog.finalReply("Ответ.")).toBe("Ответ.");
  await catalog.run("read_local_note",{id:"note0",version:1,offset:6000});
  expect(catalog.forRequest(0).correction).not.toContain("Неполное чтение");
  expect(catalog.finalReply("Ответ.")).toBe("Ответ.");
});

test("wide reviews cannot promote a repeated ID, changed version, or a cursor with a different filter",async()=>{
  for(const version of [1,2]){
    const first={id:"receipt",version:1},stamp="2026-03-01T12:00:00.000Z";
    const list=jest.fn().mockResolvedValueOnce({scope:"standard_active_notes",records:[first],hasMore:true,
      nextCursor:{beforeUpdatedAt:stamp,beforeId:first.id,query:"other",limit:999}})
      .mockResolvedValueOnce({scope:"standard_active_notes",records:[{...first,version}],hasMore:false});
    const read=jest.fn();
    const cat=createToolCatalog({settings,prompt:"Сводка",history:[],lookup:jest.fn(),read,list,
      verifyNotes:jest.fn(),propose:jest.fn()},[]);
    for(const bad of [{query:"чек",limit:51},{query:"чек",readPage:true,limit:201}])
      expect(await cat.run("list_local_notes",bad)).toHaveProperty("error","invalid_catalog_arguments");
    expect(list).not.toHaveBeenCalled();
    expect(await cat.run("list_local_notes",{query:"чек",limit:200,readPage:true})).toHaveProperty("error","invalid_catalog_result");
    expect(list).toHaveBeenLastCalledWith({query:"чек",limit:50,beforeUpdatedAt:stamp,beforeId:first.id},[first]);
    expect(read).not.toHaveBeenCalled();
  }
});

test("X006: an empty attachment search covers only the requested word form",async()=>{
  const page={scope:"standard_active_notes",matchMode:"exact_fts_phrase",segments:[],hasMore:false,candidateLimit:80};
  const searchSources=jest.fn().mockResolvedValueOnce(page).mockResolvedValueOnce({...page,hasMore:true,nextOffset:320});
  const catalog=createToolCatalog({settings:{provider:"openai-compatible"} as never,prompt:"История котла",history:[],
    lookup:jest.fn(),propose:jest.fn(),searchSources},[]);
  const run=()=>catalog.run("search_local_source_segments",{query:"котёл",limit:null,offset:null});
  expect(await run()).toMatchObject({segments:[],hint:expect.stringContaining("другую форму")});
  // An unfinished scan already has its own continuation.
  expect(await run()).not.toHaveProperty("hint");
});

test("a rejected correction names one cause, and only the code reaches the diagnostic log",async()=>{
  const ref={id:"n",version:2,title:"ТО — 12 400",body:"Заплатил 12 400. Олег сказал: Олег поможет."};
  const diagnostic=jest.fn();
  let rejected="not_editable";
  const catalog=createToolCatalog({settings,prompt:"Ошибся, заплатил 14 200",history:[],lookup:jest.fn(async()=>[ref]),propose:jest.fn(),
    verifyNotes:jest.fn(),diagnostic,previewCorrection:jest.fn(async()=>({rejected:rejected as never}))},[]);
  await catalog.run("search_local_notes",{query:"ТО"});
  catalog.forRequest(9);
  const base={id:"n",version:2,kind:"error",original:"12 400",replacement:"14 200",newTitle:null};
  for(const [delta,reason] of [
    [{version:3},"source_not_read"],
    [{original:"ТО — 12 400"},"quote_not_found"],
    [{original:"Олег"},"quote_repeated"],
    [{replacement:"я".repeat(401)},"too_long"],
    [{newTitle:"я".repeat(161)},"too_long"],
    [{newName:"я".repeat(81)},"too_long"],
    [{kind:"transition",replacement:"Заплатил 14 200"},"owner_sentence_not_found"],
    [{original:null},"invalid_arguments"],
    [{original:null,replacement:null},"invalid_arguments"],
    [{},"not_editable"],
  ] as const)expect(await catalog.run("propose_note_correction",{...base,...delta}))
    .toMatchObject({error:"unverified_correction",reason,hint:expect.any(String)});
  rejected="no_title";
  expect(await catalog.run("propose_note_correction",{...base,original:null,replacement:null,newTitle:"ТО — 14 200"}))
    .toMatchObject({reason:"no_title"});
  rejected="name_taken";
  expect(await catalog.run("propose_note_correction",{...base,original:null,replacement:null,newName:"Санёк"}))
    .toMatchObject({reason:"name_taken"});
  const log=diagnostic.mock.calls.filter(([event])=>event==="tool.outcome_verified");
  expect(log.map(([,data])=>data.reason)).toContain("owner_sentence_not_found");
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/12 400|14 200|Олег/);
});

test("files join a found note only by their numbers, and the model hears when none did",async()=>{
  const ref={id:"n",version:2,title:"Браслет",body:"Куплен в марте."};
  const setup=async()=>{
    const previewCorrection=jest.fn(async({addition,attach}:any)=>({title:"Браслет",sources:[{id:"n",version:2}],...(attach?{attach}:{}),
      change:{id:"n",version:2,collectionId:"c",...(addition?{addition}:{}),
        ...(attach?{attach:attach.photos.length+attach.documents.length}:{})}}));
    const propose=jest.fn(()=>"draft");
    const catalog=createToolCatalog({settings,prompt:"Сохрани это фото",history:[],lookup:jest.fn(async()=>[ref]),propose,stageHistoryDraft:propose,
      localPhotoCount:2,messageDocuments:["чек.pdf"],verifyNotes:jest.fn(),previewCorrection:previewCorrection as never},[]);
    await catalog.run("search_local_notes",{query:"браслет"});
    catalog.forRequest(8);
    return {catalog,previewCorrection};
  };
  const base={id:"n",version:2,kind:"addition",original:null,replacement:null,newTitle:null,newName:null,photoNumbers:[],documentNumbers:[]};
  const first=await setup();
  const tool=first.catalog.definitions.find(d=>d.name==="propose_note_correction") as any;
  expect(tool.parameters.required).toEqual(expect.arrayContaining(["photoNumbers","documentNumbers"]));
  for(const [delta,reason] of [[{},"invalid_arguments"],[{photoNumbers:[3]},"invalid_files"],[{photoNumbers:[1,1]},"invalid_files"],
    [{documentNumbers:[2]},"invalid_files"]] as const)
    expect(await first.catalog.run("propose_note_correction",{...base,...delta})).toMatchObject({reason});
  expect(await first.catalog.run("propose_note_correction",{...base,photoNumbers:[2],documentNumbers:[1]}))
    .toMatchObject({outcome:"pending_confirmation",photoNumbers:[2],documentNumbers:[1]});
  expect(first.previewCorrection.mock.calls[0][0]).toEqual({id:"n",version:2,attach:{photos:[2],documents:[1]}});
  // One photo lies in one open card.
  expect(await first.catalog.run("draft_memory_fact",{title:"Браслет",body:"Фото",photoNumbers:[2]})).toMatchObject({error:"photo_already_in_draft"});
  const second=await setup();
  expect(await second.catalog.run("propose_note_correction",{...base,replacement:"Почищен."}))
    .toMatchObject({outcome:"pending_confirmation",files:"not_attached"});
});

test("a person's record without text can still get another name",async()=>{
  const ref={id:"p",version:1,title:"Александр",body:""};
  const previewCorrection=jest.fn(async (request:object)=>({title:"Александр",sources:[{id:"p",version:1}],
    change:{id:"p",version:1,collectionId:"c",alias:"Санёк",request}}));
  const catalog=createToolCatalog({settings,prompt:"Санёк приедет в пятницу",history:[],lookup:jest.fn(async()=>[ref]),propose:jest.fn(),
    verifyNotes:jest.fn(),previewCorrection:previewCorrection as never},[]);
  await catalog.run("search_local_notes",{query:"Александр"});
  catalog.forRequest(9);
  const result=await catalog.run("propose_note_correction",{id:"p",version:1,kind:"error",original:null,replacement:null,newTitle:null,newName:"Санёк"});
  expect(result).not.toHaveProperty("error");
  expect(previewCorrection.mock.calls[0][0]).toEqual({id:"p",version:1,newName:"Санёк"});
});

test("new details go to the end of the found note instead of a second note",async()=>{
  const ref={id:"n",version:2,title:"Полив",body:"10 июня — полив."};
  const previewCorrection=jest.fn(async ({addition}:{addition?:string})=>({title:"Полив",sources:[{id:"n",version:2}],
    change:{id:"n",version:2,collectionId:"c",addition}}));
  const propose=jest.fn();
  const catalog=createToolCatalog({settings,prompt:"Сегодня опять полил",history:[],lookup:jest.fn(async()=>[ref]),propose,stageHistoryDraft:propose,
    verifyNotes:jest.fn(),previewCorrection:previewCorrection as never},[]);
  expect(catalog.forRequest(9).correction).not.toContain("propose_note_correction");
  await catalog.run("search_local_notes",{query:"полив"});
  // Before any card exists, the model hears about both ways to save.
  expect(catalog.forRequest(8).correction).toMatch(/propose_note_correction.*draft_memory_fact/);
  const base={id:"n",version:2,kind:"addition",original:null,replacement:"12 июня — полив.",newTitle:null,newName:null};
  for(const [delta,reason] of [
    [{version:1},"source_not_read"],
    [{original:"10 июня"},"invalid_arguments"],
    [{replacement:null},"invalid_arguments"],
    [{replacement:null,newTitle:"Поливы"},"invalid_arguments"],
    [{replacement:"я".repeat(2001)},"too_long"],
  ] as const)expect(await catalog.run("propose_note_correction",{...base,...delta})).toMatchObject({reason});
  expect(await catalog.run("propose_note_correction",base)).toMatchObject({outcome:"pending_confirmation",saved:false});
  expect(previewCorrection.mock.calls).toEqual([[{id:"n",version:2,addition:"12 июня — полив."},expect.anything()]]);
  expect(catalog.finish().correctionProposals?.[0]?.change).toMatchObject({addition:"12 июня — полив."});
  expect(propose).not.toHaveBeenCalled();
});
