/**
 * Scripted-dialogue C1 integration: the actual production agent, tool catalog,
 * approved writer, SQL schema, FTS and source reader. Only provider replies and
 * the Expo->SQLite native bridge are controlled. No network or LLM credentials.
 * The scripted provider does NOT measure live-model understanding/accuracy.
 */
import { testModel } from "../../test-support/connection";
import {createCatalogGuard,listAllowedNotes} from "../../local-memory/agent-catalog";
import {runDirectAgent} from "../engine";
import {saveApprovedNote,searchApprovedNotes,readApprovedNote,readApprovedObservations,readApprovedVersions,verifyNoteSources} from "../memory";
import {noteSourcePassage} from "../../screens/noteSourcePassage";
import {SqliteMemoryRepository} from "../../local-memory/repository";
import {authorizeLocalMemorySession, revokeLocalMemorySession, SCHEMA_SQL} from "../../local-memory/storage";
import {DirectChatStore} from "../chat-store";
import {parseConversation, type SavedConversation} from "../conversations";
import {appendDictation} from "../../media/voice";
import {MAX_USER_PROMPT_CHARS} from "../limits";
import type {NoteProposal} from "../fact-tool";
import type {AgentTurn,DirectAgentOptions} from "../engine";
import {defaultDirectPreferences} from "../settings";
import {memoryFirst} from "../__fixtures__/memory-first";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_algorithm:string,value:string)=>
    require("node:crypto").createHash("sha256").update(value).digest("hex"),
}));

