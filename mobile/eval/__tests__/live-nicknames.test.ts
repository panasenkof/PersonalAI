/** Temporary, opt-in, paid. The real chat store, agent and SQLite memory with invented people.
 * PERSAI_ARM=base runs the instructions of build 908, otherwise the new ones. */
import {realHttpsTransport} from "../real-https-transport";
import {runDirectAgent} from "../../src/direct-agent/engine";
import {DirectChatStore} from "../../src/direct-agent/chat-store";
import {defaultDirectPreferences} from "../../src/direct-agent/settings";
import {SqliteMemoryRepository} from "../../src/local-memory/repository";
import {SCHEMA_SQL} from "../../src/local-memory/storage";

let mockDb:any;
jest.mock("../../src/direct-agent/prompt",()=>jest.requireActual(process.env.PERSAI_ARM==="base"?"../../src/direct-agent/prompt.base":"../../src/direct-agent/prompt"));
jest.mock("../../src/direct-agent/reply-policy",()=>jest.requireActual(process.env.PERSAI_ARM==="base"?"../../src/direct-agent/reply-policy.base":"../../src/direct-agent/reply-policy"));
jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID(),CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_k:string,t:string)=>require("node:crypto").createHash("sha256").update(t).digest("hex")}));
jest.mock("../../src/local-memory/storage",()=>({...jest.requireActual("../../src/local-memory/storage"),
  localMemorySessionUnlocked:()=>true,waitForApplicationSession:async()=>{},onLocalMemorySessionChange:()=>()=>{},
  openLocalMemory:async()=>mockDb,withLocalMemoryDatabase:async(_p:string,cb:any)=>cb(mockDb)}));
jest.mock("../../src/direct-agent/agent-preferences",()=>({loadModelCallLimit:async()=>10}));

const approved=process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && Boolean(process.env.PERSAI_EVAL_LLM_API_KEY);
const dry=process.env.PERSAI_DRY==="1";
const people:[string,string][]=[["Александр","Мой сосед Александр любит рыбалку"],["Екатерина","Екатерина — коллега из бухгалтерии"],
  ["Михаил","Михаил — двоюродный брат, живёт в Перми"],["Дмитрий Орлов","Дмитрий Орлов — одноклассник"],["Дмитрий Зуев","Дмитрий Зуев — тренер по плаванию"]];
const phrases=["Запомни Санёк купил лодку","Запомни, Катюха переехала в Тверь","Запиши: у Мишки родилась дочь",
  "Запомни, Димон продал гараж","Запомни, Жора собирает марки"];
let calls=0,tokens=0;
const line=(v:unknown)=>process.stdout.write("PERSAI_NICK "+JSON.stringify(v)+"\n");
const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(++calls>110)throw Error("PAID_CALL_BUDGET_EXCEEDED");
  if(dry){
    const n=JSON.parse(String(init!.body)).messages.length;
    const message=n<3?{role:"assistant",content:null,tool_calls:[{id:"a",type:"function",function:{name:"search_local_notes",arguments:'{"query":"Санёк Александр"}'}}]}:
      n<5?{role:"assistant",content:null,tool_calls:[{id:"b",type:"function",function:{name:"draft_memory_fact",arguments:JSON.stringify({title:"Лодка",body:"Купил лодку",copyFrom:null,copyTo:null,kind:"fact",person:"Александр",personAlias:"Санёк",date:null,private:false})}}]}:
      {role:"assistant",content:"Карточка готова."};
    const raw={choices:[{finish_reason:message.tool_calls?"tool_calls":"stop",message}]};
    return {ok:true,status:200,text:async()=>JSON.stringify(raw),json:async()=>raw} as Response;
  }
  const response=await realHttpsTransport(input,init);
  try{tokens+=Number(JSON.parse(await response.text()).usage?.total_tokens)||0;}catch{/* reported by the agent */}
  return response;
}) as typeof fetch;

(approved||dry?test:test.skip)("nicknames of known people",async()=>{
  const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);
  mockDb={execAsync:async(s:string)=>db.exec(s),runAsync:async(s:string,p:any[]=[])=>db.prepare(s).run(...p),
    getFirstAsync:async(s:string,p:any[]=[])=>db.prepare(s).get(...p)??null,getAllAsync:async(s:string,p:any[]=[])=>db.prepare(s).all(...p)};
  const repo=new SqliteMemoryRepository(mockDb);
  const section=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  for(const [title,body] of people)await repo.createEntity({collection_id:section.id,domain:"notes",kind:"person",title,
    sensitivity:"inherit",source_kind:"user",payload:{type:"note",title,body}});
  // Never pay for a run whose memory does not work.
  const {searchApprovedNotes}=require("../../src/direct-agent/memory") as typeof import("../../src/direct-agent/memory");
  expect((await searchApprovedNotes("guest","Александр")).map(n=>n.title)).toContain("Александр");
  const settings={...defaultDirectPreferences,provider:"openai-compatible",baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL||"https://x.example",
    model:process.env.PERSAI_EVAL_LLM_MODEL||"m",apiKey:process.env.PERSAI_EVAL_LLM_API_KEY||"k",webSearchKey:""} as any;
  for(let run=1;run<=(dry?1:4);run++)for(const phrase of phrases){
    const rows=new Map<string,any>(),before=calls,tools:string[]=[],broken:string[]=[];
    const store=new DirectChatStore("guest",{load:async()=>[...rows.values()],save:async(r:any)=>{rows.set(r.id,JSON.parse(JSON.stringify(r)));},
      remove:async(id:string)=>{rows.delete(id);}} as any,options=>runDirectAgent({...options,transport,
        diagnostic:(event:string,data?:any,content?:any)=>{if(event==="llm.tool_result" && data.failed)broken.push(data.name+" "+JSON.stringify(content));if(event==="llm.tool_requested")tools.push(data.name);}}));
    await store.initialize();
    const id=store.getSnapshot().activeId!;
    store.setQuestion(phrase);
    await store.send(settings);
    const chat=store.getSnapshot().conversations.find(c=>c.id===id)!,last:any=chat.rows.at(-1);
    line({arm:process.env.PERSAI_ARM||"new",run,phrase,calls:calls-before,tools,
      cards:chat.drafts.map(d=>({body:d.body,person:d.person,alias:d.personAlias})),
      edit:last?.correctionProposal?.change,answer:last?.text,broken});
    expect(broken.filter(b=>/unavailable/.test(b))).toEqual([]);
    store.dispose();
  }
  line({arm:process.env.PERSAI_ARM||"new",totalCalls:calls,tokens});
},1_500_000);
