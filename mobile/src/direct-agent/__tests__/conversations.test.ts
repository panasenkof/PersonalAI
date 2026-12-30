import { beginTask } from "../task-state";
import { HISTORY_PARTIAL, historyLinks } from "../history-sources";
import { conversationRepository, parseConversation } from "../conversations";
import { SCHEMA_SQL, localMemorySessionUnlocked, withLocalMemoryDatabase } from "../../local-memory/storage";
jest.mock("../../local-memory/storage", () => ({ ...jest.requireActual("../../local-memory/storage"), withLocalMemoryDatabase: jest.fn(), localMemorySessionUnlocked:jest.fn(()=>true) }));
jest.mock("expo-crypto",()=>({
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_algorithm:string,value:string)=>
    require("node:crypto").createHash("sha256").update(value).digest("hex"),
}));
const { DatabaseSync } = require("node:sqlite");

test("actual SQL preserves attachments, sources and proposals across reopen, keeps profiles separate, and deletes only the chosen chat", async () => {
  const databases = new Map<string, any>();
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async (profile, work) => {
    if (!databases.has(profile)) { const db = new DatabaseSync(":memory:"); db.exec(SCHEMA_SQL); databases.set(profile, db); }
    const db = databases.get(profile);
    return work({
      getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
      runAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params),
    });
  });
  const guest = conversationRepository("guest");
  const file = {id:"file",name:"note.txt",kind:"text" as const,mime:"text/plain",data:"Text",size:12};
  const conversation = { attachments:[file], id: "first", title: "Рецепт", createdAt: "2026-10-13T09:00:00Z", updatedAt: "2026-10-13T09:00:00Z", question: "",
    rows: [{ id: "u", role: "user" as const, text: "Что приготовить?", attachments:[file] }, { id: "a", role: "assistant" as const, text: "Пасту", memoryProposal:true, sources: ["https://example.org"] },
      { id:"saved", role:"info" as const, text:"Сохранено в памяти.", memory:[{id:"saved-id",title:"Паста",via:"assistant" as const}] }],
    drafts: [{ id: "d", title: "Рецепт", body: "Паста", date:"2028-02-11", person:"Полина", personAlias:"Лина" }], taskState: { ...beginTask(undefined, "Ужин"), selection: "Паста" } };
  await guest.save(conversation);
  await guest.save({ ...conversation, title: "Любимый рецепт", updatedAt: "2026-10-13T10:00:00Z" });
  await guest.save({ ...conversation, id: "second", title: "Другой диалог" });
  const reopened = conversationRepository("guest");
  expect((await reopened.load())[0]).toMatchObject({ id: "first", title: "Любимый рецепт", attachments:[file], rows: conversation.rows, drafts: conversation.drafts, taskState: conversation.taskState });
  expect(await conversationRepository("account").load()).toEqual([]);
  await reopened.remove("first"); expect((await reopened.load()).map(c => c.id)).toEqual(["second"]);
  for (const db of databases.values()) db.close();
});