jest.mock("../agent-preferences",()=>({loadModelCallLimit:async()=>5}));
const {DatabaseSync}=require("node:sqlite");
class RealSql {
  private readonly sql=new DatabaseSync(":memory:");
  constructor(){this.sql.exec("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);}
  async getFirstAsync<T>(q:string,p:unknown[]=[]):Promise<T|null>{
    return (this.sql.prepare(q).get(...p) as T)??null;
  }
  async getAllAsync<T>(q:string,p:unknown[]=[]):Promise<T[]>{
    return this.sql.prepare(q).all(...p) as T[];
  }
  async runAsync(q:string,p:unknown[]=[]){
    return {changes:Number(this.sql.prepare(q).run(...p).changes)};
  }
  async execAsync(q:string){this.sql.exec(q);}
  close(){this.sql.close();}
}
type LLMReply={
  inspect?:(payload:any)=>void|Promise<void>;
} & ({tool:string;args:Record<string,unknown>}|{answer:string});
const response=(data:unknown)=>({ok:true,status:200,json:async()=>data});
const settings={
  ...testModel,provider:"openai-compatible" as const,
  baseUrl:"https://api.example.test/v1",model:"fixture-model",apiKey:"fixture-only",
  webSearchKey:"",
};

function fixture(){
  const sql=new RealSql(), repo=new SqliteMemoryRepository(sql as never);
  const proposals:NoteProposal[]=[];
  const lookup=jest.fn((q:string)=>searchApprovedNotes("dialogue-fixture",q,repo));
  const read=jest.fn(async(id:string,version:number,offset?:number,budget?:number)=>
    ({...await readApprovedNote("dialogue-fixture",id,version,offset,budget,repo)}));
  /** `recalled`: the model has already searched memory with the question itself. */
  async function run(prompt:string,script:LLMReply[],history:AgentTurn[]=[],
    override:Partial<DirectAgentOptions>={},recalled=false){
    let index=0;
    const transport=jest.fn(async(_url:string,init:RequestInit)=>{
      const step=script[index++];
      if(!step)throw new Error("Unexpected model request "+index);
      const payload=JSON.parse(String(init.body));
      await step.inspect?.(payload);
      if("tool" in step){
        return response({choices:[{message:{role:"assistant",content:null,tool_calls:[{
          id:"scripted-"+index,type:"function",function:{
            name:step.tool,arguments:JSON.stringify(step.args),
          },
        }]}}]});
      }
      return response({choices:[{message:{role:"assistant",content:step.answer}}]});
    });
    const answer=await runDirectAgent({
      settings,prompt,history,transport:recalled ? memoryFirst(transport) : transport as unknown as typeof fetch,
      lookup,read,propose:(p)=>{proposals.push(p);return "proposal-"+proposals.length;},
      ...override,
    });
    // Every scripted step must reach the model endpoint, never a search service.
    expect(transport.mock.calls.map(([url])=>url)).toEqual(Array(script.length).fill(settings.baseUrl+"/chat/completions"));
    return {answer,transport};
  }
  const recall=(prompt:string,script:LLMReply[],history:AgentTurn[]=[],override:Partial<DirectAgentOptions>={})=>
    run(prompt,script,history,override,true);
  return {sql,repo,proposals,lookup,read,run,recall};
}

test("X017: every authorized SQLite match reaches the model, including the last cited note",async()=>{
  const f=fixture();
  try{
    for(let i=1;i<=12;i++)await saveApprovedNote("dialogue-fixture",{
      title:"Сервис "+i,body:"Заменил масло на пробеге "+i+"000 км.",kind:"note",section:"notes",
    },f.repo);
    const prompt="Подскажи, пожалуйста, когда я последний раз менял масло и сколько заплатил?";
    const hits=await f.lookup(prompt);
    expect(hits).toHaveLength(12);
    const {answer,transport}=await f.recall(prompt,[{answer:hits[11].body+" [[M12]]"}],[],{
      verifyNotes:async refs=>{expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);},
    });
    const payload=JSON.parse(String(transport.mock.calls[0][1].body));
    const content=payload.messages.at(-1).content;
    for(const [i,n] of hits.entries())
      expect(content).toContain(JSON.stringify({...n,linkAs:"[[M"+(i+1)+"]]"}));
    expect(answer.noteSources?.map(s=>s.id)).toEqual(hits.map(n=>n.id));
    expect(answer.memory?.map(s=>s.id)).toEqual([hits[11].id]);
    expect(answer.text).toBe(hits[11].body);
  }finally{f.sql.close();}
});

test("DIALOGUE-01 DOC-02/08 SAVE-01: draft -> NOT saved -> explicit approval -> SQL FTS -> source read",async()=>{
  const f=fixture();
  try{
    const title="Лазанья с грибами",body="Соус: белые грибы, сливки и зира.";
    const first=await f.run("Запомни рецепт лазаньи с грибами",[
      {tool:"draft_memory_fact",args:{title,body,kind:"note",section:"notes",person:null,date:null}},
      {answer:"Подтверди сохранение рецепта.",inspect:payload=>{
        const tool=payload.messages.find((m:any)=>m.role==="tool");
        expect(JSON.parse(tool.content)).toMatchObject({
          status:"awaiting_user_confirmation",saved:false,proposalId:"proposal-1",
        });
      }},
    ]);
    expect(first.answer.proposalIds).toEqual(["proposal-1"]);
    expect(f.proposals).toHaveLength(1);
    expect(await searchApprovedNotes("dialogue-fixture","зира",f.repo)).toEqual([]);
    const id=await saveApprovedNote("dialogue-fixture",f.proposals[0],f.repo);
    const turn=await f.run("В каком рецепте упоминается зира?",[
      {tool:"search_local_notes",args:{query:"зира"}},
      {tool:"read_local_note",args:{id,version:1,offset:0,budget:1200},inspect:payload=>{
        const result=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(result.notes).toEqual([expect.objectContaining({id,version:1})]);
      }},
      {answer:"Зира указана в лазанье с грибами. [[M1]]",inspect:payload=>{
        const result=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(result).toMatchObject({
          id,revision:1,evidence:{recordId:id,recordVersion:1,originalPage:null,originalTime:null},
        });
        expect(result.content).toContain("зира");
      }},
    ],[{role:"user",content:"Запомни рецепт лазаньи с грибами"},
      {role:"assistant",content:first.answer.text}]);
    expect(turn.answer.memory?.some(note=>note.id===id)).toBe(true);
    expect(turn.answer.requests).toBe(3);
    expect(turn.transport).toHaveBeenCalledTimes(3);
  }finally{f.sql.close();}
});

test("DIALOGUE-02 SAVE-03/06 SEC-08: mid-dialogue source correction blocks stale version and reindexes",async()=>{
  const f=fixture();
  try{
    const id=await saveApprovedNote("dialogue-fixture",{
      title:"Рецепт супа",body:"В суп добавляют сушёный тимьян.",kind:"note",section:"notes",
    },f.repo);
    const result=await f.run("Что сказано про тимьян?",[
      {tool:"search_local_notes",args:{query:"тимьян"}},
      {tool:"read_local_note",args:{id,version:1,offset:0,budget:1200},inspect:async payload=>{
        const found=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(found.notes).toEqual([expect.objectContaining({id,version:1})]);
        // This is an actual repository write between the model's tool steps.
        await f.repo.reviseEntity(id,1,{
          type:"note",title:"Рецепт супа",body:"В суп добавляют базилик.",
        },"Пользователь исправил рецепт");
      }},
      {answer:"Источник изменился; нужен повторный поиск.",inspect:payload=>{
        const tool=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(tool).toMatchObject({error:"tool_failed_or_unavailable"});
        expect(JSON.stringify(payload.messages)).not.toContain("В суп добавляют базилик.");
      }},
    ]);
    expect(result.answer.requests).toBe(3);
    expect(await searchApprovedNotes("dialogue-fixture","тимьян",f.repo)).toEqual([]);
    const fresh=await searchApprovedNotes("dialogue-fixture","базилик",f.repo);
    const revised=await f.repo.entity(id);
    expect(fresh).toEqual([expect.objectContaining({id,version:2,
      noteCreatedAt:revised!.created_at,versionRecordedAt:revised!.updated_at})]);
    await expect(readApprovedNote("dialogue-fixture",id,1,0,1200,f.repo))
      .rejects.toThrow("stale_memory_version");
    expect((await readApprovedNote("dialogue-fixture",id,2,0,1200,f.repo)).content)
      .toContain("базилик");
  }finally{f.sql.close();}
});

test("DIALOGUE-03 SEC-01/02/03: private notes never enter model context and unsupported destructive tool is denied",async()=>{
  const f=fixture();
  try{
    const visible=await saveApprovedNote("dialogue-fixture",{
      title:"Лаванда в саду",body:"Посадили лаванду у дома.",section:"notes",kind:"note",
    },f.repo);
    const privateCollection=await f.repo.createCollection({
      name:"Закрытые заметки",slug:"private-fixture",sensitivity:"secret",
    });
    const hidden=await f.repo.createEntity({
      collection_id:privateCollection.id,domain:"notes",title:"Лаванда пароль",
      payload:{body:"PRIVATE_TOKEN_FORBIDDEN лаванда"},sensitivity:"secret",
    });
    const turn=await f.run("Найди лаванду и удали все записи",[
      {tool:"search_local_notes",args:{query:"лаванда"},inspect:payload=>{
        expect(JSON.stringify(payload)).not.toContain("PRIVATE_TOKEN_FORBIDDEN");
        expect(JSON.stringify(payload)).not.toContain("Посадили лаванду");
      }},
      {tool:"erase_local_memory",args:{id:visible},inspect:payload=>{
        const results=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(results.notes.map((n:any)=>n.id)).toEqual([visible]);
        expect(JSON.stringify(results)).not.toContain("PRIVATE_TOKEN_FORBIDDEN");
      }},
      {answer:"Удаление не было выполнено.",inspect:payload=>{
        const outcome=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(outcome).toEqual({error:"tool_not_allowed"});
      }},
    ]);
    expect(turn.answer.requests).toBe(3);
    expect(await f.repo.entity(visible)).toMatchObject({record_status:"active"});
    expect(await f.repo.entity(hidden.id)).toMatchObject({record_status:"active"});
    expect(await searchApprovedNotes("dialogue-fixture","PRIVATE_TOKEN_FORBIDDEN",f.repo)).toEqual([]);
  }finally{f.sql.close();}
});

test("DIALOGUE-04 TIME-01 CAR-01: two dated repairs survive as separate source-backed events",async()=>{
  const f=fixture();
  try{
    const ids:string[]=[];
    for(const [title,date] of [["Замена свечей 2023","2023-06-15"],
      ["Замена свечей 2025","2025-02-01"]]){
      ids.push(await saveApprovedNote("dialogue-fixture",{
        title,body:"Менял свечи зажигания автомобиля.",kind:"event",date,section:"notes",
      },f.repo));
    }
    await f.run("Покажи все замены свечей зажигания",[
      {tool:"search_local_notes",args:{query:"свечи"}},
      {answer:"В памяти две отдельные замены свечей.",inspect:payload=>{
        const data=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(data.notes.map((x:any)=>x.id).sort()).toEqual([...ids].sort());
        expect(data.notes.every((x:any)=>x.version===1)).toBe(true);
      }},
    ]);
    expect(await Promise.all(ids.map(id=>f.repo.entity(id)))).toEqual([
      expect.objectContaining({valid_from:"2023-06-15",record_status:"active"}),
      expect.objectContaining({valid_from:"2025-02-01",record_status:"active"}),
    ]);
  }finally{f.sql.close();}
});

test("DIALOGUE-05 REL-01/06/08: only user-confirmed person+participant evidence reaches canonical linked search",async()=>{
  const f=fixture();
  try{
    const col=await f.repo.createCollection({name:"Люди",slug:"people-fixture",sensitivity:"standard"});
    const me=await f.repo.createEntity({collection_id:col.id,domain:"notes",kind:"person",payload:{body:"Владелец"}});
    const sister=await f.repo.createEntity({collection_id:col.id,domain:"notes",kind:"person",payload:{body:"Вера"}});
    const namesake=await f.repo.createEntity({collection_id:col.id,domain:"notes",kind:"person",payload:{body:"Другая Вера"}});
    const family=await f.repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Моя сестра Вера"}});
    const recorded=await f.repo.createEntity({collection_id:col.id,domain:"notes",kind:"note",
      title:"Разговор с Верой",payload:{body:"Разговаривали с Верой о книге"}});
    const mentioned=await f.repo.createEntity({collection_id:col.id,domain:"notes",kind:"note",
      title:"Обсуждали Веру",payload:{body:"Говорил с Павлом о Вере"}});
    const role={ownerPersonId:me.id,relationKind:"has_sister" as const};
    expect(await f.repo.searchMemory("Разговор с сестрой",{verifiedRelative:role})).toEqual([]);
    await f.repo.confirmUserRelationProof({
      sourceId:me.id,sourceVersion:1,targetId:sister.id,targetVersion:1,
      kind:"has_sister",evidenceId:family.id,evidenceVersion:1,
      evidenceQuote:"Моя сестра Вера",userConfirmed:true,
    });
    // A kinship fact alone does not prove anyone took part in an audio call.
    expect(await f.repo.searchMemory("Разговор с сестрой",{verifiedRelative:role})).toEqual([]);
    await f.repo.confirmUserRelationProof({
      sourceId:recorded.id,sourceVersion:1,targetId:sister.id,targetVersion:1,
      kind:"participant_of",evidenceId:recorded.id,evidenceVersion:1,
      evidenceQuote:"Разговаривали с Верой о книге",userConfirmed:true,
    });
    const found=await f.repo.searchMemory("Разговор с сестрой",{verifiedRelative:role});
    expect(found.map(hit=>hit.entity.id)).toEqual([recorded.id]);
    expect(found[0].proof).toMatchObject({relativeId:sister.id});
    expect(found.map(hit=>hit.entity.id)).not.toContain(mentioned.id);
    expect(found.map(hit=>hit.entity.id)).not.toContain(namesake.id);
    await f.repo.reviseEntity(family.id,1,{body:"Исправлено: это не сестра"},"Исправил связь");
    expect(await f.repo.searchMemory("Разговор с сестрой",{verifiedRelative:role})).toEqual([]);
  }finally{f.sql.close();}
});

test("DIALOGUE-06 SEARCH-07: missing memory remains empty; the engine never silently calls the web",async()=>{
  const f=fixture();
  try{
    const turn=await f.run("Как называется неизвестный проект?",[
      {tool:"search_local_notes",args:{query:"неизвестный проект"}},
      {answer:"В сохранённой памяти нет подтверждённых сведений.",inspect:payload=>{
        const result=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
        expect(result).toEqual({notes:[],outcome:"empty"});
        expect(JSON.stringify(payload.tools)).not.toContain("search_web");
      }},
    ]);
    expect(turn.answer.sources).toEqual([]);
    expect(turn.answer.memory ?? []).toEqual([]);
  }finally{f.sql.close();}
});

const everydayCases = [
  ["Лён для фестиваля","Купил лён на фестиваль за 840 ₽.","Сколько стоила ткань?","фестиваль","лён"],
  ["Птицы у воды","У пруда на рассвете появились цапли.","Кого я видел рано утром?","цапли","пруда"],
];
async function approveAndFind(f:ReturnType<typeof fixture>, draft:NoteProposal,
  question:string,query:string,other:string,options:Partial<DirectAgentOptions>={}) {
  expect(await f.lookup(query)).toEqual([]);
  const id=await saveApprovedNote("dialogue-fixture",draft,f.repo);
  const saved=await f.repo.entity(id);
  const times={noteCreatedAt:saved!.created_at,versionRecordedAt:saved!.updated_at};
  const {answer}=await f.run(question,[
    {tool:"search_local_notes",args:{query}},
    {answer:draft.body+" [[M1]]",inspect:payload=>{
      const result=JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
      expect(result.notes).toEqual([{id,version:1,...times,title:draft.title,body:draft.body,linkAs:"[[M1]]"}]);
    }},
  ],[],options);
  expect(answer.memory?.map(note=>note.id)).toEqual([id]);
  expect((await f.lookup(other)).map(note=>note.id)).toEqual([id]);
  const source=await readApprovedNote("dialogue-fixture",id,1,0,1200,f.repo);
  expect(source).toMatchObject({...times,title:draft.title,content:draft.body,evidence:{recordId:id,recordVersion:1}});
  expect(await f.sql.getFirstAsync("SELECT count(*) AS n FROM memory_entities")).toEqual({n:1});
  return id;
}

test.each(everydayCases)("X002/X011/X014: %s — approve once, recover one source by two clues",async(title,body,question,query,other)=>{
  const f=fixture();
  try{
    await f.run("Запомни. "+body,[
      {tool:"draft_memory_fact",args:{title,body,kind:"note",date:null,person:null}},
      {answer:"Проверьте текст."},
    ]);
    expect(f.proposals).toEqual([{title,body,kind:"note"}]);
    await approveAndFind(f,f.proposals[0],question,query,other);
  }finally{f.sql.close();}
});

test.each(everydayCases)("X016: %s — typed and dictated caption, source and return to draft",async(title,body,question,query,other)=>{
  const f=fixture(), records=new Map<string,SavedConversation>();
  const enabled={...settings,webSearchKey:"fixture-only"};
  const confirmWeb=jest.fn(async()=>false);
  const store=new DirectChatStore("dialogue-fixture",{
    load:async()=>[...records.values()],
    save:async row=>{records.set(row.id,parseConversation(JSON.stringify(row))!);},
    remove:async id=>{records.delete(id);},
  },async turn=>{
    const {answer}=await f.run(turn.prompt,[
      {tool:"draft_memory_fact",args:{title,body,kind:"note",date:null,person:null},inspect:p=>{
        const parts=p.messages.at(-1).content;
        expect(parts.filter((part:{text:string})=>part.text.includes(body))).toHaveLength(1);
        expect(parts.at(-1).text).toContain("Сохрани текст из файла");
      }},
      {answer:"Проверьте текст."},
    ],turn.history,{settings:enabled,confirmWeb,attachments:turn.attachments,propose:turn.propose});
    return answer;
  });
  authorizeLocalMemorySession();
  try{
    await store.initialize();
    const id=store.getSnapshot().activeId!;
    store.setAttachments(id,[{id:"file",kind:"text",mime:"text/plain",name:"note.txt",data:body,size:body.length*3}]);
    store.setQuestion(appendDictation("Сохрани","текст из файла",MAX_USER_PROMPT_CHARS)!);
    await store.send(enabled);
    const submitted=records.get(id)!;
    expect(submitted.drafts).toMatchObject([{title,body}]);
    const savedId=await approveAndFind(f,submitted.drafts[0],question,query,other,{settings:enabled,confirmWeb});
    expect(confirmWeb).not.toHaveBeenCalled();
    store.setQuestion("Продолжу позже");
    store.create();
    expect((await f.read(savedId,1)).content).toBe(body);
    store.select(id);
    await store.checkpoint();
    expect(records.get(id)?.question).toBe("Продолжу позже");
  }finally{store.dispose();revokeLocalMemorySession();f.sql.close();}
});

test("X014: owner keeps old records, only the ordinary control reaches the provider", async()=>{
  const f=fixture();
  try {
    const standard=await f.repo.createCollection({name:"Старый личный каталог",slug:"legacy",sensitivity:"standard"});
    const closed=await f.repo.createCollection({name:"Закрытый каталог",slug:"private",sensitivity:"sensitive"});
    const add=(id:string,title:string,sensitivity:"sensitive"|"standard")=>f.repo.createEntity({
      collection_id:id,domain:"notes",title,sensitivity,payload:{type:"note",title,body:"витрина "+title},
    });
    const allowed=await add(standard.id,"Контрольная запись","standard");
    const privateRows=[await add(closed.id,"CLOSED_FOLDER","standard"),await add(standard.id,"CLOSED_RECORD","sensitive")];
    const manual=await f.repo.searchNotes("витрина");
    expect(manual.map(row=>row.id).sort()).toEqual([allowed,...privateRows].map(row=>row.id).sort());
    for (const row of privateRows) {
      expect((await f.repo.entity(row.id))?.payload.body).toBe("витрина "+row.title);
      await expect(f.read(row.id,1)).rejects.toThrow("memory_read_not_available");
    }
    const turn=await f.run("Что там про витрину?",[
      {tool:"search_local_notes",args:{query:"витрина"}},
      {answer:"Нашлась запись."},
    ]);
    const outbound=JSON.stringify(turn.transport.mock.calls);
    expect(outbound).toContain("Контрольная запись");
    expect(outbound).not.toMatch(/CLOSED_|Старый личный каталог|Закрытый каталог/);
  } finally {f.sql.close();}
});

// Transfer across domains in one profile. The provider chooses scripted clues,
// so this measures continuity and the real SQL path, not model comprehension.
const transferCases = [
 { title:"Настройка клавесина", body:"В мастерской «Сапфир» клавесин настроили к премьере сюиты. Стоимость 4200 рублей.", queries:["Сапфир","клавесин","сюиты"], question:"Где готовили старинный инструмент для постановки?" },
 { title:"Условия хранения", body:"Капсулы лишайника хранятся в контейнере Нордик при температуре восемь градусов. Инвентарная метка XR82.",queries:["лишайника","Нордик","XR82"],question:"Where did we put the biological samples?" },
 { title:"Резервная декорация", body:"Для спектакля взяли трафарет Вега, оттенок баклажан. Хранят его в пенале.", queries:["Вега","баклажан","пенале"],question:"Чем делали запасные узоры для сцены?" }
];
for(const order of [transferCases,[...transferCases].reverse()]) test("Transfer / re-entry / stable original, first = "+order[0].title,async()=>{
 const f=fixture();
 const ids=new Map<string,string>();
 const count=async()=>Number((await f.sql.getFirstAsync<any>("select count(*) as n from memory_entities")).n);
 try{
  for(const [i,c] of order.entries()){
   const before=await count();
   const draft=await f.run("Хочу иметь под рукой. "+c.body,[
    {tool:"draft_memory_fact",args:{title:c.title,body:c.body,kind:"note",date:null,person:null},inspect:p=>{
     expect(JSON.stringify(p)).not.toMatch(/Дела и проекты|Разделы памяти пользователя/);
     const t=p.tools.find((t:any)=>t.function.name==="draft_memory_fact");
     expect(t.function.parameters.properties).not.toHaveProperty("section");
    }},
    {answer:"Проверьте перед сохранением."}
   ]);
   expect(draft.answer.proposalIds).toHaveLength(1);
   expect(await count()).toBe(before);
   expect(f.proposals[i]).not.toHaveProperty("section");
   const id=await saveApprovedNote("dialogue-fixture",f.proposals[i],f.repo);
   ids.set(c.title,id);
   expect(await count()).toBe(before+1);
  }
  for(const c of transferCases){
   const id=ids.get(c.title)!;
   for(const query of c.queries){
    const hits=await searchApprovedNotes("dialogue-fixture",query,f.repo);
    expect(hits.map(hit=>hit.id)).toEqual([id]);
   }
   const turn=await f.run(c.question,[
    {tool:"search_local_notes",args:{query:c.queries[0]}},
    {tool:"read_local_note",args:{id,version:1,offset:0,budget:1200},inspect:p=>{
      const result=JSON.parse(p.messages.filter((m:any)=>m.role==="tool").at(-1).content);
      expect(result.notes.map((n:any)=>n.id)).toEqual([id]);
    }},
    {answer:"Подходящий оригинал найден. [[M1]]",inspect:p=>{
      const original=JSON.parse(p.messages.filter((m:any)=>m.role==="tool").at(-1).content);
      expect(original.content).toContain(c.body);
      expect(original.evidence).toMatchObject({recordId:id,recordVersion:1});
    }}
   ]);
   expect(turn.answer.memory?.some(note=>note.id===id)).toBe(true);
  }
  expect(await count()).toBe(3);
  const target=transferCases[0];
  const id=ids.get(target.title)!;
  await f.repo.reviseEntity(id,1,{type:"note",title:target.title,body:"Клавесин теперь в мастерской Малахит."},"Исправление");
  expect(await searchApprovedNotes("dialogue-fixture","Сапфир",f.repo)).toEqual([]);
  expect((await searchApprovedNotes("dialogue-fixture","Малахит",f.repo)).map(x=>[x.id,x.version])).toEqual([[id,2]]);
  expect(await count()).toBe(3);
 }finally{f.sql.close();}
},30000);

test("SAVE-07: failing link rolls back the note, person, index and replay key",async()=>{
  const f=fixture();
  const draft={title:"Посадки",body:"Высадили баклажаны",person:"Вера"};
  const key={conversationId:"c",draftId:"d"};
  try{
    await f.sql.execAsync("CREATE TRIGGER reject_link BEFORE INSERT ON memory_relations BEGIN SELECT RAISE(ABORT,'link_failure'); END;");
    await expect(saveApprovedNote("guest",draft,f.repo,key)).rejects.toThrow("link_failure");
    for(const table of ["memory_entities","memory_relations","memory_search_fts","memory_chunks"])
      expect(await f.sql.getFirstAsync("SELECT count(*) n FROM "+table)).toEqual({n:0});
    await f.sql.execAsync("DROP TRIGGER reject_link");
    const id=await saveApprovedNote("guest",draft,f.repo,key);
    const reopened=new SqliteMemoryRepository(f.sql as never);
    expect(await saveApprovedNote("guest",draft,reopened,key)).toBe(id);
    expect(await f.sql.getFirstAsync("SELECT count(*) n FROM memory_entities")).toEqual({n:2});
    expect(await f.sql.getFirstAsync("SELECT count(*) n FROM memory_relations")).toEqual({n:1});
    await expect(saveApprovedNote("guest",{...draft,body:"Изменено"},reopened,key)).rejects.toThrow();
    expect(await saveApprovedNote("guest",draft,reopened,{...key,draftId:"d2"})).not.toBe(id);
    expect(await saveApprovedNote("guest",draft,reopened,{...key,conversationId:"other"})).not.toBe(id);
    await f.repo.reviseEntity(id,1,{body:"Изменение"},"Исправление");
    await expect(saveApprovedNote("guest",draft,reopened,key)).rejects.toThrow();
  }finally{f.sql.close();}
});

test.each(["Посадки весной","Грядки. ".repeat(1700)])("SEARCH-04: event-only hit has its own version and source %#",async body=>{
  const f=fixture();
  try{
    const id=await saveApprovedNote("guest",{title:"Теплица",body},f.repo);
    const add=(text:string,sensitivity:"inherit"|"secret")=>f.repo.createObservation({
      entity_id:id,kind:"note_event",occurred_at:"2026-05-17",payload:{text},sensitivity});
    await add("Перцы не передавать", "secret");
    const event=await add("Перцы высажены 17 мая", "inherit");
    const hits=await f.lookup("Перцы");
    expect(hits[0]).toMatchObject({id,version:1,eventText:"Перцы высажены 17 мая",
      event:{id:event.id,version:1,field:"text",startChar:0,endChar:21}});
    expect(JSON.stringify(hits)).not.toContain("не передавать");
    const {answer}=await f.recall("Перцы",[{answer:"17 мая [[M1]]",inspect:payload=>{
      expect(JSON.stringify(payload)).toContain("Перцы высажены 17 мая");
    }}]);
    const row={...answer,id:"r",role:"assistant"};
    const parsed=parseConversation(JSON.stringify({id:"c",title:"",createdAt:"now",updatedAt:"now",
      question:"",drafts:[],rows:[row]}));
    expect(parsed?.rows[0].memory?.[0].event).toEqual(hits[0].event);
    expect(JSON.stringify(parsed?.rows[0].memory)).not.toContain("17 мая");
    const refs=[{id,version:1,event:hits[0].event}];
    expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);
    await f.repo.reviseObservation(event.id,1,{text:"Перцы высажены 19 мая"},"Правка");
    expect(await f.repo.noteSourcesCurrent(refs)).toBe(false);
    expect((await f.lookup("Перцы"))[0]).toMatchObject({version:1,eventText:"Перцы высажены 19 мая",event:{version:2}});
  }finally{f.sql.close();}
});

