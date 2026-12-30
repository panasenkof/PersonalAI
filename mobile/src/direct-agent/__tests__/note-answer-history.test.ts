/** Old answers based on notes, found from another chat. The real conversation
 * repository, history search, note versions and agent over one SQLite file.
 * Only the model's replies are scripted. */
import {testModel} from "../../test-support/connection";
import {currentNoteSources,saveApprovedNote,verifyNoteSources} from "../memory";
import {SqliteMemoryRepository} from "../../local-memory/repository";
import {authorizeLocalMemorySession,revokeLocalMemorySession,SCHEMA_SQL,withLocalMemoryDatabase} from "../../local-memory/storage";
import {conversationRepository,type ChatNoteSource,type ChatRow,type SavedConversation} from "../conversations";
import {historyForTurn} from "../history-search";
import {historyLinks} from "../history-sources";
import {runDirectAgent} from "../engine";
import {calendarsClosed,saveCalendarAccess} from "../../calendar/access";
import {prepareTurnHistory} from "../agent-host";
import {parseConversation} from "../conversations";
import * as connectionSettings from "../settings";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_algorithm:string,value:string)=>
    require("node:crypto").createHash("sha256").update(value).digest("hex"),
}));
jest.mock("expo-secure-store",()=>({getItemAsync:jest.fn(async()=>null),setItemAsync:jest.fn(async()=>{}),deleteItemAsync:jest.fn(async()=>{})}));
jest.mock("../../local-memory/storage",()=>({
  ...jest.requireActual("../../local-memory/storage"),withLocalMemoryDatabase:jest.fn(),
}));
const {DatabaseSync}=require("node:sqlite");
const at="2026-12-01T10:00:00.000Z";
const settings={...testModel,provider:"openai-compatible" as const,baseUrl:"https://api.example.test/v1",
  model:"fixture-model",apiKey:"fixture-only",webSearchKey:"",allowHistory:true};
const topics=[
  {title:"Байкал, лодка",body:"Мотор заглох у Песчаной бухты.",prompt:"Продолжи сцену про лодку",
    answer:"Сцена про лодку. Лиса села на вёсла и потребовала омуля."},
  {title:"Котёл, датчик",body:"Датчик котла заменили в октябре.",prompt:"Продолжи инструкцию к котлу",
    answer:"Инструкция к котлу. Сначала перекройте синий вентиль."},
];
const HIDDEN="скрыты от тебя: 1.";

