import { createToolCatalog } from "../tool-catalog";
import { inEventOrder, prepareDirectContext } from "../context";
import { defaultDirectPreferences } from "../settings";
import { parseConversation } from "../conversations";
import { prepareTurnHistory } from "../agent-host";
const defaults = { ...defaultDirectPreferences, provider: "openai-compatible" as const, searchProvider: "tavily" as const,
  apiKey: "key", webSearchKey: "tvly-k", allowWeb: true };
const options = (prompt: string, lookup: jest.Mock, transport: jest.Mock) => ({ settings: defaults, confirmWeb: async () => true, prompt, lookup, transport, history: [], propose: jest.fn() });
const found = { ok: true, status: 200, json: async () => ({ results: [{ title: "Источник", url: "https://example.org/reference", content: "Данные и факты" }] }) };
test("memory is checked before any search; matching notes avoid external search", async () => {
  const lookup = jest.fn(async () => [{ id: "note", title: "Рецепт", body: "Индейка" }]); const transport = jest.fn();
  const context = await prepareDirectContext(options("Вспомни рецепт индейки", lookup, transport));
  expect(lookup).toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
  expect(context.context).toContain("Индейка");
});
test("memory is checked first and only the tool's selected query reaches the search provider", async () => {
  const order: string[] = [];
  const lookup = jest.fn(async () => { order.push("memory"); return []; });
  const transport = jest.fn(async (..._args: any[]) => { order.push("web"); return found; });
  const opts = options("Найди в интернете про остров. Моя заметка 7810.", lookup, transport);
  const initial = await prepareDirectContext(opts);
  expect(order).toEqual(["memory"]);
  const sources: string[] = [];
  const catalog = createToolCatalog(opts, sources, initial.notes, initial.used);
  await catalog.run("search_web", { query: "остров Пасхи" });
  expect(order).toEqual(["memory", "web"]);
  expect(sources).toEqual(["https://example.org/reference"]);
  expect(transport.mock.calls[0][0]).toBe("https://api.tavily.com/search");
  expect(JSON.parse(transport.mock.calls[0][1].body).query).toBe("остров Пасхи");
});
test.each([
  "Что ты помнишь про мою машину?", "Поищи старый адрес и забудь его",
  "Проверь, где я сейчас живу", "Сегодня я исправил ошибку в названии",
  "Какая погода сегодня?", "Найди в интернете информацию",
])("an empty local result never forwards the first message to a search provider: %s", async prompt => {
  const notify = jest.fn(), transport = jest.fn();
  const context = await prepareDirectContext({ ...options(prompt, jest.fn(async () => []), transport), notify });
  expect(transport).not.toHaveBeenCalled();
  expect(notify.mock.calls.flat().join(" ")).not.toContain("Ищу в интернете");
  expect(context.context).toContain("Интернет ещё не проверяли");
});
test("a memory error is not an empty result or a reason to run a search", async () => {
  const transport = jest.fn();
  const notify = jest.fn();
  const context = await prepareDirectContext({...options("Забудь номер", jest.fn().mockRejectedValue(new Error("locked")), transport), notify});
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("недоступна"));
  expect(transport).not.toHaveBeenCalled();
  expect(context.context).toContain("Локальная память недоступна");
  expect(context.context).not.toContain("ничего не найдено");
});
test("freshness alone never forwards a matching note or question, per-message denial removes the tool", async () => {
  const lookup = jest.fn(async () => [{ id: "1", title: "Погода", body: "Ранее" }]);
  const transport = jest.fn(async () => found);
  for (const prompt of ["Какая погода сегодня?", "Не используй интернет, расскажи про погоду сегодня"]) {
    const opts = options(prompt, lookup, transport);
    const initial = await prepareDirectContext(opts);
    const names = createToolCatalog(opts, [], initial.notes, initial.used).definitions.map(t => t.name);
    expect(names.includes("search_web")).toBe(prompt === "Какая погода сегодня?");
    expect(transport).not.toHaveBeenCalled();
  }
});
test("a broken search is reported and a successful retry clears the notice", async () => {
  const transport = jest.fn()
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } })
    .mockResolvedValueOnce(found);
  const catalog = createToolCatalog(options("Найди в интернете информацию", jest.fn(async () => []), transport), [], [], []);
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
  const catalog = createToolCatalog(options("Найди в интернете новости", jest.fn(async () => []), transport as any), [], [], []);
  const failure = await catalog.run("search_web", { query: "новости" });
  expect(failure.message).toContain("api.tavily.com: ответ не завершился за 12 с");
  expect(Date.now() - started).toBeLessThan(13_500);
}, 20_000);
test("a preliminary miss remains internal and the web restriction remains explicit", async () => {
  const notify = jest.fn(); const transport = jest.fn();
  const result = await prepareDirectContext({ ...options("Расскажи про остров", jest.fn(async () => []), transport), settings: { ...defaults, allowWeb: false }, notify });
  expect(transport).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(result.context).toContain("Интернет запрещён");
  expect(result.used).toEqual([]);
  expect(result.context).not.toMatch(/без совпадений|проверена память телефона|\[\]/i);
});
test("questions about the user are answered from memory only", async () => {
  const notify = jest.fn(); const transport = jest.fn();
  await prepareDirectContext({ ...options("Что ты помнишь обо мне?", jest.fn(async () => []), transport), notify });
  expect(transport).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});