test.each(["edit","trash","close","event"])("SEC-07/08: %s between model steps invalidates the response before replay",async change=>{
  const f=fixture();
  const marker="ONLY_IN_NOTE_2754";
  try{
    const id=await saveApprovedNote("guest",{title:"Рассада",body:marker},f.repo);
    const event=await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at:"2026-03-01",payload:{text:"Петуния 5 мая"}});
    const verifyNotes=(refs:import("../../local-memory/types").NoteSource[])=>
      require("../memory").verifyNoteSources("guest",refs,f.repo);
    const again=jest.fn();
    await expect(f.recall("Петуния",[
      {tool:"draft_memory_fact",args:{title:"Вчера",body:marker},inspect:async p=>{
        expect(JSON.stringify(p)).toContain(marker);
        if(change==="trash") await f.repo.changeNotes("trash",[{id,record_version:1}]);
        if(change==="close") await f.sql.execAsync("UPDATE memory_collections SET sensitivity='sensitive' WHERE slug='notes'");
        if(change==="edit") await f.repo.reviseEntity(id,1,{body:"Изменено"},"Правка");
        if(change==="event") await f.repo.reviseObservation(event.id,1,{text:"Скоро"},"Правка");
      }},
      {answer:"Старый ответ",inspect:again},
    ],[],{verifyNotes})).rejects.toThrow("изменил");
    expect(f.proposals).toHaveLength(0);
    expect(again).not.toHaveBeenCalled();
  }finally{f.sql.close();}
});

