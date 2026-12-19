/** Opt-in offline comparison. Copy this one harness unchanged to the original
 * mobile/eval to measure the old readers too. No tokens or device estimates. */
import {writeFileSync} from "node:fs";
import {NodeSqlite} from "./evaluate";
import {SCHEMA_SQL} from "../src/local-memory/storage";
import {SqliteMemoryRepository} from "../src/local-memory/repository";
import * as catalog from "../src/local-memory/agent-catalog";
import {runDirectAgent,type DirectAgentOptions} from "../src/direct-agent/engine";
import {defaultDirectPreferences,defaultBaseUrl} from "../src/direct-agent/settings";
import {searchApprovedNotes,verifyNoteSources} from "../src/direct-agent/memory";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));

const marker="Пробник",blocked="CLOSED7703",stamp="2026-03-16T08:30:00.000Z";
const id=(i:number)=>"row-"+String(i).padStart(6,"0");
type Db=Parameters<typeof catalog.listAllowedNotes>[0];

function setup(n:number){
  const db=new NodeSqlite(SCHEMA_SQL);
  // Same timestamp exercises the cursor tie-break. One real exact FTS hit,
  // one high-ranked, forbidden decoy. Setup writes are outside measurements.
  db.sqlite.exec(`
    INSERT INTO memory_collections(id,name,slug,sensitivity,created_at)
      VALUES('notes','Записи','notes','standard','${stamp}');
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<${n+1})
    INSERT INTO memory_entities(id,collection_id,domain,title,payload_json,sensitivity,source_kind,created_at,updated_at)
      SELECT printf('row-%06d',i),'notes','notes',label,json_object('type','note','title',label,'body',label),
             CASE WHEN i>${n} THEN 'sensitive' ELSE 'standard' END,'user','${stamp}','${stamp}'
      FROM (SELECT i,CASE WHEN i>${n} THEN '${marker} ${blocked}' WHEN i=1 THEN '${marker}'
        ELSE 'Запись '||i END label FROM seq);
    INSERT INTO memory_search_fts(entity_id,chunk_id,title,body,terms,aliases)
      SELECT id,NULL,title,title,'','' FROM memory_entities;`);
  const repo=new SqliteMemoryRepository(db as never);
  const all=jest.spyOn(db,"getAllAsync"),first=jest.spyOn(db,"getFirstAsync");
  function reset(){all.mockClear();first.mockClear();}
  async function metrics(){
    let prefix=0,fingerprint=0,rows=0;
    for(const [i,[query]] of all.mock.calls.entries()){
      const batch=await all.mock.results[i].value;
      rows+=batch.length;
      if(query.startsWith("SELECT e.id,e.record_version,e.created_at,e.updated_at "))prefix+=batch.length;
      if(query.startsWith("SELECT e.id,e.record_version,e.created_at,e.updated_at,e.collection_id"))fingerprint+=batch.length;
    }
    return {reads:first.mock.calls.length+all.mock.calls.length,batchRows:rows,prefix,fingerprint};
  }
  return {db,sql:db as unknown as Db,repo,reset,metrics};
}
type Profile=ReturnType<typeof setup>;
const guardForTurn=()=>catalog.createCatalogGuard?.(); // absent in 75091509

async function scan(profile:Profile,n:number){
  const {sql,metrics,reset}=profile;
  reset();
  const start=performance.now();
  const guard=guardForTurn();
  const count=await catalog.countAllowedNotes(sql,{},guard);
  expect(count.count).toBe(n);
  const seen:catalog.CatalogHandle[]=[];
  let cursor={},pages=0;
  // Direct SQL diagnostic only. Never increase a chat's tool budget.
  const limit=n<=2000?Math.ceil(n/20):3;
  while(pages<limit){
    const page=await catalog.listAllowedNotes(sql,{...cursor,limit:20},seen,guard);
    expect(page.records.map(r=>r.id)).toEqual(Array.from({length:Math.min(20,n-seen.length)},(_,i)=>id(n-seen.length-i)));
    seen.push(...page.records.map(({id,version})=>({id,version})));
    expect(page.hasMore).toBe(seen.length<n);
    expect(page.metadataCoverage).toBe(page.hasMore?"partial":"complete_for_filter");
    pages++;
    if(!page.hasMore)break;
    cursor=page.nextCursor!;
  }
  await guard?.verify(sql);
  expect(seen).toHaveLength(Math.min(n,limit*20));
  return {pages,listed:seen.length,ms:Math.round(performance.now()-start),...await metrics()};
}