test("one damaged chat does not hide the others and intact messages are kept", async () => {
  const db = new DatabaseSync(":memory:"); db.exec(SCHEMA_SQL);
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async (_profile, work) => work({
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
    runAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params),
  }));
  const insert = db.prepare("INSERT INTO direct_conversations(id,title,snapshot_json,created_at,updated_at) VALUES (?,?,?,?,?)");
  insert.run("broken", "x", "{not json", "2026-10-14", "2026-10-14T12:00:00Z");
  insert.run("partly", "Частично", JSON.stringify({ id: "partly", title: "Частично", createdAt: "2026-10-14", updatedAt: "2026-10-14T11:00:00Z",
    rows: [{ id: "ok", role: "user", text: "Целое сообщение", sources: ["https://example.org", "http://bad.test"] }, { id: 5, role: "user" }, null,
      {id:"notice",role:"info",text:HISTORY_PARTIAL},{id:"quoted",role:"user",text:HISTORY_PARTIAL}],
    drafts: [{ id: "d", title: "Заметка", body: "Текст" }, { id: "bad" }], question: 3 }), "2026-10-14", "2026-10-14T11:00:00Z");
  insert.run("fine", "Целый", JSON.stringify({ id: "fine", title: "Целый", createdAt: "2026-10-13", updatedAt: "2026-10-13T10:00:00Z", rows: [], drafts: [], question: "" }), "2026-10-13", "2026-10-13T10:00:00Z");
  const skipped = jest.fn();
  const loaded = await conversationRepository("guest", skipped).load();
  expect(loaded.map(c => c.id)).toEqual(["partly", "fine"]);
  expect(loaded[0].rows).toEqual([
    { id: "ok", role: "user", text: "Целое сообщение", sources: ["https://example.org"] },
    {id:"quoted",role:"user",text:HISTORY_PARTIAL},
  ]);
  expect(loaded[0].drafts).toEqual([{ id: "d", title: "Заметка", body: "Текст" }]);
  expect(loaded[0].question).toBe("");
  expect(skipped).toHaveBeenCalledWith(1);
  // The unreadable record is left in place for a future repair, never deleted.
  expect(db.prepare("SELECT count(*) AS n FROM direct_conversations").get().n).toBe(3);
  db.close();
});

test("photo search turn retains up to 20 distinct originals across reopen",()=>{
  const memory=Array.from({length:20},(_,i)=>({
    id:"one-note",title:"Коллекция велосипеда",via:"search",photo:true,photoAttachmentId:"photo-"+i,
  }));
  const c=parseConversation(JSON.stringify({
    id:"multi",title:"Поиск",createdAt:"2026-10-31",updatedAt:"2026-10-31",
    question:"",drafts:[],rows:[{id:"answer",role:"assistant",text:"Найдено фото",memory}],
  }));
  expect(c?.rows[0].memory?.map(m=>m.photoAttachmentId)).toEqual(memory.map(m=>m.photoAttachmentId));
});

test("an answer saved with an old article shortlist keeps only its checked handles",()=>{
  const page={kind:"saved_topic_links",topic:"космос",queryTerms:["космос"],
    savedFrom:"2026-10-31T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z",
    startLocal:"2026-10-31",endLocal:"2026-11-06",
    selected:[{id:"article-01",version:3},{id:"article-02",version:7}],
  };
  const chat={id:"articles",title:"Подборка",createdAt:"2026-11-06",updatedAt:"2026-11-06",
    question:"",drafts:[],rows:[{id:"answer",role:"assistant",text:"Две статьи",articlePage:page}]};
  const restored=parseConversation(JSON.stringify(chat));
  expect(restored?.rows[0].articlePage).toEqual({selected:page.selected});
  const altered=JSON.parse(JSON.stringify(chat));
  altered.rows[0].articlePage.selected=[{id:"article-01",version:3},{id:"../sensitive",version:1}];
  const unsafe=parseConversation(JSON.stringify(altered));
  expect(unsafe?.rows[0].articlePage).toEqual({selected:[]});
  const repeated=JSON.parse(JSON.stringify(chat));
  repeated.rows[0].articlePage.selected=[{id:"article-01",version:3},{id:"article-01",version:4}];
  expect(parseConversation(JSON.stringify(repeated))?.rows[0].articlePage).toEqual({selected:[]});
});