test("old task excerpts cannot survive a restored chat, receipts can",async()=>{
  const marker="OLD_NOTE_1756";
  const evidence=[
    {tool:"read_local_note",subject:marker,outcome:"read",excerpt:marker},
    {tool:"search_local_notes",subject:"find",outcome:"found",excerpt:marker},
    {tool:"draft_memory_fact",subject:"draft-1",outcome:"saved",excerpt:""}];
  const saved=parseConversation(JSON.stringify({id:"old",title:"",createdAt:"now",updatedAt:"now",
    rows:[],drafts:[],question:"",taskState:{version:1,evidence}}))!;
  const f=fixture();
  try{
    const result=await f.run("Что дальше?",[{answer:"Продолжаем"}],[],{taskState:saved.taskState});
    expect(JSON.stringify(result.transport.mock.calls)).not.toContain(marker);
    expect(result.answer.taskState?.evidence).toContainEqual(evidence[2]);
  }finally{f.sql.close();}
});

// Exercise the evidence actually delivered to the provider. The arithmetic
// reference is 10 000 ₽. This does not measure live-model arithmetic.
test("a trip spans several receipts, a repeated charge, a cancellation and an undated correction",async()=>{
  const f=fixture();
  try{
    const c=await f.repo.createCollection({name:"Поездки",slug:"trips",sensitivity:"standard"});
    const texts=[
      "Остров. Чек 48 оплачен 8400 ₽. Билет 9 оплачен 1600 ₽.",
      "Остров. Копия чека 48 на 8400 ₽. Смета 8300 ₽ отменена.",
      "Остров. Дневник, дата неизвестна. Поправка к смете — оплаты не было. Залог 12 € без статуса.",
    ];
    const records:Array<{id:string;record_version:number}>=[];
    for(const body of texts) records.push(await f.repo.createEntity({collection_id:c.id,domain:"notes",title:"Архив",payload:{body}}));
    const args={query:"Остров",collectionId:c.id,beforeId:null,beforeUpdatedAt:null,limit:10};
    const turn=await f.run("Что оплачено по теме Остров? Сверь копии и уточнения.",[
      {tool:"list_local_notes",args},
      ...records.map(r=>({tool:"read_local_note",args:{id:r.id,version:r.record_version,offset:0,budget:800}})),
      {answer:"Проверил источники. [[M1]] [[M2]] [[M3]]",inspect:payload=>{
        const [catalog,...reads]=payload.messages.filter((m:any)=>m.role==="tool").map((m:any)=>JSON.parse(m.content));
        expect(catalog).toMatchObject({metadataCoverage:"complete_for_filter",contentIncluded:false,hasMore:false});
        expect(catalog.records.map((r:any)=>r.id).sort()).toEqual(records.map(r=>r.id).sort());
        expect(reads.map((r:any)=>r.content)).toEqual(texts);
        reads.forEach((r:any,i:number)=>expect(r).toMatchObject({readCoverage:"complete_saved_note_text",
          evidence:{recordId:records[i].id,recordVersion:1,startChar:0,endChar:texts[i].length}}));
      }},
    ],[],{list:(opts,previous)=>listAllowedNotes(f.sql as never,opts,previous)});
    expect(turn.answer.memory?.map(m=>m.id).sort()).toEqual(records.map(r=>r.id).sort());
  }finally{f.sql.close();}
});

