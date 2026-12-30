import { testModel } from "../../test-support/connection";
import { createToolCatalog } from "../tool-catalog";
import { inEventOrder, prepareDirectContext } from "../context";
import { parseConversation } from "../conversations";
import { prepareTurnHistory } from "../agent-host";
const defaults = { ...testModel, provider: "openai-compatible" as const, searchProvider: "tavily" as const,
  apiKey: "key", webSearchKey: "tvly-k"};
const options = (prompt: string, lookup: jest.Mock, transport: jest.Mock) => ({ settings: defaults, confirmWeb: async () => true, prompt, lookup, transport, history: [], propose: jest.fn() });
const found = { ok: true, status: 200, json: async () => ({ results: [{ title: "Источник", url: "https://example.org/reference", content: "Данные и факты" }] }) };
test("preparing a turn searches nothing, only the tool's selected query reaches the search provider", async () => {
  const order: string[] = [];
  const lookup = jest.fn(async () => { order.push("memory"); return []; });
  const transport = jest.fn(async (..._args: any[]) => { order.push("web"); return found; });
  const opts = options("Найди в интернете про остров. Моя заметка 7810.", lookup, transport);
  const initial = await prepareDirectContext(opts);
  expect(order).toEqual([]);
  expect(initial.context).toContain("Память телефона для этого сообщения ещё не проверялась");
  const sources: string[] = [];
  const catalog = createToolCatalog(opts, sources);
  await catalog.run("search_web", { query: "остров Пасхи" });
  expect(order).toEqual(["web"]);
  expect(sources).toEqual(["https://example.org/reference"]);
  expect(transport.mock.calls[0][0]).toBe("https://api.tavily.com/search");
  expect(JSON.parse(transport.mock.calls[0][1].body).query).toBe("остров Пасхи");
});
test.each([
  "Что ты помнишь про мою машину?", "Поищи старый адрес и забудь его",
  "Проверь, где я сейчас живу", "Сегодня я исправил ошибку в названии",
  "Какая погода сегодня?", "Найди в интернете информацию", "Привет!", "Спасибо большое!",
])("no wording makes the app itself search memory or the web: %s", async prompt => {
  const notify = jest.fn(), transport = jest.fn();
  const lookup = jest.fn(async () => []);
  const context = await prepareDirectContext({ ...options(prompt, lookup, transport), notify });
  expect(lookup).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
  expect(notify.mock.calls.flat().join(" ")).not.toContain("Ищу в интернете");
  expect(context.context).toContain("Интернет ещё не проверяли");
});
test("a memory error is reported to the model as a failure, not as an empty result", async () => {
  const catalog = createToolCatalog(options("Забудь номер", jest.fn().mockRejectedValue(new Error("locked")), jest.fn()), []);
  const result = await catalog.run("search_local_notes", { query: "номер" }).catch((e: Error) => ({ error: e.message }));
  expect(result).toHaveProperty("error");
  expect(result).not.toHaveProperty("notes");
});
test("a configured search alone decides whether the web tool exists, a refusal in words is read by the model", () => {
  for (const prompt of ["Какая погода сегодня?", "Не используй интернет, расскажи про погоду сегодня"])
    for (const webSearchKey of ["tvly-k", ""]) {
      const opts = options(prompt, jest.fn(), jest.fn());
      const names = createToolCatalog({ ...opts, settings: { ...defaults, webSearchKey } }, []).definitions.map(t => t.name);
      expect(names.includes("search_web")).toBe(Boolean(webSearchKey));
    }
});
test("a broken search is reported and a successful retry clears the notice", async () => {
  const transport = jest.fn()
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } })
    .mockResolvedValueOnce(found);
  const catalog = createToolCatalog(options("Найди в интернете информацию", jest.fn(async () => []), transport), []);
  const failure = await catalog.run("search_web", { query: "остров Пасхи" });
  expect(failure.error).toBe("web_search_failed");
  expect(failure.message).toContain("api.tavily.com: ответ пришёл, но это не результаты поиска");
  expect(catalog.finish().notice).toContain(String(failure.message));
  expect(transport).toHaveBeenCalledTimes(1);
  await catalog.run("search_web", { query: "остров Рапа-Нуи" });
  expect(catalog.finish().notice).toBeUndefined();
});
test("an unanswered search is cut off and reported instead of stalling the answer", async () => {
  const transport = jest.fn((_url: string, init: any) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  const started = Date.now();
  const catalog = createToolCatalog(options("Найди в интернете новости", jest.fn(async () => []), transport as any), []);
  const failure = await catalog.run("search_web", { query: "новости" });
  expect(failure.message).toContain("api.tavily.com: ответ не завершился за 12 с");
  expect(Date.now() - started).toBeLessThan(13_500);
}, 20_000);
test("a search that is not configured is named as such", async () => {
  const notify = jest.fn(); const transport = jest.fn();
  const result = await prepareDirectContext({ ...options("Расскажи про остров", jest.fn(async () => []), transport), settings: { ...defaults, webSearchKey: "" }, notify });
  expect(transport).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(result.context).toContain("Внешний поиск не настроен");
  expect(result.context).not.toMatch(/без совпадений|проверена память телефона|\[\]/i);
});
test("active chat times follow the transmitted window, leaving missing and invalid dates unknown",async()=>{
  const history=Array.from({length:9},(_,i)=>({role:"user" as const,content:"Строка "+i,
    sentAt:i===0 ? "2026-01-01T10:00:00.000Z" : i===1 ? "invalid-time" :
      i===8 ? "2026-01-10T18:00:00.000Z" : undefined}));
  const {context}=await prepareDirectContext({...options("Когда я это писал?",jest.fn(async()=>[]),jest.fn()),history});
  expect(context).not.toContain("invalid-time");
  expect(context).toContain(JSON.stringify([{номер:1,role:"user",sentAt:history[0].sentAt},{номер:9,role:"user",sentAt:history[8].sentAt}]));
});

test("the model is told today's date from the phone clock", async () => {
  const { todayLine } = require("../context");
  expect(todayLine(new Date(2026, 9, 15, 15, 22))).toContain("Сегодня 15 октября 2026 г., четверг, 15:22");
  const context = await prepareDirectContext({ ...options("Сколько лет Де Ниро", jest.fn(async () => []), jest.fn()), settings: { ...options("x", jest.fn(async () => []), jest.fn()).settings}, now: new Date(2026, 9, 15) });
  expect(context.context.startsWith("Сегодня 15 октября 2026 г.")).toBe(true);
});


test('attached files are not treated as a greeting or automatically sent into a web-prefetch query', async()=>{
  const lookup=jest.fn(async()=>[]), transport=jest.fn();
  const context=await prepareDirectContext({...options('Привет',lookup,transport),attachments:[{id:'f',name:'x.txt',kind:'text',mime:'text/plain',data:'private file text',size:17}]});
  expect(context.context).not.toContain('Пользователь только приветствует');
  expect(transport).not.toHaveBeenCalled();
  expect(JSON.stringify(lookup.mock.calls)).not.toContain('private file text');
});

test("X016: invalid scope or a change during external consent never reaches transport",async()=>{
  const transport=jest.fn();
  const opts=options("Уточни цену",jest.fn(async()=>[]),transport);
  let current=true;
  const confirmWeb=jest.fn(async()=>{current=false;return true;});
  const catalog=createToolCatalog({...opts,confirmWeb,transferAvailable:()=>current},[]);
  for(const args of [{query:"a".repeat(129)},{query:"велосипед",file:"other.jpg"}])
    expect(await catalog.run("search_web",args)).toMatchObject({error:"invalid_search_query"});
  expect(confirmWeb).not.toHaveBeenCalled();
  expect(await catalog.run("search_web",{query:"цена велосипеда"})).toMatchObject({error:"web_unavailable"});
  expect(confirmWeb).toHaveBeenCalledTimes(1);
  expect(transport).not.toHaveBeenCalled();
});

test("a near record reaches the model with the fact that the requested number is missing",async()=>{
  const lookup=jest.fn(async(q:string)=>q.includes("RB-091")?[{id:"near",title:"Прибор",body:"Регламент RB-019",notInText:["rb-091"]}]:[]);
  const transport=jest.fn(async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:'{"queries":["регламент"]}'}}]})}));
  const opts={...options("Найди инструкцию RB-091",lookup,transport),settings:{...defaults,model:"test"}};
  const catalog=createToolCatalog(opts,[]);
  const found=await catalog.run("search_local_notes",{query:"прибор RB-091"});
  expect(found).toMatchObject({notes:[{id:"near",notInText:["rb-091"]}]});
  expect(found.hint).toContain("не подтверждает");
  expect(await catalog.run("search_local_notes",{query:"прибор"})).not.toHaveProperty("hint");
  expect(catalog.finish().noteSources ?? []).toEqual([]);
});