test("9C: answer keeps validated selected-article provenance across conversation reopen",()=>{
  const page={kind:"saved_topic_links",topic:"космос",queryTerms:["космос"],
    savedFrom:"2026-10-31T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z",
    startLocal:"2026-10-31",endLocal:"2026-11-06",
    selected:[{id:"note-1",version:2},{id:"note-2",version:4},{id:"note-3",version:1}],
  };
  const report={kind:"selected_saved_note_reads",selectedCount:3,
    entries:[
      {selectedIndex:0,id:"note-1",version:2,status:"complete_saved_note_text",
        verifiedChars:7000,totalChars:7000,title:"Первая статья"},
      {selectedIndex:1,id:"note-2",version:4,status:"partial_saved_note",
        verifiedChars:6000,totalChars:13000,title:"Длинная статья"},
      {selectedIndex:2,id:"note-3",version:1,status:"unread",verifiedChars:0},
    ],
  };
  const fixture={id:"chat",title:"Сводка",createdAt:"2026-11-06",updatedAt:"2026-11-06",
    question:"",drafts:[],rows:[{id:"answer",role:"assistant",text:"Выжимка",
      articlePage:page,articleReadReport:report}]};
  const saved=parseConversation(JSON.stringify(fixture));
  expect(saved?.rows[0].articleReadReport).toEqual(report);
  expect(saved?.rows[0].articlePage?.selected).toEqual(page.selected);

  const tampered=(change:(value:any)=>void)=>{
    const value=JSON.parse(JSON.stringify(fixture));change(value);
    const restored=parseConversation(JSON.stringify(value));
    expect(restored?.rows[0].text).toBe("Выжимка");
    expect(restored?.rows[0].articleReadReport).toBeUndefined();
  };
  tampered(v=>{v.rows[0].articleReadReport.entries[0].id="private-note";});
  tampered(v=>{v.rows[0].articleReadReport.entries[0].version=3;});
  tampered(v=>{v.rows[0].articleReadReport.entries[1].status="complete_saved_note_text";});
  tampered(v=>{v.rows[0].articleReadReport.entries[1].verifiedChars=99999;});
  tampered(v=>{v.rows[0].articleReadReport.entries[2].verifiedChars=1;});
  tampered(v=>{v.rows[0].articleReadReport.selectedCount=4;});
  tampered(v=>{v.rows[0].articleReadReport.entries.reverse();});
  tampered(v=>{v.rows[0].articlePage.selected[1].id="../escape";});
  tampered(v=>{v.rows[0].articleReadReport.entries[0].title="x".repeat(200);});
});


test("9C: in-text source offsets survive SQLCipher reopening only with valid read spans",()=>{
  const page={kind:"saved_topic_links",topic:"космос",queryTerms:["космос"],
    savedFrom:"2026-10-31T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z",
    startLocal:"2026-10-31",endLocal:"2026-11-06",
    selected:[{id:"first",version:2},{id:"second",version:4},{id:"third",version:6}],
  };
  const report={kind:"selected_saved_note_reads",selectedCount:3,
    entries:[
      {selectedIndex:0,id:"first",version:2,title:"Первая",status:"complete_saved_note_text",
        verifiedChars:7000,totalChars:7000,ranges:[{startChar:0,endChar:7000}]},
      {selectedIndex:1,id:"second",version:4,title:"Вторая",status:"partial_saved_note",
        verifiedChars:5500,totalChars:9000,ranges:[
          {startChar:0,endChar:1500},{startChar:5000,endChar:9000}]},
      {selectedIndex:2,id:"third",version:6,status:"link_only",
        verifiedChars:20,totalChars:20,ranges:[{startChar:0,endChar:20}]},
    ],
  };
  const fixture={id:"chat",title:"Источники",createdAt:"2026-11-06",
    updatedAt:"2026-11-06",question:"",drafts:[],
    rows:[{id:"answer",role:"assistant",
      text:"Первое [[S1:100-200]] и второе [[S2:6000-7000]]",articlePage:page,
      articleReadReport:report}]};
  const restored=parseConversation(JSON.stringify(fixture));
  expect(restored?.rows[0].articleReadReport).toEqual(report);
  const mutates=[
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges[1].startChar=1400;},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges[0].endChar=6500;},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges[1].endChar=9001;},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges[0].endChar=-3;},
    (v:any)=>{v.rows[0].articleReadReport.entries[0].ranges[0].startChar=50;},
    (v:any)=>{v.rows[0].articleReadReport.entries[0].ranges[0].endChar=6999;},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges[1].startChar=5001;},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges=Array.from({length:129},(_,i)=>(
      {startChar:i*2,endChar:i*2+1}));},
    (v:any)=>{v.rows[0].articleReadReport.entries[1].ranges=[{startChar:0,endChar:9000}];},
    (v:any)=>{v.rows[0].articleReadReport.entries[2].ranges=[{startChar:0,endChar:21}];},
  ];
  for(const mutate of mutates){
    const copy=JSON.parse(JSON.stringify(fixture));
    mutate(copy);
    const row=parseConversation(JSON.stringify(copy))?.rows[0];
    expect(row?.text).toBe(fixture.rows[0].text);
    expect(row?.articleReadReport).toBeUndefined();
  }
  // Old answers without detailed ranges are preserved, but cannot produce
  // clickable claim references until a real new canonical read.
  const legacy=JSON.parse(JSON.stringify(fixture));
  for(const e of legacy.rows[0].articleReadReport.entries)delete e.ranges;
  expect(parseConversation(JSON.stringify(legacy))?.rows[0].articleReadReport)
    .toMatchObject({selectedCount:3});
});