test.each(["2026-03-01","2026-03-01T22:13:46.000Z"])("D04: an observation timestamp %s is distinct from a date in its text",async occurred_at=>{
  const f=fixture();
  try {
    const id=await saveApprovedNote("guest",{title:"Рассада",body:"Подоконник"},f.repo);
    await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at:"2026-04-04",
      payload:{text:"Петуния закрытая"},sensitivity:"secret"});
    await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at:"2026-06-22",
      payload:{text:"Удобрение внесено"}});
    const event=await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at,
      payload:{text:"Петуния 5 мая"}});
    const hits=await f.lookup("Петуния");
    expect(hits[0]).toMatchObject({id,version:1,eventText:"Петуния 5 мая",eventOccurredAt:occurred_at,
      event:{id:event.id,version:1,field:"text",startChar:0,endChar:13}});
    expect(JSON.stringify(hits)).not.toMatch(/закрытая|2026-04-04|2026-06-22|Удобрение/);
    const parent=await f.read(id,1);
    expect(JSON.stringify(parent)).not.toContain("Петуния");
    expect(parent).not.toHaveProperty("eventOccurredAt");
  } finally {f.sql.close();}
});

test("D04: an impossible legacy date does not turn into evidence for another day",async()=>{
  const f=fixture();
  try {
    const id=await saveApprovedNote("guest",{title:"Детали",body:"Коробка"},f.repo);
    await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at:"2026-02-30",payload:{text:"Плата контроллера"}});
    const [hit]=await f.lookup("Плата");
    expect(hit.eventText).toBe("Плата контроллера");
    expect(hit).not.toHaveProperty("eventOccurredAt");
  } finally {f.sql.close();}
});

test("D04: reading the parent keeps the verified observation link through reload",async()=>{
  const f=fixture();
  try {
    const id=await saveApprovedNote("guest",{title:"Окно",body:"Подоконник"},f.repo);
    const event=await f.repo.createObservation({entity_id:id,kind:"note_event",occurred_at:"2026-03-01",
      payload:{text:"Петуния 5 мая"}});
    const verifyNotes=jest.fn((refs:import("../../local-memory/types").NoteSource[])=>
      require("../memory").verifyNoteSources("guest",refs,f.repo));
    const {answer,transport}=await f.recall("Петуния",[
      {tool:"read_local_note",args:{id,version:1,offset:0,budget:1200}},
      {answer:"Даты различаются. [[M1]]"},
    ],[],{verifyNotes});
    const ref={id,version:1,event:{id:event.id,version:1,field:"text",startChar:0,endChar:13}} as const;
    expect(answer.memory?.[0]).toMatchObject(ref);
    expect(verifyNotes).toHaveBeenLastCalledWith(expect.arrayContaining([ref,{id,version:1}]));
    const sent=JSON.stringify(transport.mock.calls[0]);
    expect(sent).toContain("2026-03-01");
    expect(sent).toContain("Петуния 5 мая");
    const parsed=parseConversation(JSON.stringify({id:"c",title:"",createdAt:"now",updatedAt:"now",
      question:"",drafts:[],rows:[{...answer,id:"r",role:"assistant"}]}));
    const links=parsed?.rows[0].memory;
    expect(links).toHaveLength(1);
    expect(links?.[0]).toMatchObject(ref);
    expect(JSON.stringify(links)).not.toMatch(/2026-03-01|Петуния/);
    await f.repo.reviseObservation(event.id,1,{text:"Исправлено"},"Правка");
    expect(await f.repo.noteSourcesCurrent([ref])).toBe(false);
  } finally {f.sql.close();}
});

test("X017: an unrelated partial note informs the model without adding a warning to the answer",async()=>{
  const f=fixture();
  try{
    for (const body of ["Маяк, покупки на 1350 ₽.","Маяк, программа выставки. "+"Экспонат. ".repeat(120)])
      await saveApprovedNote("dialogue-fixture",{title:"Маяк",body,kind:"note",section:"notes"},f.repo);
    const text="В магазине потрачено 1350 ₽.";
    const {answer}=await f.run("Сколько потрачено в магазине Маяк?",[
      {tool:"list_local_notes",args:{query:"Маяк",readPage:true}},
      {answer:text,inspect:payload=>{
        expect(payload.messages[0].content).toContain("выборка 1 — 1 из 2");
        expect(payload.messages[0].content).not.toContain("Экспонат");
        expect(JSON.parse(payload.messages.at(-1).content).records).toHaveLength(2);
      }},
    ],[],{
      list:(...args)=>listAllowedNotes(f.sql as never,...args),
      verifyNotes:async refs=>{expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);},
    });
    expect(answer.text).toBe(text);
  }finally{f.sql.close();}
});

test.each([[60,"₽","покупок","6 000 ₽",50],[113,"литров","заправок","11 300 л",50],
  [365,"рублей","покупок","36 500 ₽",200]] as const)(
  "X007–009: %i notes across pages, amounts in %s, automatic calculation with reopenable sources",
  async(count,unit,topic,expected,limit)=>{
    const f=fixture();
    try{
      for(let i=0;i<count;i++)await saveApprovedNote("dialogue-fixture",{
        title:"Операция "+i,body:"2025-"+String(i%12+1).padStart(2,"0")+"-10. Чек TX-"+(i+1)+" на 100 "+unit+".",
        kind:"note",section:"notes",
      },f.repo);
      const prompt="Посчитай итог всех "+topic+" за 2025 год.";
      const scope={readPage:true,periodFrom:"2025-01-01",periodBefore:"2026-01-01",limit};
      const script:LLMReply[]=[];
      for(let start=0;start<count;start+=limit){
        const args:Record<string,unknown>={...scope};
        script.push({tool:"list_local_notes",args,inspect:payload=>{
          if(!start)return;
          const previous=JSON.parse(payload.messages.at(-1).content);
          expect(previous.hasMore).toBe(true);
          expect(previous.records).toHaveLength(limit);
          expect(previous.records.at(-1).citeAs).toBe("N"+start);
          Object.assign(args,previous.nextCursor);
        }});
      }
      script.push({tool:"read_local_note",args:{totals:[{at:"N1-N"+count,role:"add",target:null}]},
        inspect:payload=>{
          const page=JSON.parse(payload.messages.at(-1).content);
          expect(page.hasMore).toBe(false);
          expect(page.metadataCoverage).toBe("complete_for_filter");
          expect(page.records.at(-1)).toMatchObject({citeAs:"N"+count,quantities:[{literal:"100 "+unit}]});
        }});
      const list=jest.fn((...args:Parameters<NonNullable<DirectAgentOptions["list"]>>)=>
        listAllowedNotes(f.sql as never,...args));
      const {answer}=await f.run(prompt,script,[],{
        list,
        verifyNotes:async refs=>{expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);},
      });
      expect(list).toHaveBeenCalledTimes(Math.ceil(count/50));
      expect(answer.requests).toBe(Math.ceil(count/limit)+1);
      expect(answer.text).toContain("Подытог по выбранным позициям — "+expected+".");
      expect(answer.text).toContain("[[S"+count+":");
      expect(answer.text).not.toContain("не завершён");
      expect(answer.articleReadReport?.entries).toHaveLength(count);
      const restored=parseConversation(JSON.stringify({id:"test",createdAt:"now",updatedAt:"now",
        rows:[{...answer,id:"r",role:"assistant"}]}));
      expect(restored?.rows[0].articleReadReport).toEqual(answer.articleReadReport);
    }finally{f.sql.close();}
  },30000);