test("active chat times follow the transmitted window, leaving missing and invalid dates unknown",async()=>{
  const history=Array.from({length:9},(_,i)=>({role:"user" as const,content:"Строка "+i,
    sentAt:i===0 ? "2026-01-01T10:00:00.000Z" : i===1 ? "invalid-time" :
      i===8 ? "2026-01-10T18:00:00.000Z" : undefined}));
  const {context}=await prepareDirectContext({...options("Когда я это писал?",jest.fn(async()=>[]),jest.fn()),history});
  expect(context).not.toMatch(/2026-01-01T10:00:00.000Z|invalid-time/);
  expect(context).toContain(JSON.stringify([{номер:8,role:"user",sentAt:history[8].sentAt}]));
});

test("the model is told today's date from the phone clock", async () => {
  const { todayLine } = require("../context");
  expect(todayLine(new Date(2026, 9, 15, 15, 22))).toContain("Сегодня 15 октября 2026 г., четверг, 15:22");
  const context = await prepareDirectContext({ ...options("Сколько лет Де Ниро", jest.fn(async () => []), jest.fn()), settings: { ...options("x", jest.fn(async () => []), jest.fn()).settings, allowWeb: false }, now: new Date(2026, 9, 15) });
  expect(context.context.startsWith("Сегодня 15 октября 2026 г.")).toBe(true);
});


test.each(["Привет!", "Куку 👋", "Добрый день", "Спасибо большое!"])("social turn %s avoids unsolicited memory, rewrite and web", async prompt => {
 const lookup = jest.fn(async () => [{ id: "private-topic", title: "Разговор", body: "Посторонняя тема" }]);
 const transport = jest.fn(); const notify = jest.fn();
 const result = await prepareDirectContext({ ...options(prompt, lookup, transport), rewrite: true, notify });
 expect(lookup).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled(); expect(notify).not.toHaveBeenCalled();
 expect(result.used).toEqual([]); expect(result.builtinWeb).toBe(false);
 expect(result.context).not.toContain("Посторонняя тема");
});
test.each(["Привет, найди рецепт", "Спасибо, а где ключи?", "Куку — название моей заметки"])("social prefix preserves a real request: %s", async prompt => {
 const lookup = jest.fn(async () => [{ id: "n", title: "Ответ", body: "Текст" }]);
 await prepareDirectContext(options(prompt, lookup, jest.fn()));
 expect(lookup).toHaveBeenCalled();
});