test("chat context is backward compatible and each turn preserves its own historical section",()=>{
  const old={id:"old",title:"Диалог",createdAt:"2026-11-07T10:00:00Z",
    updatedAt:"2026-11-07T11:00:00Z",rows:[{id:"u",role:"user",text:"Привет"}],drafts:[],question:""};
  expect(parseConversation(JSON.stringify(old))?.context).toBeUndefined();
  const mixed={...old,context:{topic:"Лазанья",sectionSlug:"recipes",pinned:true},
    rows:[...old.rows,{id:"a",role:"assistant",text:"Аккумулятор",contextChange:{
      topic:"Аккумулятор",sectionSlug:"cars",previousTopic:null,
      previousSectionSlug:null,sectionName:"Авто",previousSectionName:null,
      reason:"Вопрос про автомобиль",at:"2026-11-07T10:10:00Z"}},
      {id:"b",role:"assistant",text:"Рецепт",contextChange:{
        topic:"Лазанья",sectionSlug:"recipes",previousTopic:"Аккумулятор",
        previousSectionSlug:"cars",sectionName:"Рецепты",previousSectionName:"Авто",
        reason:"Смена темы",at:"2026-11-07T11:00:00Z"}}]};
  const restored=parseConversation(JSON.stringify(mixed))!;
  expect(restored.context).toEqual(mixed.context);
  expect(restored.rows.filter(r=>r.contextChange)).toHaveLength(2);
  const malformed={...mixed,context:{topic:"",sectionSlug:"../../docs",pinned:true}};
  expect(parseConversation(JSON.stringify(malformed))?.context).toBeUndefined();
  expect(parseConversation(JSON.stringify(malformed))?.rows).toHaveLength(3);
});