async function chat(profile:Profile,n:number,provider:"openai"|"anthropic"|"openai-compatible",list:boolean){
  const {sql,repo,reset,metrics}=profile;
  reset();
  const start=performance.now();
  const guard=guardForTurn();
  const bytes:number[]=[];
  const observed:string[]=[];
  const pages=list?Math.min(2,Math.ceil(n/20)):0;
  let next={};
  const transport:typeof fetch=async(_url,init)=>{
    const wire=String(init?.body);
    expect(wire).not.toContain(blocked);
    expect(wire).not.toContain(id(n+1));
    bytes.push(Buffer.byteLength(wire));
    const args={query:null,collectionId:null,limit:20,beforeUpdatedAt:null,beforeId:null,...next};
    const name="list_local_notes",key="call-"+bytes.length,text="Проверено";
    const tool=bytes.length<=pages;
    const message={role:"assistant",content:tool?null:text};
    const data=provider==="openai"?{status:"completed",output:[tool?
      {type:"function_call",name,arguments:JSON.stringify(args),call_id:key}:
      {type:"message",content:[{type:"output_text",text}]}]}:
      provider==="anthropic"?{content:[tool?{type:"tool_use",name,id:key,input:args}:{type:"text",text}]}:
      {choices:[{message:tool?{...message,tool_calls:[{id:key,type:"function",
        function:{name,arguments:JSON.stringify(args)}}]}:message}]};
    return {ok:true,status:200,json:async()=>data} as Response;
  };
  const options:DirectAgentOptions={
    settings:{...defaultDirectPreferences,provider,baseUrl:provider==="openai-compatible"?
      "https://model.example.test/v1":defaultBaseUrl(provider),model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
    prompt:list?"Покажи список записей":marker,history:[],rewrite:false,transport,
    propose:()=>{throw Error("unexpected write");},
    lookup:q=>searchApprovedNotes("eval",q,repo),verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
    verifyCatalog:()=>guard?.active()?guard.verify(sql):undefined,
    list:async(opts,prior)=>{
      const page=await catalog.listAllowedNotes(sql,opts,prior,guard);
      observed.push(...page.records.map(r=>r.id));
      next=page.nextCursor??{};
      return page;
    },
  };
  const result=await runDirectAgent(options);
  expect(result.requests).toBe(pages+1);
  expect(bytes).toHaveLength(pages+1);
  expect(result.text).toBe("Проверено");
  if(list)expect(observed).toEqual(Array.from({length:Math.min(n,40)},(_,i)=>id(n-i)));
  else expect(result.noteSources?.map(s=>s.id)).toContain(id(1));
  return {provider,list,bytes,calls:result.requests,actions:1,tokens:null,
    ms:Math.round(performance.now()-start),...await metrics()};
}

test("selection costs and bounded continuation with a denied neighbour",async()=>{
  const results=[];
  for(const n of [20,21,118,2000,10000,50000]){
    const p=setup(n);
    const writes=()=>p.db.sqlite.prepare("SELECT total_changes() n").get()!.n;
    try{
      const before=writes(),scanCost=await scan(p,n);
      const chats=[];
      for(const provider of ["openai","anthropic","openai-compatible"] as const)
        for(const list of [false,true])chats.push(await chat(p,n,provider,list));
      expect(writes()).toBe(before);
      const guard=guardForTurn();
      if(guard){
        await catalog.listAllowedNotes(p.sql,{limit:20},undefined,guard);
        p.db.sqlite.prepare("UPDATE memory_entities SET sensitivity='sensitive' WHERE id=?").run(id(1));
        await expect(guard.verify(p.sql)).rejects.toThrow("catalog_changed");
      }
      results.push({n,scanCost,chats,revoke:guard?"detected":"guard_absent"});
    }finally{jest.restoreAllMocks();p.db.close();}
  }
  const output=JSON.stringify(results,null,2)+"\n";
  if(process.env.PIA_SCALE_REPORT)writeFileSync(process.env.PIA_SCALE_REPORT,output,{flag:"wx"});
  else console.log(output);
},180000);