test("X008: a cited answer defers unrelated prefetch, without removing explicit search of history or notes",async()=>{
  const prompt="Измени формат списка";
  const lookup=jest.fn().mockResolvedValue([]),transport=jest.fn();
  const approvedHistory=jest.fn().mockResolvedValue({rows:[],incomplete:false});
  const ref={id:"note",version:2};
  const input={...options(prompt,lookup,transport),transferAvailable:()=>true,
    history:[{role:"assistant" as const,content:"1. Вывод [[S1:0-2]]",noteSources:[ref],
      articleReadReport:{kind:"cited_note_reads" as const,selectedCount:1,
        entries:[{...ref,status:"complete_saved_note_text" as const,selectedIndex:0,totalChars:2,
          verifiedChars:2,ranges:[{startChar:0,endChar:2}]}]}}],
    approvedHistory,read:jest.fn(),verifyNotes:jest.fn()};
  const result=await prepareDirectContext(input);
  expect(result.context).not.toContain("Вложения без подписи");
  expect(approvedHistory).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
  const catalog=createToolCatalog(result.protect!(),[]);
  await catalog.run("search_local_notes",{query:"самолёт"});
  expect(lookup).toHaveBeenCalledTimes(1);
  await catalog.run("search_conversation_history",{query:prompt});
  expect(approvedHistory).toHaveBeenCalledTimes(1);
  expect(transport).not.toHaveBeenCalled();
});