test("X017: bounded read skips unapproved material, keeps an equal-date cursor through damage and never writes",async()=>{
  const db=new DatabaseSync(":memory:"); db.exec(SCHEMA_SQL);
  const date="2026-10-14T12:00:00Z";
  const insert=db.prepare("INSERT INTO direct_conversations VALUES (?,?,?,?,?)");
  const rows=(id:string)=>[{id:"u",role:"user",text:"Теплица "+id}];
  const add=(id:string,messages:unknown[],time=date)=>insert.run(id,"скрытый заголовок",JSON.stringify({
    id,createdAt:date,updatedAt:time,rows:messages,question:"Черновик",drafts:[{body:"Не отправлено"}],
  }),date,time);
  add("a",[
    ...rows("a"),{id:"a1",role:"assistant",text:"Предлагаю 3 × 6",sources:[]},
    {id:"blocked",role:"user",text:"Закрыто"},{id:"bad",role:"info",text:"Служебное"},
    {id:"a2",role:"assistant",text:"Приватное",inboxTriageResult:true},
    {id:"m",role:"assistant",text:"Из записи",memory:[{id:"note"}]},
    {id:"old",role:"user",text:"С файлом",attachments:[{data:"старое фото"}]},
    {id:"dup",role:"user",text:"Первый"},{id:"dup",role:"user",text:"Второй"},null,
  ]);
  insert.run("b","broken","{",date,date);
  add("c",rows("c")); add("d",rows("d")); add("e",rows("e"));
  add("earlier",rows("earlier"),"2026-10-13T00:00:00Z");
  add("active",rows("active")); add("private",rows("private"));
  const writes=()=>db.prepare("SELECT total_changes() n").get().n;
  const before=writes();
  const select=jest.fn(async(sql:string,args:any[])=>db.prepare(sql).all(...args));
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async(profile,work)=>{
    expect(profile).toBe("guest");
    return work({getAllAsync:select,runAsync:async(sql:string,args:any[])=>db.prepare(sql).run(...args)});
  });
  const reader=conversationRepository("guest");
  const scope={currentId:"active",conversationIds:["earlier","private","active","e","c","b","a","d","missing"],
    signal:new AbortController().signal,
    canRead:(profile:string,id:string,row?:string)=>profile==="guest" && id!=="private" && row!=="blocked"};
  const pages=reader.readHistory(scope);
  const first=(await pages.next()).value;
  expect(first.excerpts).toHaveLength(6);
  expect(first.excerpts.every((x:any)=>/^[a-f0-9]{64}$/.test(x.version))).toBe(true);
  const {withheld,...page}=first as any;
  // The review of private «Входящие» only leaves a trace for the count.
  expect(withheld).toEqual([{conversationId:"a",text:"Приватное"}]);
  expect({...page,excerpts:first.excerpts.map(({version,...row}:any)=>row)}).toEqual({incomplete:true,excerpts:[
    // The words of a message go without its file.
    {conversationId:"a",rowId:"old",role:"user",text:"С файлом"},
    // An old answer without note versions still names its note, so access to it can be checked.
    {conversationId:"a",rowId:"m",role:"assistant",text:"Из записи",noteSources:[{id:"note",version:0}]},
    {conversationId:"a",rowId:"a1",role:"assistant",text:"Предлагаю 3 × 6"},
    ...["a","c","d"].map(id=>({conversationId:id,rowId:"u",role:"user",text:"Теплица "+id,...(id==="a" ? {marks:["answer_hidden"]} : {})})),
  ]});
  expect(select).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(select.mock.calls)).not.toMatch(/active|private|Черновик/);
  const second=(await pages.next()).value;
  expect(second.excerpts.map((x:any)=>x.conversationId)).toEqual(["e","earlier"]);
  expect((await pages.next()).done).toBe(true);
  expect(writes()).toBe(before);
  expect(db.prepare("SELECT snapshot_json FROM direct_conversations WHERE id='b'").get().snapshot_json).toBe("{");
  expect((await conversationRepository("other").readHistory(scope).next()).done).toBe(true);
  expect(select).toHaveBeenCalledTimes(2);

  const more=Array.from({length:33},(_,i)=>"r"+String(i).padStart(2,"0"));
  for (const id of more) add(id,rows(id));
  const long=reader.readHistory({...scope,conversationIds:more});
  const firstPage=(await long.next()).value;
  expect(firstPage.excerpts.map((x:any)=>x.conversationId)).toEqual(more.slice(0,4));
  expect(firstPage.incomplete).toBe(false);
  await reader.remove(more[4]);
  const later=[];
  for await (const page of long) later.push(...page.excerpts.map(x=>x.conversationId));
  expect(later).toEqual(more.slice(5));
  db.close();
});