async function fixture(topic:typeof topics[number],extra:Partial<ChatRow>={},versions=true){
  const sql=new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);
  const db={
    getFirstAsync:async(q:string,p:unknown[]=[])=>sql.prepare(q).get(...p)??null,
    getAllAsync:async(q:string,p:unknown[]=[])=>sql.prepare(q).all(...p),
    runAsync:async(q:string,p:unknown[]=[])=>({changes:Number(sql.prepare(q).run(...p).changes)}),
    execAsync:async(q:string)=>sql.exec(q),
  };
  (withLocalMemoryDatabase as jest.Mock).mockImplementation(async(_profile,work)=>work(db));
  const notes=new SqliteMemoryRepository(db as never);
  const id=await saveApprovedNote("guest",{title:topic.title,body:topic.body,kind:"note",section:"notes"},notes);
  const chats=conversationRepository("guest");
  const old:SavedConversation={id:"old",title:"Прежний",createdAt:at,updatedAt:at,question:"",drafts:[],rows:[
    {id:"q",role:"user",text:"Составь текст"},
    {id:"a",role:"assistant",text:topic.answer+(versions ? " [[S1:0-6]]" : ""),memory:[{id,title:topic.title,via:"assistant",version:1}],
      ...(versions ? {noteSources:[{id,version:1,originRowId:"earlier"}]} : {}),...extra}]};
  await chats.save(old);
  const conversations=[old];
  const addOrigin=async()=>{
    const origin:SavedConversation={...old,id:"background-chat",rows:[
      {id:"background-row",role:"user",text:"Секретный чертёж."}]};
    conversations.push(origin);
    await chats.save(origin);
    const page=await chats.readHistory({currentId:"new",signal:new AbortController().signal,
      conversationIds:[origin.id],canRead:(_owner,id)=>id===origin.id}).next();
    if (page.done) throw new Error("Missing test chat");
    const [source]=historyLinks(page.value.excerpts);
    old.rows[1].historySources=[{...source,originRowId:"only-in-old"}];
    old.rows[1].historyCitations=[];
    await chats.save(old);
    return {origin,source};
  };
  const verifyNotes=jest.fn((refs:ChatNoteSource[])=>verifyNoteSources("guest",refs,notes));
  const currentNotes=(refs:readonly ChatNoteSource[])=>currentNoteSources("guest",refs,notes);
  const bodies:string[]=[];
  const ask=(onRequest?:()=>unknown,allowHistory=true)=>{
    const current={...settings,allowHistory};
    const script:Array<object>=[
      {content:null,tool_calls:[{id:"c1",type:"function",function:{name:"search_conversation_history",
        arguments:JSON.stringify({query:topic.answer.split(".")[0],nextPage:false})}}]},
      {content:"Продолжение. [[H1]]"},
    ];
    if (!allowHistory) script.shift();
    return runDirectAgent({settings:current,prompt:topic.prompt,history:[],lookup:async()=>[],propose:jest.fn(),
      transferAvailable:()=>true,verifyNotes,currentNotes,
      ...historyForTurn({profile:"guest",currentId:"new",settings:current as never,repository:chats,
        signal:new AbortController().signal,active:()=>true,conversations:()=>conversations as never,verifyNotes,currentNotes}),
      transport:(async(_url:string,init:RequestInit)=>{
        bodies.push(String(init.body));
        await onRequest?.();
        return {ok:true,status:200,json:async()=>({choices:[{message:{role:"assistant",...script.shift()}}]})};
      }) as never});
  };
  const change={
    edited:()=>sql.prepare("UPDATE memory_entities SET record_version=2 WHERE id=?").run(id),
    deleted:()=>sql.prepare("UPDATE memory_entities SET record_status='deleted' WHERE id=?").run(id),
    private:()=>sql.prepare("UPDATE memory_entities SET sensitivity='sensitive' WHERE id=?").run(id),
  };
  return {id,ask,bodies,change,verifyNotes,currentNotes,addOrigin,chats,old,close:()=>sql.close()};
}
beforeEach(()=>{authorizeLocalMemorySession();jest.spyOn(connectionSettings,"historyGrantActive").mockResolvedValue(true);});
afterEach(()=>{revokeLocalMemorySession();jest.restoreAllMocks();});

test.each(topics)("X012: an old answer about «$title» is found from a new chat while its note is unchanged",async topic=>{
  const f=await fixture(topic);
  try {
    const result=await f.ask();
    expect(f.bodies[0]).toContain(topic.answer);
    expect(f.bodies[0]).not.toContain("[[S1:0-6]]");
    expect(f.bodies.join()).not.toContain("скрыты от тебя");
    // Neither the note id nor its version is part of the quote.
    expect(f.bodies[0]).not.toContain(f.id);
    // The new answer depends on the same note and on the old message.
    expect(result.noteSources).toEqual([{id:f.id,version:1}]);
    expect(result.historySources).toMatchObject([{conversationId:"old",rowId:"a"}]);
  } finally {f.close();}
});

test.each(topics)("X012: «$title» was edited before the question: the old answer goes with a mark and depends on the present note",async topic=>{
  const f=await fixture(topic);
  try {
    f.change.edited();
    const result=await f.ask();
    expect(f.bodies[0]).toContain(topic.answer);
    expect(f.bodies[0]).toContain("запись изменилась, сверь с ней");
    expect(f.bodies.join()).not.toContain("скрыты от тебя");
    expect(result.noteSources).toEqual([{id:f.id,version:2}]);
  } finally {f.close();}
});

test.each([
  ["a web page",{sources:["https://example.org"]},"ответ по данным из интернета"],
  ["a card",{memoryProposal:true},"к ответу была карточка действия"],
] as Array<[string,Partial<ChatRow>,string]>)("X012: an old answer with %s goes with a mark",async(_name,extra,mark)=>{
  const f=await fixture(topics[0],extra);
  try {
    await f.ask();
    expect(f.bodies[0]).toContain("Лиса");
    expect(f.bodies[0]).toContain(mark);
    expect(f.bodies.join()).not.toMatch(/скрыты от тебя|example\.org/);
  } finally {f.close();}
});

