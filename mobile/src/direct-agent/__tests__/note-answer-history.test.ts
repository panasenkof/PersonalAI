/** Old answers based on notes, found from another chat. The real conversation
 * repository, history search, note versions and agent over one SQLite file.
 * Only the model's replies are scripted. */
import {testModel} from "../../test-support/connection";
import {saveApprovedNote,verifyNoteSources} from "../memory";
import {SqliteMemoryRepository} from "../../local-memory/repository";
import {authorizeLocalMemorySession,revokeLocalMemorySession,SCHEMA_SQL,withLocalMemoryDatabase} from "../../local-memory/storage";
import {conversationRepository,type ChatNoteSource,type ChatRow,type SavedConversation} from "../conversations";
import {historyForTurn} from "../history-search";
import {runDirectAgent} from "../engine";
import * as connectionSettings from "../settings";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_algorithm:string,value:string)=>
    require("node:crypto").createHash("sha256").update(value).digest("hex"),
}));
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
  const verifyNotes=jest.fn((refs:ChatNoteSource[])=>verifyNoteSources("guest",refs,notes));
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
      transferAvailable:()=>true,verifyNotes,
      ...historyForTurn({profile:"guest",currentId:"new",settings:current as never,repository:chats,
        signal:new AbortController().signal,active:()=>true,conversations:()=>[old] as never,verifyNotes}),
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
  return {id,ask,bodies,change,verifyNotes,close:()=>sql.close()};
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

test.each(topics.flatMap(topic=>(["edited","deleted","private"] as const).map(kind=>({...topic,kind}))))(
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

test.each([
  ["without note versions",{},false],
  ["with a broken version",{noteSources:[{id:"x",version:0}]},true],
  ["also based on another chat",{historySources:[{conversationId:"c",rowId:"r",role:"user",version:"a".repeat(64)}]},true],
  ["also based on a web page",{sources:["https://example.org"]},true],
  ["with a photo",{memory:[{id:"p",title:"Фото",via:"search",photo:true}]},true],
] as Array<[string,Partial<ChatRow>,boolean]>)("X012: an old answer %s stays hidden and is counted",async(_name,extra,versions)=>{
  const f=await fixture(topics[0],extra,versions);
  try {
    await f.ask();
    expect(f.bodies.join()).not.toContain("Лиса");
    expect(f.bodies[0]).toContain(HIDDEN);
  } finally {f.close();}
});

test("X012: an Inbox review leaves no trace, and past chats that are off are not read",async()=>{
  const inbox=await fixture(topics[0],{inboxTriageResult:true});
  try {
    await inbox.ask();
    expect(inbox.bodies.join()).not.toMatch(/Лиса|скрыты от тебя/);
  } finally {inbox.close();}
  const off=await fixture(topics[0]);
  try {
    await off.ask(undefined,false);
    expect(off.bodies.join()).not.toMatch(/Лиса|скрыты от тебя/);
    expect(off.verifyNotes).not.toHaveBeenCalled();
  } finally {off.close();}
});