test("X017: historical excerpts are bounded and access is rechecked after SQLite returns",async()=>{
  const db=new DatabaseSync(":memory:"); db.exec(SCHEMA_SQL);
  const insert=db.prepare("INSERT INTO direct_conversations VALUES (?,?,?,?,?)");
  for (const id of ["large","many"]) insert.run(id,id,JSON.stringify({id,createdAt:"old",updatedAt:"old",
    rows:Array.from({length:25},(_,i)=>({id:String(i),role:"user",text:"я".repeat(id==="large"?48000:481)})),
  }),"old","old");
  const controller=new AbortController();
  const scope={currentId:"current",conversationIds:["large","many"],signal:controller.signal,canRead:()=>allowed};
  let allowed=true;
  const select=jest.fn(async(sql:string,args:any[])=>db.prepare(sql).all(...args));
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async(_,work)=>work({getAllAsync:select}));
  const read=()=>conversationRepository("guest").readHistory(scope).next();
  const {value}=await read();
  expect(value.incomplete).toBe(true);
  expect(value.excerpts).toHaveLength(25);
  expect(value.excerpts.every((x:any)=>x.conversationId==="many" && x.text.length===481)).toBe(true);
  expect((await select.mock.results[0].value)[0].snapshot).toBeNull();
  const revoked=read();
  allowed=false;
  expect((await revoked).done).toBe(true);
  allowed=true;
  (localMemorySessionUnlocked as jest.Mock).mockReturnValueOnce(false);
  expect((await read()).done).toBe(true);
  controller.abort();
  expect((await read()).done).toBe(true);
  expect(select).toHaveBeenCalledTimes(2);
  db.close();
});

test("X017: a link is local to the profile, author and complete original, including text after the excerpt",async()=>{
  const db=new DatabaseSync(":memory:"); db.exec(SCHEMA_SQL);
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async(_,work)=>work({
    getAllAsync:async(sql:string,args:any[]=[])=>db.prepare(sql).all(...args),
    runAsync:async(sql:string,args:any[])=>db.prepare(sql).run(...args),
  }));
  const repo=conversationRepository("guest");
  const scope={currentId:"current",conversationIds:["origin"],signal:new AbortController().signal,canRead:()=>true};
  const text="я".repeat(479)+"💬 Купил теплицу 3 × 6";
  const old={id:"origin",title:"Сад",createdAt:"old",updatedAt:"today",question:"",drafts:[],
    rows:[{id:"fact",role:"user" as const,text}]};
  await repo.save(old);
  const excerpt=(await repo.readHistory(scope).next()).value.excerpts[0];
  expect(excerpt.text).toBe(text);
  expect(excerpt.truncated).toBeUndefined();
  expect(excerpt.sentAt).toBeUndefined();
  expect(excerpt.version).toBe(require("node:crypto").createHash("sha256")
    .update(JSON.stringify(["guest","origin","fact","user",text])).digest("hex"));
  const [ref]=historyLinks([excerpt,excerpt]);
  const answer=JSON.stringify({...old,id:"current",rows:[{id:"answer",role:"assistant",
    text:"Размер",historySources:[{...ref,text:"Запасная копия"},ref,{...ref,version:"bad"}]}]});
  const restored=parseConversation(answer)!.rows[0];
  expect(restored.historySources).toEqual([ref]);
  expect(JSON.stringify(restored)).not.toMatch(/Купил|Запасная копия|today/);
  const open=()=>repo.readHistorySource(scope,restored.historySources![0]);
  expect((await open())?.text).toBe(text);
  const sentAt="2026-03-01T22:04:03.002Z";
  const timed={...old,updatedAt:"2026-04-04T00:00:00.000Z",rows:[
    {...old.rows[0],sentAt},{id:"legacy",role:"assistant" as const,text:"Понял"},
    {id:"bad",role:"user" as const,text:"Некорректная дата",sentAt:"2026-02-31T12:00:00.000Z"}]};
  await repo.save(timed);
  expect((await repo.load())[0].rows.map(r=>r.sentAt)).toEqual([sentAt,undefined,undefined]);
  const mixed=(await repo.readHistory(scope).next()).value.excerpts;
  expect(mixed.map((r:any)=>[r.rowId,r.sentAt])).toEqual([["bad",undefined],["legacy",undefined],["fact",sentAt]]);
  const [dated]=historyLinks([mixed[2]]);
  const batch=await repo.readHistorySources(scope,[mixed[2],mixed[1],mixed[0]]);
  expect(batch).toEqual(mixed);
  expect(await repo.readHistorySources({...scope,canRead:(_,__,row)=>row!=="fact"},batch)).toEqual([mixed[0],mixed[1]]);
  expect(dated).not.toHaveProperty("sentAt");
  expect(await repo.readHistorySource(scope,dated)).toMatchObject({sentAt,text});
  expect(await open()).toBeUndefined();
  await repo.save({...timed,rows:[{...old.rows[0],sentAt:"2026-03-01T22:04:03.003Z"}]});
  expect(await repo.readHistorySource(scope,dated)).toBeUndefined();
  await repo.save(old);
  expect((await open())?.text).toBe(text);
  expect(await conversationRepository("other").readHistorySource(scope,ref)).toBeUndefined();
  expect(await repo.readHistorySource({...scope,conversationIds:[]},ref)).toBeUndefined();
  expect(await repo.readHistorySource({...scope,canRead:()=>false},ref)).toBeUndefined();
  expect(await repo.readHistorySource(scope,{...ref,role:"assistant"})).toBeUndefined();
  await repo.save({...old,excludeFromHistory:true});
  expect((await repo.load())[0].excludeFromHistory).toBe(true);
  expect(await open()).toBeUndefined();
  expect((await repo.readHistory(scope).next()).done).toBe(true);
  // Local navigation must still work when the source has left the search window.
  await repo.save({...old,updatedAt:"later",rows:[...old.rows,
    ...Array.from({length:25},(_,i)=>({id:String(i),role:"user" as const,text:"Другая тема"}))]});
  expect((await open())?.text).toBe(text);
  await repo.save({...old,rows:[{...old.rows[0],text:text.replace("6","4")}]});
  expect(await open()).toBeUndefined();
  await repo.save({...old,rows:[old.rows[0],old.rows[0]]});
  expect(await open()).toBeUndefined();
  await repo.remove(old.id);
  expect(await open()).toBeUndefined();
  db.close();
});