test("X012: an answer about a found photo follows the access to the note of that photo",async()=>{
  for (const closed of [false,true]) {
    const f=await fixture(topics[0],{},false);
    try {
      f.old.rows[1].memory=[{id:f.id,title:"Фото",via:"search",photo:true}];
      f.old.rows[0].text="Что за лодка на фото?";
      f.old.rows[0].photoCount=1;
      await f.chats.save(f.old);
      if (closed) f.change.private();
      const result=await f.ask();
      expect(f.bodies[0]).toContain("к сообщению было приложено фото");
      expect(f.bodies[0].includes("Лиса")).toBe(!closed);
      expect(f.bodies[0].includes("ответ о фото")).toBe(!closed);
      expect(f.bodies[0].includes("запись изменилась")).toBe(false);
      // The question itself says that it was answered.
      expect(f.bodies[0].includes("помощник на это ответил, ответ скрыт от тебя")).toBe(closed);
      if (!closed) expect(result.noteSources).toEqual([{id:f.id,version:1}]);
    } finally {f.close();}
  }
});

test.each([["edited"],["private"]] as const)("X012: inside one chat an answer whose note was %s is marked or named as hidden",async kind=>{
  const f=await fixture(topics[0]);
  try {
    f.change[kind]();
    const bodies:string[]=[];
    await runDirectAgent({settings:{...settings,allowHistory:false},prompt:"Продолжи",lookup:async()=>[],propose:jest.fn(),verifyNotes:f.verifyNotes,currentNotes:f.currentNotes,
      history:[{role:"user",content:"Составь сцену"},{role:"assistant",content:topics[0].answer+" [[S1:0-6]]",noteSources:[{id:f.id,version:1}]}],
      transport:(async(_url:string,init:RequestInit)=>{
        bodies.push(String(init.body));
        return {ok:true,status:200,json:async()=>({choices:[{message:{role:"assistant",content:"Готово"}}]})};
      }) as never});
    expect(bodies[0].includes("Лиса")).toBe(kind==="edited");
    expect(bodies[0]).toContain(kind==="edited" ? "с тех пор изменилась" : "Помощник ответил на это сообщение");
    expect(bodies[0]).not.toContain("[[S1:0-6]]");
  } finally {f.close();}
});

test.each(topics.flatMap(topic=>(["deleted","private"] as const).map(kind=>({...topic,kind}))))(
  "X012: «$title» was $kind before the question: the old answer stays hidden, the model knows",async topic=>{
  const f=await fixture(topic);
  try {
    f.change[topic.kind]();
    const result=await f.ask();
    expect(f.bodies).toHaveLength(2);
    for (const body of f.bodies) {
      expect(body).not.toContain(topic.answer.split(". ")[1]);
      expect(body).not.toContain(topic.title);
      expect(body).toContain(HIDDEN);
    }
    expect(result.noteSources).toBeUndefined();
    expect(result.historySources).toBeUndefined();
  } finally {f.close();}
});

test.each(topics.flatMap(topic=>(["edited","deleted","private"] as const).map(kind=>({...topic,kind}))))(
  "X012: «$title» was $kind during the answer: nothing more is sent or shown",async topic=>{
  const f=await fixture(topic);
  try {
    await expect(f.ask(()=>f.change[topic.kind]())).rejects.toThrow("Повторите вопрос");
    expect(f.bodies).toHaveLength(1);
  } finally {f.close();}
});

test.each(topics)("X012/X017: automatic history does not hide «$title» or give its background a citation",async topic=>{
  const f=await fixture(topic);
  try {
    const {source}=await f.addOrigin();
    const batch=jest.spyOn(f.chats,"readHistorySources");
    const single=jest.spyOn(f.chats,"readHistorySource");
    const result=await f.ask();
    expect(f.bodies[0]).toContain(topic.answer);
    expect(f.bodies.join()).not.toMatch(/Секретный|background-chat|background-row|only-in-old/);
    expect(result.historySources).toEqual([expect.objectContaining({conversationId:"old",rowId:"a"}),source]);
    expect(result.historyCitations).toEqual([1]);
    expect(result.noteSources).toEqual([{id:f.id,version:1}]);
    expect(batch).toHaveBeenCalled();
    expect(single).not.toHaveBeenCalled();
  } finally {f.close();}
});