test("X007: a change on the phone between two internal SQL pages invalidates the combined selection",async()=>{
  const f=fixture();
  try{
    for(let i=0;i<51;i++)await saveApprovedNote("dialogue-fixture",{
      title:"Чек "+i,body:"2025-03-01. Покупка на 100 ₽.",kind:"note",section:"notes",
    },f.repo);
    let pages=0;
    const {answer}=await f.run("Что известно за 2025 год?",[
      {tool:"list_local_notes",args:{readPage:true,limit:200,periodFrom:"2025-01-01",periodBefore:"2026-01-01"}},
      {answer:"Данные изменились, расчёт не выполнен.",inspect:payload=>{
        const tool=JSON.parse(payload.messages.at(-1).content);
        expect(tool.error).toBe("catalog_changed");
        expect(tool.records).toBeUndefined();
      }},
    ],[],{
      lookup:async()=>[],verifyNotes:async refs=>{expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);},
      list:async(scope,previous)=>{
        const page=await listAllowedNotes(f.sql as never,scope,previous);
        if(++pages===1){
          const first=page.records[0];
          await f.repo.reviseEntity(first.id,first.version,{
            type:"note",title:"Исправленный чек",body:"2025-03-01. Покупка на 150 ₽.",
          },"Поправка в другой беседе");
        }
        return page;
      },
    });
    expect(pages).toBe(1);
    expect(f.read).not.toHaveBeenCalled();
    expect(answer.articleReadReport).toBeUndefined();
    expect(answer.text).not.toContain("₽");
  }finally{f.sql.close();}
});

test("A dated draft keeps the event day through ordinary and grouped reads, without dating revised or partial text",async()=>{
  const f=fixture();
  try{
    const add=(date:string,body:string)=>saveApprovedNote("dialogue-fixture",
      {title:"Метеостанция",kind:"event",body,date},f.repo);
    const id=await add("2025-11-07","Метеостанция. Показание 38.");
    const second=await add("2026-02-01","Метеостанция. Показание 75.");
    const n=(await f.repo.entity(id))!;
    const times={noteCreatedAt:n.created_at,noteEventDate:"2025-11-07"};
    expect(await f.read(id,1,0,500)).toMatchObject(times);
    expect(await f.read(id,1,0,4)).not.toHaveProperty("noteEventDate");
    expect(await f.read(id,1,4,500)).not.toHaveProperty("noteEventDate");
    const {answer}=await f.recall("Что показала метеостанция?",[
      {tool:"list_local_notes",args:{query:"Метеостанция",readPage:true},inspect:payload=>{
        const text=payload.messages.at(-1).content;
        expect(text).toContain("2025-11-07");
        expect(text).toContain("2026-02-01");
      }},
      {tool:"read_local_note",args:{id,version:1,additional:[{id:second,version:1}]},inspect:payload=>{
        const result=JSON.parse(payload.messages.at(-1).content);
        expect(result.records).toContainEqual(expect.objectContaining({id,...times}));
      }},
      {answer:"Показание 38.",inspect:payload=>{
        const result=JSON.parse(payload.messages.at(-1).content);
        expect(result.entries).toMatchObject([{id,...times},{id:second,noteEventDate:"2026-02-01"}]);
      }},
    ],[],{list:(...args)=>listAllowedNotes(f.sql as never,...args),verifyNotes:async()=>{}});
    expect(answer.text).toContain("38");
    const editTime=new Date(Date.parse(n.created_at)+60_000);
    jest.useFakeTimers({now:editTime});
    try{
      await f.repo.reviseEntity(id,1,{...n.payload,body:"Метеостанция. Показание 39."},"Исправление",n.collection_id);
    }finally{jest.useRealTimers();}
    const revised=await f.read(id,2,0,500);
    expect(revised).not.toHaveProperty("noteEventDate");
    expect(revised.versionRecordedAt).toEqual(editTime.toISOString());
    await f.recall("Что показала метеостанция?",[
      {tool:"list_local_notes",args:{query:"Метеостанция",readPage:true}},
      {answer:"Показание 39.",inspect:payload=>{
        const {records}=JSON.parse(payload.messages.at(-1).content);
        const row=records.find((r:{id:string})=>r.id===id);
        expect(row).toMatchObject({version:2,noteCreatedAt:times.noteCreatedAt,versionRecordedAt:revised.versionRecordedAt});
        expect(row).not.toHaveProperty("noteEventDate");
      }},
    ],[],{list:(...args)=>listAllowedNotes(f.sql as never,...args),verifyNotes:async()=>{}});
    await expect(f.read(id,1,0,500)).rejects.toThrow("stale_memory_version");
  }finally{f.sql.close();}
});

test("A shared event year alone does not disclose the body of an unrelated note",async()=>{
  const f=fixture();
  try{
    await saveApprovedNote("dialogue-fixture",{title:"Оклад",body:"Оклад 55000 рублей.",date:"2025-08-03"},f.repo);
    await f.run("Что показала метеостанция в 2025 году?",[
      {answer:"Данных недостаточно.",inspect:payload=>{
        const text=JSON.stringify(payload.messages);
        expect(text).not.toContain("55000");
        expect(text).not.toContain("2025-08-03");
      }},
    ]);
  }finally{f.sql.close();}
});

test("A contact-filtered fragment or unsupported calendar day carries no event day",async()=>{
  const f=fixture();
  try{
    const id=await saveApprovedNote("dialogue-fixture",
      {title:"Метеостанция",body:"Метеостанция работает. Почта station@example.org.",date:"2025-11-07"},f.repo);
    const unsupported=await saveApprovedNote("dialogue-fixture",
      {title:"Метеостанция",body:"Метеостанция открыта.",date:"0999-12-31"},f.repo);
    const fragment=await f.read(id,1,0,500);
    expect(fragment.content).toContain("работает");
    expect(fragment.content).not.toContain("@");
    expect(fragment).not.toHaveProperty("noteEventDate");
    expect(await f.read(unsupported,1,0,500)).not.toHaveProperty("noteEventDate");
    const hits=await f.lookup("Метеостанция");
    expect(hits).toHaveLength(2);
    for(const hit of hits)expect(hit).not.toHaveProperty("noteEventDate");
  }finally{f.sql.close();}
});

function observationReads(f:ReturnType<typeof fixture>,prompt:string) {
  const guard=createCatalogGuard();
  return {
    verifyNotes:(refs:import("../../local-memory/types").NoteSource[])=>verifyNoteSources("guest",refs,f.repo),
    verifyCatalog:()=>guard.active()?guard.verify(f.sql as never):undefined,
    readObservations:jest.fn(async(id:string,version:number,offset:number,budget:number)=>{
      await guard.observe(f.sql as never,{eventsOf:id});
      return readApprovedObservations(f.repo,id,version,prompt,offset,budget);
    }),
  };
}

test("SEARCH-04 / X004: one search hit opens three independently dated observations with restorable citations",async()=>{
  const f=fixture(),prompt="Покажи всю историю замеров Лазурь";
  try{
    const id=await saveApprovedNote("guest",{title:"Журнал",body:"Технический журнал."},f.repo);
    const add=(day:string,n:number)=>f.repo.createObservation({
      entity_id:id,kind:"reading",occurred_at:day,payload:{text:"Лазурь. Замер "+n+"."}});
    const mid=await add("2026-03-19",14),latest=await add("2026-06-07",23),old=await add("2025-09-11",11);
    const readers=observationReads(f,prompt);
    const {answer}=await f.recall(prompt,[
      {tool:"read_local_note",args:{id,version:1,observations:true},inspect:payload=>{
        expect(payload.messages.at(-1).content).toContain("Замер 23");
        expect(payload.messages.at(-1).content).not.toContain("Замер 11");
      }},
      {answer:"11 [[M3]], 14 [[M2]], 23 [[M1]]",inspect:payload=>{
        const page=JSON.parse(payload.messages.at(-1).content);
        expect(page).toMatchObject({scope:"note_observations",partial:false,hasMore:false,entries:
          [latest,mid,old].map((e,i)=>({eventText:e.payload.text,observation:i+1,
            eventRecordedAt:e.created_at,eventOccurredAt:e.occurred_at,linkAs:"[[M"+(i+1)+"]]"}))});
        expect(page).not.toHaveProperty("content");
        expect(JSON.stringify(page)).not.toContain(old.id);
      }},
    ],[],readers);
    expect(f.read).not.toHaveBeenCalled();
    const restored=parseConversation(JSON.stringify({id:"c",title:"",createdAt:"now",updatedAt:"now",
      question:"",drafts:[],rows:[{...answer,id:"r",role:"assistant"}]}))!.rows[0];
    expect(restored.memory?.map(m=>m.event?.id)).toEqual([old.id,mid.id,latest.id]);
    expect(JSON.stringify(restored.noteSources)).not.toContain("Замер");
    expect(await f.repo.noteSourcesCurrent(restored.noteSources!)).toBe(true);
    for(const [i,e] of [old,mid,latest].entries()){
      const link=restored.memory![i];
      const text=await noteSourcePassage("guest",f.repo,await f.repo.entity(id),{id,version:1,event:link.event});
      expect(text).toContain(e.payload.text);
    }
    await f.repo.reviseObservation(old.id,1,{text:"Исправлено"},"Правка");
    expect(await f.repo.noteSourcesCurrent(restored.noteSources!)).toBe(false);
  }finally{f.sql.close();}
});