test('attached files are not treated as a greeting or automatically sent into a web-prefetch query', async()=>{
  const lookup=jest.fn(async()=>[]), transport=jest.fn();
  const context=await prepareDirectContext({...options('Привет',lookup,transport),attachments:[{id:'f',name:'x.txt',kind:'text',mime:'text/plain',data:'private file text',size:17}]});
  expect(context.context).not.toContain('Пользователь только приветствует');
  expect(transport).not.toHaveBeenCalled();
  expect(JSON.stringify(lookup.mock.calls)).not.toContain('private file text');
});

test("the agent prefetch keeps the end of a long user question", async () => {
  const lookup = jest.fn(async () => []);
  const tail = "квитанция ZX77881 за октябрь 2025";
  await prepareDirectContext(options("Найди документы о покупке. ".repeat(10) + tail, lookup, jest.fn()));
  expect(lookup).toHaveBeenCalledWith(expect.stringContaining(tail));
});

test("X016: invalid scope or a change during external consent never reaches transport",async()=>{
  const transport=jest.fn();
  const opts=options("Уточни цену",jest.fn(async()=>[]),transport);
  let current=true;
  const confirmWeb=jest.fn(async()=>{current=false;return true;});
  const catalog=createToolCatalog({...opts,confirmWeb,transferAvailable:()=>current},[],[],[]);
  for(const args of [{query:"a".repeat(129)},{query:"велосипед",file:"other.jpg"}])
    expect(await catalog.run("search_web",args)).toMatchObject({error:"invalid_search_query"});
  expect(confirmWeb).not.toHaveBeenCalled();
  expect(await catalog.run("search_web",{query:"цена велосипеда"})).toMatchObject({error:"web_not_approved"});
  expect(confirmWeb).toHaveBeenCalledTimes(1);
  expect(transport).not.toHaveBeenCalled();
});

test("X017: a restriction in the current request stops prefetch, rewriting, secondary reads and web tools",async()=>{
  for (const prompt of ["Ответь только по этому чату","ТОЛЬКО ЗДЕСЬ. Найди в интернете цену","Лишь в рамках этой переписки","Ограничься этим диалогом","Используй только информацию из этой беседы"]) {
    const lookup=jest.fn(),transport=jest.fn(),confirmWeb=jest.fn(),readNote=jest.fn(),searchPhotos=jest.fn();
    const approvedHistory=jest.fn();
    const input={...options(prompt,lookup,transport),rewrite:true,confirmWeb,readNote,searchPhotos,
      approvedHistory,transferAvailable:()=>true,
      previousSources:["https://private.example"],settings:{...defaults,provider:"openai" as const,searchProvider:"builtin" as const}};
    const prepared=await prepareDirectContext(input);
    expect(prepared.notes).toEqual([]);
    expect(prepared.builtinWeb || prepared.offerBuiltin).toBe(false);
    expect(prepared.context).not.toContain("private.example");
    const catalog=createToolCatalog(input,[],prepared.notes,prepared.used);
    expect(catalog.definitions.map(d=>d.name)).toEqual(["update_task_state"]);
    for(const name of ["read_local_note","search_local_notes","search_local_photos","search_web"])
      expect(await catalog.run(name,{query:"секрет"})).toEqual({error:"tool_not_allowed"});
    for(const fn of [lookup,transport,confirmWeb,readNote,searchPhotos,approvedHistory]) expect(fn).not.toHaveBeenCalled();
  }
});

test("rephrasing and explicit retry cannot replace a requested identifier by a neighbour",async()=>{
  const lookup=jest.fn(async(q:string)=>q.includes("RB-091")?[]:[{id:"near",title:"Прибор",body:"Регламент RB-019"}]);
  const transport=jest.fn(async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:'{"queries":["регламент"]}'}}]})}));
  const opts={...options("Найди инструкцию RB-091",lookup,transport),rewrite:true,settings:{...defaults,model:"test"}};
  const initial=await prepareDirectContext(opts);
  expect(initial.notes).toEqual([]);
  const catalog=createToolCatalog(opts,[],initial.notes,initial.used);
  expect(await catalog.run("search_local_notes",{query:"прибор"})).toMatchObject({notes:[]});
  expect(initial.used.map(n=>n.id)).not.toContain("near");
});

