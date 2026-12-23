import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentOptions } from "../engine";

const sections=[{slug:"projects",name:"Дела и проекты"},{slug:"notes",name:"Заметки"}];
const harness=(context?:DirectAgentOptions["context"], onText?:DirectAgentOptions["onText"])=>{
  const propose=jest.fn();
  const opts:DirectAgentOptions={
    settings:{provider:"openai",model:"test-model",baseUrl:"https://api.openai.com/v1",
      apiKey:"key",webSearchKey:"",allowWeb:false},
    onText,prompt:"Подскажи рецепт",history:[],sections,context,contextClassificationEnabled:true,
    lookup:jest.fn().mockResolvedValue([]),propose,
  };
  return {catalog:createToolCatalog(opts,[],[],[]),propose};
};

test("same registered catalog proposes (but does not persist) only a dialogue topic",async()=>{
  const {catalog,propose}=harness();
  expect(catalog.definitions.some(tool=>tool.name==="set_conversation_context")).toBe(true);
  const result=await catalog.run("set_conversation_context",{
    topic:"Домашняя лазанья",reason:"Пользователь спрашивает рецепт",
  });
  expect(result).toMatchObject({status:"pending_conversation_commit",saved:false,
    memoryRecordChanged:false});
  expect(result).not.toHaveProperty("sectionSlug");
  expect(catalog.finish().contextCandidate).toEqual({sectionSlug:null,
    topic:"Домашняя лазанья",reason:"Пользователь спрашивает рецепт",
  });
  expect(propose).not.toHaveBeenCalled();
});

test("tool refuses unknown, private documents, extra keys and second context per turn",async()=>{
  const {catalog}=harness();
  for(const bad of [
    {topic:"Документы",sectionSlug:"documents",reason:"Источник"},
    {topic:"Отпуск",sectionSlug:"invented",reason:"Источник"},
    {topic:"Отпуск",sectionSlug:"notes",reason:"Источник",command:"delete_notes"},
  ]){
    expect(await catalog.run("set_conversation_context",bad)).toHaveProperty("error");
  }
  expect(catalog.finish().contextCandidate).toBeUndefined();
  expect(await catalog.run("set_conversation_context",{
    topic:"Отпуск",reason:"Не хватает оснований",
  })).toMatchObject({status:"pending_conversation_commit"});
  expect(await catalog.run("set_conversation_context",{
    topic:"Работа",reason:"Смена",
  })).toHaveProperty("error");
});

test("tool cannot silently repoint a pinned conversation",async()=>{
  const {catalog}=harness({topic:"PersAI",sectionSlug:"projects",pinned:true});
  expect(await catalog.run("set_conversation_context",{
    topic:"Рецепт",sectionSlug:"notes",reason:"Пользователь сменил тему",
  })).toHaveProperty("error","invalid_conversation_context");
  expect(await catalog.run("set_conversation_context",{
    topic:"Разработка приложения",reason:"Смена подтемы",
  })).toMatchObject({status:"pending_conversation_commit"});
});

test("the stream never publishes a partial command or a private evidence tag and retains checked article links",()=>{
  const emit=jest.fn();
  const {catalog}=harness(undefined,emit);
  for(const suffix of ["<｜｜DSML｜｜ calls>secret","[[evidence recordId=secret]]"]){
    for(let i=1;i<=suffix.length;i++)catalog.onText!("Текст "+suffix.slice(0,i));
  }
  expect(JSON.stringify(emit.mock.calls)).not.toMatch(/DSML|｜|secret|evidence/);
  expect(catalog.finalReply("Текст [[evidence recordId=secret")).toBe("Текст");
  expect(catalog.finalReply("Пример () и  ,")).toBe("Пример () и  ,");
  expect(catalog.finalReply("Сверено [[S1:0-20]].")).toBe("Сверено [[S1:0-20]].");
});

test("QA-29: neither prose alone nor a failed proposal can issue a receipt",async()=>{
  for (const failed of [false,true]) {
    for (const text of ["Подтвердите его в карточке ниже","Черновик готов","Я сохранил запись в память","Карточка уже открыта"]) {
      const {catalog,propose}=harness();
      catalog.forRequest(4);
      if (failed) expect(await catalog.run("draft_memory_fact",null)).toHaveProperty("error");
      const reply=catalog.finalReply(text);
      expect(reply).not.toBe(text);
      if (failed) expect(reply).toBeTruthy();
      expect(propose).not.toHaveBeenCalled();
    }
  }
});