test("GAP-2: ordinary inline links survive reload only with current-turn note dependencies",()=>{
  const entry={id:"n",version:4,selectedIndex:0,status:"partial_saved_note",totalChars:10,verifiedChars:3,
    ranges:[{startChar:2,endChar:5}]};
  const source={id:"n",version:4};
  const read=(noteSources:unknown,entries:unknown[]=[entry])=>parseConversation(JSON.stringify({
    id:"c",createdAt:"now",updatedAt:"now",rows:[{id:"r",role:"assistant",text:"1. Факт [[S1:2-5]]",
    noteSources,articleReadReport:{kind:"cited_note_reads",selectedCount:entries.length,entries}}]}))!.rows[0];
  expect(read([source]).articleReadReport?.entries).toEqual([entry]);
  for(const refs of [undefined,[],[{...source,originRowId:"other"}],[{...source,version:5}],
      [{...source,id:"another"}],[source,null]])
    expect(read(refs).articleReadReport).toBeUndefined();
  for(const entries of [[{...entry,verifiedChars:4}],[entry,{...entry,selectedIndex:1}],
    [{...entry,status:"link_only"}],[{...entry,ranges:undefined}],[]])
    expect(read([source],entries).articleReadReport).toBeUndefined();
});

test("a receipt saved by an earlier version keeps its undo", () => {
  const receipt = { id: "n", collectionId: "c", version: 2, undoRevision: "r" };
  const chat = (row: object) => parseConversation(JSON.stringify({ id: "x", title: "Чат", createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z", question: "", drafts: [], rows: [{ id: "a", role: "assistant", text: "Готово", ...row }] }))!.rows[0];
  expect(chat({ correctionReceipt: receipt }).correctionReceipts).toEqual([receipt]);
  expect(chat({ correctionReceipts: [receipt, { ...receipt, version: 0 }] }).correctionReceipts).toEqual([receipt]);
});