test.each(["excluded","deleted","edited","note"] as const)(
  "X012: %s evidence behind a match withholds only the affected answer",async kind=>{
  const f=await fixture(topics[0]);
  try {
    const {origin}=await f.addOrigin();
    if(kind==="excluded") origin.excludeFromHistory=true;
    if(kind==="edited") origin.rows[0].text+="Изменение";
    if(kind==="note") f.change.private();
    if(kind==="deleted") await f.chats.remove(origin.id);
    else await f.chats.save(origin);
    f.old.rows[0].text="Лодка из досок";
    await f.chats.save(f.old);
    await f.ask();
    expect(f.bodies.join()).not.toContain("Лиса");
    expect(f.bodies[0]).toContain("Лодка из досок");
    expect(f.bodies[0]).toContain("помощник на это ответил, ответ скрыт от тебя");
    expect(f.bodies[0]).toContain(HIDDEN);
  } finally {f.close();}
});

test.each(["broken","incomplete"] as const)("X012: an answer with a %s list of chats goes with a mark, the readable links stay checked",async kind=>{
  const f=await fixture(topics[0]);
  try {
    const {origin}=await f.addOrigin();
    if(kind==="broken") f.old.rows[1].historySources!.push({...f.old.rows[1].historySources![0],rowId:"gone",version:"bad"});
    if(kind==="incomplete") f.old.rows[1].incompleteHistorySources=true;
    await f.chats.save(f.old);
    await f.ask();
    expect(f.bodies[0]).toContain("Лиса");
    expect(f.bodies[0]).toContain("основание ответа не сохранилось");
    origin.excludeFromHistory=true;
    await f.chats.save(origin);
    f.bodies.length=0;
    await f.ask();
    expect(f.bodies.join()).not.toContain("Лиса");
  } finally {f.close();}
});

test("X012: a background chat revoked during generation stops the next transfer, even without notes",async()=>{
  const f=await fixture(topics[0],{},false);
  try {
    delete f.old.rows[1].memory;
    const {origin}=await f.addOrigin();
    await expect(f.ask(()=>{origin.excludeFromHistory=true;})).rejects.toThrow("Повторите вопрос");
    expect(f.bodies).toHaveLength(1);
    expect(f.bodies[0]).toContain("Лиса");
  } finally {f.close();}
});

test("X017: changing only the saved dependencies of the same text invalidates the excerpt",async()=>{
  const f=await fixture(topics[0]);
  try {
    await f.addOrigin();
    await expect(f.ask(async()=>{
      delete f.old.rows[1].historySources;
      delete f.old.rows[1].historyCitations;
      await f.chats.save(f.old);
    })).rejects.toThrow("Повторите вопрос");
    expect(f.bodies).toHaveLength(1);
    expect(f.bodies[0]).toContain("Лиса");
  } finally {f.close();}
});

test("X017: two matches share one background check and keep their own H numbers",async()=>{
  const f=await fixture(topics[1]);
  try {
    const {source}=await f.addOrigin();
    f.old.rows.push({...f.old.rows[1],id:"later",text:"Инструкция к котлу. Другой вентиль.",historyCitations:[1]});
    await f.chats.save(f.old);
    const batch=jest.spyOn(f.chats,"readHistorySources");
    const result=await f.ask();
    expect(result.historySources).toEqual([expect.objectContaining({rowId:"later"}),expect.objectContaining({rowId:"a"}),source]);
    expect(result.historyCitations).toEqual([1]);
    expect(batch).toHaveBeenCalled();
    for (const [,refs] of batch.mock.calls) expect(refs).toHaveLength(3);
  } finally {f.close();}
});

test.each([
  ["based on a missing chat",{historySources:[{conversationId:"c",rowId:"r",role:"user",version:"a".repeat(64)}]},true],
  ["with a photo of a missing note",{memory:[{id:"p",title:"Фото",via:"search",photo:true}]},true],
] as Array<[string,Partial<ChatRow>,boolean]>)("X012: an old answer %s stays hidden and is counted",async(_name,extra,versions)=>{
  const f=await fixture(topics[0],extra,versions);
  try {
    await f.ask();
    expect(f.bodies.join()).not.toContain("Лиса");
    expect(f.bodies[0]).toContain(HIDDEN);
  } finally {f.close();}
});