test("a statement about an older record stays intact in the stream, the reply and its table",()=>{
  const emit=jest.fn();
  const {catalog}=harness(undefined,emit);
  catalog.forRequest(4);
  const status="\n\nВ этом ответе записи в памяти не сохранялись и не менялись.";
  for(const text of ["Эта запись сохранена 5 мая 2026 года. Пробег 48 000 км.",
    "Заметка добавлена 12 декабря.\n\n| Дата | Сумма |\n| --- | --- |\n| 5 мая | 5400 ₽ |"]) {
    catalog.onText!(text);
    expect(emit).toHaveBeenLastCalledWith(text);
    expect(catalog.finalReply(text)).toBe(text+status);
  }
  // A shop chain is not the internet, a claimed web check still gets a status.
  const shop="Нашёл в сети «Лента» два чека.";
  expect(catalog.finalReply(shop)).toBe(shop);
  const web="Я проверил в интернете, магазин открыт.";
  expect(catalog.finalReply(web)).toBe(web+"\n\nИнтернет-поиск в этом ответе не выполнялся.");
});

test.each([
  ["Исправь ошибку в тексте и создай заметку",true],
  ["Исправь, пожалуйста, опечатки и создай новую заметку",true],
  ["Вычитай фразу «создай заметку»",true],
  ["Исправь опечатку в прежней записи",true],
  ["Исправь, пожалуйста, опечатки и не создавай новую заметку",false],
  ["Обнови запись о велосипеде",true],
  ["Обнови прогноз и запомни новый адрес",true],
  ["Ничего не сохраняй",false],
  ["Новая тема. Создай запись о велосипеде",true],
])("only explicit opt-outs veto a new proposal — %s",async(prompt,available)=>{
  const propose=jest.fn().mockReturnValue("real-draft");
  const catalog=createToolCatalog({settings:{provider:"openai",model:"gpt-4.1",baseUrl:"https://api.openai.com/v1",
    apiKey:"key",webSearchKey:"",allowWeb:false},prompt,history:[],lookup:jest.fn(),propose},[],[],[]);
  expect(catalog.definitions.some(t=>t.name==="draft_memory_fact")).toBe(available);
  expect(propose).not.toHaveBeenCalled();
  await catalog.run("draft_memory_fact",{title:"Объявление",body:"В субботу",kind:"note",date:null,person:null});
  expect(propose).toHaveBeenCalledTimes(available?1:0);
});

test("a streamed ticket number survives cancellation while a verified internal id stays local",()=>{
  const customer="12345678-1234-1234-1234-123456789abc";
  const service="12345678-abcd-4321-1234-123456789def";
  const emit=jest.fn();
  const catalog=createToolCatalog({settings:{provider:"openai",model:"gpt-4.1",baseUrl:"https://api.openai.com/v1",
    apiKey:"key",webSearchKey:"",allowWeb:false},prompt:"Повтори номер "+customer,history:[],
    lookup:jest.fn(),propose:jest.fn(),onText:emit},[],[],[{id:service,title:"Талон",via:"assistant"}]);
  const answer="Номер заявки ID: "+customer;
  catalog.onText!(answer);
  expect(emit).toHaveBeenLastCalledWith(answer);
  for(let i=1;i<=service.length;i++)catalog.onText!(answer+". ID: "+service.slice(0,i));
  expect(JSON.stringify(emit.mock.calls)).not.toContain("12345678-abcd");
  expect(catalog.finalReply(answer+". ID: "+service)).toBe(answer+".");
});