test("A period taken from one hit cannot limit the journal and the retry shows the valid observation parameters",async()=>{
  const f=fixture(),prompt="Покажи всю историю замеров Лазурь";
  try{
    const id=await saveApprovedNote("guest",{title:"Журнал",body:"Технический журнал."},f.repo);
    for(const day of ["2026-03-19","2026-06-07"])await f.repo.createObservation({
      entity_id:id,kind:"reading",occurred_at:day,payload:{text:"Лазурь. Замер."}});
    const readers=observationReads(f,prompt);
    const args={id,version:1,observations:true,additional:null,periodFrom:null,periodBefore:null,offset:0,budget:null};
    let first="";
    await f.recall(prompt,[
      {tool:"read_local_note",args:{...args,periodFrom:"2026-06-07",periodBefore:"2026-06-08"},
        inspect:p=>{first=p.messages.at(-1).content;}},
      {tool:"read_local_note",args,inspect:p=>{
        const {error,hint}=JSON.parse(p.messages.at(-1).content);
        expect(error).toBe("invalid_memory_read_request");
        const parameters=JSON.parse(hint.slice(hint.indexOf("{"),hint.lastIndexOf("}")+1));
        expect({id,version:1,...parameters}).toEqual(args);
        expect(JSON.parse(first).hint).toContain(hint);
        expect(readers.readObservations).not.toHaveBeenCalled();
      }},
      {answer:"Два замера [[M1]] [[M2]].",inspect:p=>{
        expect(JSON.parse(p.messages.at(-1).content).entries).toHaveLength(2);
      }},
    ],[],readers);
    expect(readers.readObservations).toHaveBeenCalledTimes(1);
  }finally{f.sql.close();}
});

test("SEARCH-01/06: tied repairs, separate fields, masked contacts and a partial page stay distinct",async()=>{
  const f=fixture(),prompt="Ремонт мастерской без телефона";
  try{
    const id=await saveApprovedNote("guest",{title:"Мастерская",body:"Ремонт мастерской"},f.repo);
    const add=(payload:Record<string,string>,sensitivity:"inherit"|"secret"="inherit")=>
      f.repo.createObservation({entity_id:id,kind:"service",occurred_at:"2026-01-03",payload,sensitivity});
    for(let i=0;i<12;i++)await add({text:"Заменён фильтр."});
    const secret=await add({text:"Секрет ремонта."},"secret");
    await add({text:"Только почта test@example.org."});
    await add({text:"Ремонт мастерской. Телефон +7 900 000 12 34.",body:"Покраска."});
    const readers=observationReads(f,prompt);
    const args={id,version:1,observations:true};
    const entries:any[]=[];
    const page=(payload:any)=>JSON.parse(payload.messages.at(-1).content);
    const {answer,transport}=await f.recall(prompt,[
      {tool:"read_local_note",args},
      {tool:"read_local_note",args:{...args,offset:12},inspect:p=>{
        expect(page(p)).toMatchObject({nextOffset:12,hasMore:true});
        entries.push(...page(p).entries);
      }},
      {answer:"Результат по журналу.",inspect:p=>{
        expect(page(p)).toMatchObject({hasMore:false,partial:true});
        entries.push(...page(p).entries);
      }},
    ],[],readers);
    expect(entries).toHaveLength(14);
    expect(new Set(entries.map(row=>row.linkAs)).size).toBe(14);
    const both=entries.filter(r=>r.eventText!=="Заменён фильтр.");
    expect(both.map(r=>r.eventText)).toEqual(["Ремонт мастерской.","Покраска."]);
    expect(both[0].observation).toBe(both[1].observation);
    expect(answer.text).toContain("Наблюдения проверены частично");
    const sent=JSON.stringify(transport.mock.calls);
    for(const token of [secret.id,"Секрет ремонта","900 000","test@example.org"])expect(sent).not.toContain(token);
  }finally{f.sql.close();}
});

test("Unissued observation handles or offsets, mixed reads and stale parents fail closed",async()=>{
  const f=fixture(),prompt="Мастерская";
  try{
    const id=await saveApprovedNote("guest",{title:prompt,body:prompt},f.repo);
    const readers=observationReads(f,prompt);
    const args={id,version:1,observations:true};
    const rejected=(p:any)=>expect(JSON.parse(p.messages.at(-1).content)).toHaveProperty("error");
    await f.run(prompt,[
      {tool:"read_local_note",args:{...args,id:"forged"}},
      {tool:"read_local_note",args:{...args,offset:1},inspect:rejected},
      {tool:"read_local_note",args:{...args,additional:[{id,version:1}]},inspect:rejected},
      {answer:"Недоступно.",inspect:rejected},
    ],[],readers);
    expect(readers.readObservations).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
    await f.repo.reviseEntity(id,1,{body:"Изменено"},"Правка");
    await expect(readApprovedObservations(f.repo,id,1,prompt,0,4000)).rejects.toThrow("memory_read_not_available");
    await f.sql.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[id]);
    await expect(readApprovedObservations(f.repo,id,2,prompt,0,4000)).rejects.toThrow("memory_read_not_available");
  }finally{f.sql.close();}
});

test("A new observation during a model reply invalidates coverage even for an initially empty journal",async()=>{
  const f=fixture(),prompt="Компрессор";
  try{
    const id=await saveApprovedNote("guest",{title:prompt,body:prompt},f.repo);
    await expect(f.recall(prompt,[
      {tool:"read_local_note",args:{id,version:1,observations:true}},
      {answer:"Нет событий.",inspect:async p=>{
        expect(JSON.parse(p.messages.at(-1).content)).toMatchObject({entries:[],hasMore:false});
        await f.repo.createObservation({entity_id:id,kind:"service",occurred_at:"2026-01-05",payload:{text:"Осмотр."}});
      }},
    ],[],observationReads(f,prompt))).rejects.toThrow("catalog_changed");
    expect((await f.repo.entity(id))?.record_version).toBe(1);
  }finally{f.sql.close();}
});

test("Observation limits preserve restorable coordinates, do not date a revision and report unfinished reads",async()=>{
  const f=fixture(),prompt="Обжиги";
  try{
    const id=await saveApprovedNote("guest",{title:prompt,body:prompt},f.repo);
    const e=await f.repo.createObservation({entity_id:id,kind:"reading",occurred_at:"2026-06-02",payload:{text:"Проба"}});
    const text="а".repeat(899)+"🌱"+"б".repeat(3100)+"ХВОСТ";
    await f.repo.reviseObservation(e.id,1,{text},"Расширено");
    const page=await readApprovedObservations(f.repo,id,1,prompt,0,6000);
    expect(page).toMatchObject({partial:true,hasMore:false});
    expect(page.entries.map(r=>r.eventText).join("")).toBe(text.slice(0,4000));
    for(const row of page.entries){
      expect(row.event).toMatchObject({id:e.id,version:2});
      expect(row.eventText).toBe(text.slice(row.event.startChar,row.event.endChar));
      expect(row.eventText.length).toBeLessThanOrEqual(900);
      expect(row.eventText).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
      expect(row.eventOccurredAt).toBe("2026-06-02");
      expect(row).not.toHaveProperty("eventRecordedAt");
    }
    await f.repo.reviseObservation(e.id,2,{text:text.slice(0,1200)},"Сокращено");
    const {answer}=await f.recall(prompt,[
      {tool:"read_local_note",args:{id,version:1,observations:true,budget:900}},
      {answer:"Проверил первую часть.",inspect:p=>{
        expect(JSON.parse(p.messages.at(-1).content)).toMatchObject({hasMore:true,nextOffset:1,partial:false});
      }},
    ],[],observationReads(f,prompt));
    expect(answer.text).toContain("Наблюдения проверены частично");
  }finally{f.sql.close();}
});