test.each([
  ["without note versions",{},false,false],
  ["with a broken version, whose note is known",{noteSources:[{id:"x",version:0}]},true,false],
  ["without any trace of its notes",{noteSources:[],memory:undefined},true,true],
  ["that is a summary of a chat",{dialogueSummary:{scope:"all"}},true,false],
] as Array<[string,any,boolean,boolean]>)("X012: an old answer %s reaches the model until its note is closed",async(_name,extra,versions,lost)=>{
  const f=await fixture(topics[0],extra,versions);
  try {
    const result=await f.ask();
    expect(f.bodies[0]).toContain("Лиса");
    expect(f.bodies[0]).not.toContain(HIDDEN);
    expect(f.bodies[0].includes("основание ответа не сохранилось")).toBe(lost);
    if(extra.dialogueSummary) expect(f.bodies[0]).toContain("итог прежнего диалога");
    if(lost) return;
    expect(result.noteSources).toEqual([{id:f.id,version:1}]);
    f.change.private();
    f.bodies.length=0;
    await f.ask();
    expect(f.bodies.join()).not.toContain("Лиса");
    expect(f.bodies[0]).toContain(HIDDEN);
  } finally {f.close();}
});

test("a chat with large old photos inside is still searched, without the photos",async()=>{
  const f=await fixture(topics[0]);
  try {
    f.old.rows[0]={...f.old.rows[0],text:"Лодка из досок",attachments:[{id:"p",name:"p.jpg",mime:"image/jpeg",kind:"image",data:"A".repeat(2_500_000),size:9}]};
    await f.chats.save(f.old);
    await f.ask();
    expect(f.bodies[0]).toContain("Лиса");
    expect(f.bodies[0]).toContain("к сообщению было приложено фото");
    expect(f.bodies[0]).not.toContain("AAAAAAAA");
    expect(f.bodies[0]).not.toContain("проверены частично");
  } finally {f.close();}
});

test("X012: an Inbox review is only named as hidden, and past chats that are off are not read",async()=>{
  const inbox=await fixture(topics[0],{inboxTriageResult:true});
  try {
    await inbox.ask();
    expect(inbox.bodies.join()).not.toContain("Лиса");
    expect(inbox.bodies[0]).toContain(HIDDEN);
  } finally {inbox.close();}
  const off=await fixture(topics[0]);
  try {
    await off.ask(undefined,false);
    expect(off.bodies.join()).not.toMatch(/Лиса|скрыты от тебя/);
    expect(off.verifyNotes).not.toHaveBeenCalled();
  } finally {off.close();}
});

test("an answer on a closed calendar stays in the chat and leaves the model: this chat, other chats, damaged sources",async()=>{
  const event={calendarSources:[{id:"work"}]};
  const f=await fixture(topics[0],event);
  const open=(closedCalendarIds:string[],enabled=true)=>saveCalendarAccess("guest",{enabled,closedCalendarIds});
  const sameChat=async(rows:ChatRow[])=>{
    const restored=parseConversation(JSON.stringify({...f.old,rows}))!;
    const {history}=prepareTurnHistory({...restored,busy:false,progress:""},"Что ещё?");
    let body="";
    await runDirectAgent({settings,prompt:"Что ещё?",history,lookup:async()=>[],propose:jest.fn(),verifyNotes:f.verifyNotes,currentNotes:f.currentNotes,
      calendarsClosed:sources=>calendarsClosed("guest",sources),
      transport:(async(_url:string,init:RequestInit)=>{body=String(init.body);
        return {ok:true,status:200,json:async()=>({choices:[{message:{role:"assistant",content:"Ответ"}}]})};}) as never});
    expect(restored.rows[1].text).toContain("Лиса");
    return body;
  };
  try {
    await open(["home"]);
    await f.ask();
    expect(f.bodies.splice(0).join()).toContain("Лиса");
    expect(await sameChat(f.old.rows)).toContain("Лиса");
    for (const closed of [()=>open(["work"]),()=>open([],false)]) {
      await closed();
      await f.ask();
      expect(f.bodies.splice(0).join()).not.toContain("Лиса");
      const body=await sameChat(f.old.rows);
      expect(body).not.toContain("Лиса");
      expect(body).toContain("Ответ скрыт от тебя");
    }
    await open([]);
    expect(await sameChat([f.old.rows[0],{...f.old.rows[1],calendarSources:[{}] as never}])).not.toContain("Лиса");
  } finally {f.close();}
});