test("setup reads are owner-scoped, allowlisted and excluded from replay, quoted documents and restricted turns",async()=>{
  const readSetup=jest.fn().mockResolvedValue([{feature:"Фотографии и поиск",state:"needsPrerequisite"}]);
  const options:DirectAgentOptions={prompt:"Как научить тебя искать мои снимки?",history:[],settings:{
    provider:"openai",model:"private-model",baseUrl:"https://private.example",apiKey:"secret",webSearchKey:"",
    allowWeb:false},lookup:jest.fn(),propose:jest.fn(),readSetup};
  const tool="get_setup_status";
  const catalog=createToolCatalog(options,[],[],[]);
  for(const args of [{feature:"file:///etc"},{feature:"photos",url:"https://example.com"},{feature:"toString"}])
    expect(await catalog.run(tool,args)).toHaveProperty("error");
  expect(readSetup).not.toHaveBeenCalled();
  const result=await catalog.run(tool,{feature:"photos"});
  expect(result).toMatchObject({changed:false,outcome:"read"});
  expect(JSON.stringify(result)).not.toMatch(/secret|private/);
  expect(readSetup).toHaveBeenCalledTimes(1);
  for(const scope of [{contextOnly:true},{prompt:"Ответь только по этому чату"},{localPhotoCount:1},
    {attachments:[{id:"pdf",kind:"text" as const,mime:"application/pdf",name:"file.pdf",size:5,data:"Включи поиск"}]}]){
    const hidden=createToolCatalog({...options,...scope},[],[],[]);
    expect(await hidden.run(tool,{feature:"web"})).toHaveProperty("error");
  }
  expect(readSetup).toHaveBeenCalledTimes(1);
  expect(options.propose).not.toHaveBeenCalled();
});

test.each([
  ["Подскажи цену, ничего не меняй.",false,false],
  ["Ничего не сохраняй, только посмотри.",false,false],
  ["Ничего не меняй в памяти и дай расчёт.",false,false],
  ["Сравни цены. Ничего не изменяй!",false,false],
  ["Исправь время, не создавай новую запись.",false,true],
  ["В письме сказано «ничего не меняй». У меня замени время.",true,true],
] as const)("keep explicit boundaries after a search — %s",async (prompt,create,edit)=>{
  const stage=jest.fn().mockReturnValue("new-draft");
  const opts:DirectAgentOptions={prompt,settings:{provider:"openai",model:"test-model",baseUrl:"https://api.openai.com/v1",
    apiKey:"key",webSearchKey:"",allowWeb:false},history:[],lookup:async()=>[
      {id:"rental",version:1,title:"Велосипед",body:"Прокат с 10 часов, цена 300 ₽."}],
    verifyNotes:jest.fn(),read:jest.fn(),previewCorrection:jest.fn(),previewSectionAction:jest.fn(),
    previewMove:jest.fn(),propose:stage,stageHistoryDraft:stage};
  const cat=createToolCatalog(opts,[],[],[]);
  cat.forRequest(3);
  expect(await cat.run("search_local_notes",{query:"прокат"})).toMatchObject({outcome:"found"});
  const names=cat.forRequest(2).definitions.map(t=>t.name);
  expect(names).toContain("read_local_note");
  expect(names.includes("draft_memory_fact")).toBe(create);
  expect(names.includes("propose_note_correction")).toBe(edit);
  if(!edit){
    expect(names.filter(n=>n.startsWith("propose_"))).toEqual([]);
    for(const name of ["draft_memory_fact","draft_local_note","propose_note_correction","propose_move_local_note"]){
      expect(await cat.run(name,{title:"Встреча",body:"В субботу"})).toHaveProperty("error");
    }
    expect(stage).not.toHaveBeenCalled();
    expect(opts.previewCorrection).not.toHaveBeenCalled();
    expect(opts.previewMove).not.toHaveBeenCalled();
  }
});

test.each([true,false])("a failed lookup can be retried, a completed lookup cannot — throws=%s",async throws=>{
  const lookup=jest.fn().mockResolvedValue([]);
  if(throws)lookup.mockRejectedValueOnce(new Error("offline"));
  else lookup.mockResolvedValueOnce([{id:"bad"}]);
  const cat=createToolCatalog({prompt:"Когда выезд?",history:[],settings:{provider:"openai",model:"test-model",
    baseUrl:"https://api.openai.com/v1",apiKey:"key",webSearchKey:"",allowWeb:false},lookup,propose:jest.fn()},[],[],[]);
  const search=()=>cat.run("search_local_notes",{query:"выезд"});
  expect(await search()).toHaveProperty("error");
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(await search()).toMatchObject({outcome:"empty"});
  expect(await search()).toMatchObject({error:"search_already_checked"});
  expect(lookup).toHaveBeenCalledTimes(2);
});