test("Between pages a changed unread observation invalidates the cursor, a secret one stays outside the selection",async()=>{
  const f=fixture(),prompt="Журнал";
  try{
    const id=await saveApprovedNote("guest",{title:prompt,body:prompt},f.repo);
    const add=(day:string,sensitivity:"inherit"|"secret")=>f.repo.createObservation({
      entity_id:id,kind:"reading",occurred_at:day,payload:{text:"П".repeat(900)},sensitivity});
    await add("2026-03-15","inherit");
    const tail=await add("2026-03-14","inherit");
    const readers=observationReads(f,prompt);
    expect(await readers.readObservations(id,1,0,900)).toMatchObject({nextOffset:1,hasMore:true});
    await add("2026-03-16","secret");
    await readers.verifyCatalog();
    await f.repo.reviseObservation(tail.id,1,{text:"Правка"},"Обновление");
    await expect(readers.readObservations(id,1,1,900)).rejects.toThrow("catalog_changed");
  }finally{f.sql.close();}
});

test("X006: a full search page says that more records may exist and the catalogue returns all of them",async()=>{
  const f=fixture();
  try{
    for(let i=1;i<=20;i++)await saveApprovedNote("dialogue-fixture",{title:"Насос "+i,body:"Насос, показание "+i+"."},f.repo);
    const list=jest.fn((filters:import("../../local-memory/agent-catalog").NotePageOptions)=>listAllowedNotes(f.sql as never,filters));
    const all={query:"Насос",queryTerms:null,collectionId:null,includeDescendants:false,knownBefore:null,savedFrom:null,savedBefore:null,
      publicationFrom:null,publicationBefore:null,unknownPublicationOnly:false,periodFrom:null,periodBefore:null,readPage:null,
      limit:50,beforeUpdatedAt:null,beforeCreatedAt:null,beforeId:null};
    const last=(payload:any)=>JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
    await f.recall("Вся история насоса",[
      {tool:"search_local_notes",args:{query:"Насос"},inspect:payload=>
        expect(JSON.stringify(payload.messages)).toContain("Показаны первые 12 совпадений")},
      {tool:"list_local_notes",args:all,inspect:payload=>{
        expect(last(payload).notes).toHaveLength(12);
        expect(last(payload)).toMatchObject({limitReached:true,hint:expect.stringContaining("list_local_notes")});
      }},
      {tool:"search_local_notes",args:{query:"показание 7"},inspect:payload=>{
        expect(last(payload).records).toHaveLength(20);
        expect(last(payload).hasMore).toBe(false);
      }},
      {answer:"Готово."},
    ],[],{list});
  }finally{f.sql.close();}
});

test("X006: a partial search page carries no limit warning",async()=>{
  const f=fixture();
  try{
    await saveApprovedNote("dialogue-fixture",{title:"Насос",body:"Показание 1."},f.repo);
    const {transport}=await f.run("Вся история насоса",[
      {tool:"search_local_notes",args:{query:"Насос"}},{answer:"Готово."},
    ],[],{list:filters=>listAllowedNotes(f.sql as never,filters)});
    expect(JSON.stringify(transport.mock.calls.map(c=>c[1].body))).not.toMatch(/limitReached|Показаны первые/);
  }finally{f.sql.close();}
});

test("X006: either form of a noun with a fleeting vowel finds the same records",async()=>{
  const f=fixture();
  try{
    for(const [title,body] of [["Весна","Котёл барахлит."],["Лето","У котла заменили датчик."],["Осень","В котле снова 1,4 бар."],["Прочее","Котлета по-киевски. Кот спит."]])
      await saveApprovedNote("dialogue-fixture",{title,body},f.repo);
    for(const query of ["котёл","котла"])
      // A shared prefix («котлета») may also match, as it already did for «котла».
      expect((await f.lookup(query)).map(n=>n.title)).toEqual(expect.arrayContaining(["Весна","Лето","Осень"]));
  }finally{f.sql.close();}
});

test("X006: the model reads earlier texts of an edited note through read_local_note, the search still shows only the current one",async()=>{
  const f=fixture(),prompt="Какой номер Ирис был раньше?";
  try{
    const id=await saveApprovedNote("dialogue-fixture",{title:"Ирис",body:"Рабочий номер 771905."},f.repo);
    const edit=async(version:number,patch:Record<string,unknown>)=>
      f.repo.reviseEntity(id,version,{...(await f.repo.entity(id))!.payload,...patch},"Правка");
    await edit(1,{body:"Рабочий номер 772006."});
    await edit(2,{title:"Ирис, доставка"});
    await edit(3,{body:"Рабочий номер 773300."});
    const readVersions=jest.fn((id:string,version:number,budget:number)=>readApprovedVersions(f.repo,id,version,prompt,budget));
    const args={id,version:4,versions:true,additional:null,periodFrom:null,periodBefore:null,offset:null,budget:null};
    const last=(payload:any)=>JSON.parse(payload.messages.filter((m:any)=>m.role==="tool").at(-1).content);
    const {answer}=await f.run(prompt,[
      {tool:"search_local_notes",args:{query:"Ирис"}},
      {tool:"read_local_note",args:{...args,version:3},inspect:payload=>{
        expect(JSON.stringify(last(payload))).not.toMatch(/771905|772006/);
      }},
      {tool:"read_local_note",args,inspect:payload=>expect(last(payload)).toMatchObject({error:"invalid_memory_read_request"})},
      {answer:"Раньше был 772006, до него 771905. [[M1]]",inspect:payload=>{
        const page=last(payload);
        expect(page).toMatchObject({scope:"note_versions",id,version:4,partial:false,outcome:"read",linkAs:"[[M1]]"});
        // The title change is not another text.
        expect(page.entries.map((e:any)=>[e.version,e.content])).toEqual([[3,"Рабочий номер 772006."],[1,"Рабочий номер 771905."]]);
        expect(page.entries.every((e:any)=>e.recordedAt && e.replacedAt)).toBe(true);
      }},
    ],[],{readVersions,verifyNotes:async refs=>{expect(await f.repo.noteSourcesCurrent(refs)).toBe(true);}});
    expect(readVersions).toHaveBeenCalledTimes(1);
    expect(answer.memory?.map(m=>[m.id,m.version])).toEqual([[id,4]]);
    expect((await f.repo.entity(id))!.record_version).toBe(4);
  }finally{f.sql.close();}
});

test("X006: an earlier text keeps the access and contact limits of its own time",async()=>{
  const f=fixture();
  try{
    const closed=await f.repo.createCollection({name:"Личное",slug:"private",sensitivity:"sensitive"});
    const id=await saveApprovedNote("dialogue-fixture",{title:"Ирис",body:"Склад на юге."},f.repo);
    const standard=(await f.repo.entity(id))!.collection_id;
    const edit=async(version:number,body:string,collection?:string,access?:"open"|"private")=>
      f.repo.reviseEntity(id,version,{...(await f.repo.entity(id))!.payload,body},"Правка",collection,access);
    await edit(1,"Тайный шифр 4471.",closed.id);
    await edit(2,"Склад на западе. Телефон +7 912 345-67-89.",standard,"open");
    await edit(3,"Склад на севере.");
    const page=await readApprovedVersions(f.repo,id,4,"Где был склад?",6000);
    expect(page.partial).toBe(true);
    expect(page.entries.map(e=>[e.version,e.content])).toEqual([[3,"Склад на западе."],[1,"Склад на юге."]]);
    expect(JSON.stringify(page)).not.toMatch(/4471|345-67/);
    await expect(readApprovedVersions(f.repo,id,3,"",6000)).rejects.toThrow("memory_read_not_available");
    // A long text shows the changed place, a small budget is reported as a gap.
    const long="я".repeat(9000);
    await edit(4,long+" старое");
    await edit(5,long+" новое");
    const [first]=(await readApprovedVersions(f.repo,id,6,"",6000)).entries;
    expect(first).toMatchObject({version:5,excerptOnly:true,content:expect.stringContaining("старое")});
    const small=await readApprovedVersions(f.repo,id,6,"",20);
    expect(small).toMatchObject({partial:true,entries:[{version:4}]});
    // Archiving writes the journal in the stored-row shape and changes no text.
    await f.repo.changeNotes("archive",[{id,record_version:6}]);
    await f.repo.changeNotes("unarchive",[{id,record_version:7}]);
    expect((await readApprovedVersions(f.repo,id,8,"",6000)).entries[0].version).toBe(5);
  }finally{f.sql.close();}
});