test("X008: a cited answer defers unrelated prefetch, without removing explicit search of history or notes",async()=>{
  const prompt="Измени формат списка";
  const lookup=jest.fn().mockResolvedValue([]),transport=jest.fn();
  const approvedHistory=jest.fn().mockResolvedValue({rows:[],incomplete:false});
  const ref={id:"note",version:2};
  const input={...options(prompt,lookup,transport),rewrite:true,transferAvailable:()=>true,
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
  const catalog=createToolCatalog(result.protect!(),[],[],[]);
  await catalog.run("search_local_notes",{query:"самолёт"});
  expect(lookup).toHaveBeenCalledTimes(1);
  await catalog.run("search_conversation_history",{query:prompt});
  expect(approvedHistory).toHaveBeenCalledTimes(1);
  expect(transport).not.toHaveBeenCalled();
});

test("X017: the model sees weak candidates too, without a paid rewrite or an automatic citation",async()=>{
  const prompt="Дочь занимается в театральной студии с января 2026 года. Репетиции проходят по четвергам.";
  const weak={id:"old",title:"Расходы",body:"В январе 2026 куплены билеты",version:1};
  const match={id:"right",title:"Студия",body:"Театральная студия, репетиции 2026",version:1};
  const lookup=jest.fn().mockResolvedValue([weak]), transport=jest.fn();
  const input={...options(prompt,lookup,transport),rewrite:true};
  const first=await prepareDirectContext(input);
  expect(first.notes).toEqual([weak]);
  expect(first.context).toContain("билеты");
  const catalog=createToolCatalog(input,[],first.notes,first.used);
  catalog.finalReply("Пока нет подтверждения.");
  expect(catalog.memory()).toEqual([]);
  expect(transport).not.toHaveBeenCalled();
  lookup.mockResolvedValue([weak,match]);
  expect((await prepareDirectContext(input)).notes).toEqual([weak,match]);
  const long="Дочь с января 2026 года занимается в театральной студии. Репетиции по четвергам. Адрес, преподаватель, стоимость, поездки, спорт, билеты, гостиница, музыка, покупки, кафе.";
  expect((await prepareDirectContext({...input,prompt:long})).notes).toContain(match);
  expect((await prepareDirectContext({...input,prompt:"билеты"})).notes).toContain(weak);
  const ticket={...weak,body:"Квитанция ZX77881"};
  lookup.mockResolvedValue([ticket]);
  expect((await prepareDirectContext({...input,prompt:"Найди оригинал для возврата старой покупки по квитанции ZX77881"})).notes).toContain(ticket);
});

test("Event order preserves relevance on ties and for mixed or partial evidence",()=>{
  const latest={id:"a",title:"A",body:"a",noteEventDate:"2026-03-01"};
  const first={id:"b",title:"B",body:"b",noteEventDate:"2026-02-28"};
  const sameDay={...first,id:"c"};
  expect(inEventOrder([latest,first,sameDay])).toEqual([first,sameDay,latest]);
  for(const other of [
    {...sameDay,noteEventDate:undefined}, {...sameDay,noteEventDate:"2026-02-29"},
    {...sameDay,excerptOnly:true},
    {...sameDay,event:{id:"observation",version:1,field:"text" as const,startChar:0,endChar:1}},
  ]){
    expect(inEventOrder([latest,other,first])).toEqual([latest,other,first]);
  }
});

test("the model gets the previous list's conditions with any wording, never in a chat-only turn", async () => {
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
  expect(await context("Ответь только по этому чату")).not.toContain("Орион\"");
});