test("X017: the model sees weak candidates too, without a paid rewrite or an automatic citation",async()=>{
  const weak={id:"old",title:"Расходы",body:"В январе 2026 куплены билеты",version:1};
  const match={id:"right",title:"Студия",body:"Театральная студия, репетиции 2026",version:1};
  const lookup=jest.fn().mockResolvedValue([weak,match]), transport=jest.fn();
  const catalog=createToolCatalog(options("Дочь занимается в театральной студии с января 2026 года.",lookup,transport),[]);
  expect(await catalog.run("search_local_notes",{query:"студия"})).toMatchObject({notes:[{id:"old"},{id:"right"}]});
  catalog.finalReply("Пока нет подтверждения.");
  expect(catalog.memory()).toEqual([]);
  expect(transport).not.toHaveBeenCalled();
});

test("Event order preserves relevance on ties and for mixed or partial evidence",()=>{
  const latest={id:"a",title:"A",body:"a",noteEventDate:"2026-03-01"};
  const first={id:"b",title:"B",body:"b",noteEventDate:"2026-02-28"};
  const sameDay={...first,id:"c"};
  expect(inEventOrder([latest,first,sameDay])).toEqual([first,sameDay,latest]);
  for(const other of [
    {...sameDay,noteEventDate:undefined}, {...sameDay,noteEventDate:"2026-02-29"},
    {...sameDay,excerptOnly:true},
  ]){
    expect(inEventOrder([latest,other,first])).toEqual([latest,other,first]);
  }
});

test("the model gets the previous list's conditions with any wording", async () => {
  const listing = { conditions: { queryTerms: ["Орион"], savedFrom: "2026-12-14", savedBefore: "2026-12-21" }, received: 2, hasMore: true };
  const row = { id: "a", role: "assistant" as const, text: "Две статьи", listing };
  const saved = (value: unknown) => parseConversation(JSON.stringify({ id: "chat", title: "Статьи", createdAt: "2026-12-20T09:00:00Z",
    updatedAt: "2026-12-20T09:00:00Z", question: "", drafts: [], rows: [{ id: "u", role: "user", text: "Статьи про Орион" }, { ...row, listing: value }] }))!;
  // Reopening keeps the conditions. A damaged value is dropped, the answer stays.
  expect(saved(listing).rows[1].listing).toEqual(listing);
  for (const bad of ["x", { ...listing, received: 0 }, { ...listing, conditions: { query: { nested: 1 } } }, { ...listing, conditions: { query: "я".repeat(201) } }])
    expect(saved(bad).rows[1]).toEqual({ id: "a", role: "assistant", text: "Две статьи" });
  const context = async (prompt: string) => {
    const { history } = prepareTurnHistory(saved(listing) as never, prompt);
    return (await prepareDirectContext({ ...options(prompt, jest.fn(async () => []), jest.fn()), history })).context;
  };
  for (const prompt of ["Покажи ещё", "А что там дальше было?", "Какая у нас погода?"]) {
    const text = await context(prompt);
    expect(text).toContain(JSON.stringify(listing.conditions));
    expect(text).toContain("Получено записей — 2, по этим условиям есть ещё");
  }
});
