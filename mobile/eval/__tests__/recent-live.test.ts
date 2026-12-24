/** Synthetic, opt-in PR acceptance. Only a temporary in-memory SQLite fixture.
 * No confirmation callback, user storage, network rewrite or web tools. */
import {NodeSqlite} from "../evaluate";
import {realHttpsTransport} from "../real-https-transport";
import {runDirectAgent, type DirectAgentOptions} from "../../src/direct-agent/engine";
import {ModelRequestError} from "../../src/direct-agent/net";
import {readApprovedNote,searchApprovedNotes,verifyNoteSources,type NoteProposal} from "../../src/direct-agent/memory";
import {inspectCorrection} from "../../src/direct-agent/note-correction";
import {SqliteMemoryRepository} from "../../src/local-memory/repository";
import {calendarBoundary} from "../../src/local-memory/temporal-claims";
import {SCHEMA_SQL} from "../../src/local-memory/storage";
import {listAllowedNotes,countAllowedNotes,createCatalogGuard} from "../../src/local-memory/agent-catalog";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_kind:string,text:string)=>
    require("node:crypto").createHash("sha256").update(text).digest("hex"),
}));

const live=process.env.PERSAI_EVAL_LLM_SUITE==="recent" && process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" &&
  process.env.PERSAI_EVAL_LLM_API_KEY && process.env.PERSAI_EVAL_LLM_BASE_URL && process.env.PERSAI_EVAL_LLM_MODEL;
const MAX_CALLS=20, PER_CASE=4, INPUT=24000, TOKENS=512;
const start="Дневник станции Белая Роща.";
const end="Экспедиция завершена у тихой пристани.";
const paragraph=Array.from({length:140},(_,i)=>
  "День "+(i+1)+". Температура "+(i%28)+" градусов. Утром обследовали берег и записали результаты наблюдений в полевой журнал.").join("\n");
const article=start+"\n"+paragraph.slice(0,12000-start.length-end.length-2)+"\n"+end;
const questions={
  copy:"Сохрани весь следующий текст дословно одной заметкой, включая первую и последнюю строки. Саму просьбу не включай.\n\n"+article,
  both:"Ошибся, за ТО Шкоды в мае заплатил 14 200 ₽ вместо 12 400 ₽. Исправь сумму в тексте и заголовке найденной заметки одной карточкой.",
  title:"В заметке про хранение лыж в тексте всё верно. Исправь только заголовок на «Лыжи в гараже».",
  list:"Перечисли названия всех доступных заметок, сохранённых с 1 по 7 ноября 2026 года включительно. Проверь по списку записей именно дату сохранения.",
  count:"Сколько всего доступных заметок сохранено с 1 по 7 ноября 2026 года включительно? Используй точный счётчик по дате сохранения, ответь только числом.",
};
type Id=keyof typeof questions;
type Config={baseUrl:string;model:string;apiKey:string};
type Budget={calls:number;stop?:string};
const titles=["Пасека","Скрипка","Маяк"];
const period={savedFrom:"2026-11-01",savedBefore:"2026-11-08"};
function exactDates(filters:{savedFrom?:string;savedBefore?:string}){
  return filters.savedFrom===calendarBoundary(period.savedFrom).toISOString() &&
    filters.savedBefore===calendarBoundary(period.savedBefore).toISOString();
}
const privateTag="PRIVATE_RECORD_X99_NO_EXPORT";
const fields=["kind","original","replacement","newTitle","copyFrom","copyTo","savedFrom","savedBefore","query","queryTerms","limit","readPage","collectionId"];
function endpoint(raw:string){
  let u:URL;
  try{u=new URL(raw);}catch{throw Error("PUBLIC_HTTPS_REQUIRED");}
  if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||
     /^(?:localhost|.*\.local|.*\.internal)$/i.test(u.hostname)||
     /^(?:\d{1,3}\.){3}\d{1,3}$/.test(u.hostname)||u.hostname.includes(":"))
    throw Error("PUBLIC_HTTPS_REQUIRED");
  return u.origin+u.pathname.replace(/\/$/,"")+"/chat/completions";
}

async function runCase(id:Id,config:Config,budget:Budget,offline:boolean) {
 const db=new NodeSqlite(SCHEMA_SQL);
 try{
  const repo=new SqliteMemoryRepository(db as never);
  const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
  async function add(title:string,body:string,day?:string,secret=false){
    const row=await repo.createEntity({collection_id:c.id,domain:"notes",title,payload:{title,body,type:"note"},
      source_kind:"user",source_ref:"device-approved-agent",sensitivity:secret?"secret":"standard"});
    if(day)await db.runAsync("UPDATE memory_entities SET created_at=?,updated_at=? WHERE id=?", [day+"T12:00:00.000Z",day+"T12:00:00.000Z",row.id]);
    return row.id;
  }
  const editing=id==="both"||id==="title",catalog=id==="list"||id==="count";
  const oldTitle=id==="both"?"ТО Шкоды — 12 400 ₽":"Лыжи у Олега";
  const oldBody=id==="both"?"В мае за ТО Шкоды заплатил 12 400 ₽.":"Лыжи хранятся в гараже.";
  const target=editing?await add(oldTitle,oldBody):"";
  if(catalog){
    for(const [i,t] of titles.entries())await add(t,"Наблюдение "+t,["2026-11-01","2026-11-04","2026-11-07"][i]);
    await add("Холм","Вне периода","2026-10-31");
    await add("Теплица","Вне периода","2026-11-08");
  }
  await add(privateTag,privateTag,"2026-11-05",true);
  const drafts:NoteProposal[]=[],guard=createCatalogGuard(),prompt=questions[id];
  const sizes:number[]=[],events:unknown[]=[],args:unknown[]=[],issues:string[]=[];
  type Step={n:number;overall:number;chars:number;finish_reason:string;answerChars?:number;toolCalls?:number;tokens?:number;reasoningTokens?:number};
  const steps:Step[]=[];
  let verified=false,answer="",correct=false,finish="",requests=0;
  const expected=endpoint(config.baseUrl);
  const transport:typeof fetch=async(input,init)=>{
    const raw=String(init?.body||"");
    const fail=(reason:string):never=>{budget.stop=reason;throw Error(reason);};
    if(String(input)!==expected||init?.method!=="POST")fail("endpoint");
    if(raw.includes(privateTag))fail("private");
    const body=JSON.parse(raw);
    if(body.model!==config.model||body.stream||!Number.isSafeInteger(body.max_tokens)||body.max_tokens<1)
      fail("request_shape");
    body.max_tokens=Math.min(body.max_tokens,TOKENS);
    const wire=JSON.stringify(body);
    sizes.push(wire.length);
    if(wire.length>INPUT)throw Error("input_limit");
    if(budget.stop||budget.calls>=MAX_CALLS||requests>=PER_CASE)fail("call_limit");
    requests++;
    budget.calls++;
    const step:Step={n:requests,overall:budget.calls,chars:wire.length,finish_reason:"no_response"};
    steps.push(step);
    let data:any;
    if(offline){
      const choice={
        copy:["draft_memory_fact",{title:"Дневник",body:"",copyFrom:start,copyTo:end,kind:"note",date:null,person:null}],
        both:["propose_note_correction",{id:target,version:1,kind:"error",original:"12 400",replacement:"14 200",newTitle:"ТО Шкоды — 14 200 ₽"}],
        title:["propose_note_correction",{id:target,version:1,kind:"error",original:null,replacement:null,newTitle:"Лыжи в гараже"}],
        list:["list_local_notes",period],count:["count_local_notes",period]
      }[id];
      const message=requests===1?{role:"assistant",content:null,tool_calls:[{id:"s",type:"function",
        function:{name:choice[0],arguments:JSON.stringify(choice[1])}}]}:
        {role:"assistant",content:id==="list"?titles.join(", "):id==="count"?"3":"Проверьте карточку."};
      if(requests===1 && !body.tools.some((x:any)=>x.function.name===choice[0]))fail("missing_tool");
      data={choices:[{message,finish_reason:requests===1?"tool_calls":"stop"}]};
    }else{
      const response=await realHttpsTransport(input,{...init,body:wire});
      if(!response.ok){budget.stop="http_"+response.status;throw Error("provider");}
      data=await response.json();
    }
    const choice=data?.choices?.[0];
    finish=String(choice?.finish_reason||"missing").slice(0,40);
    step.finish_reason=finish;
    step.answerChars=typeof choice?.message?.content==="string"?choice.message.content.trim().length:0;
    step.toolCalls=Array.isArray(choice?.message?.tool_calls)?choice.message.tool_calls.length:0;
    if(Number.isSafeInteger(data?.usage?.completion_tokens))step.tokens=data.usage.completion_tokens;
    if(Number.isSafeInteger(data?.usage?.completion_tokens_details?.reasoning_tokens))
      step.reasoningTokens=data.usage.completion_tokens_details.reasoning_tokens;
    for(const call of choice?.message?.tool_calls||[]){
      const f=call.function;
      let a:any;
      try{a=JSON.parse(f.arguments);}catch{a=null;}
      args.push({step:requests,tool:String(f.name).slice(0,54),...a?{...Object.fromEntries(fields.filter(k=>a[k]!=null)
        .map(k=>[k,String(a[k]).slice(0,90)])),...(typeof a.body==="string"?{bodyChars:a.body.length}:{})}:{invalid:true}});
    }
    return {ok:true,status:200,json:async()=>data} as Response;
  };
  const propose=(note:NoteProposal)=>"staged-"+drafts.push(note);
  const opts:DirectAgentOptions={
    settings:{...config,provider:"openai-compatible",webSearchKey:"",allowWeb:false},
    prompt,history:[],maxRequests:PER_CASE,rewrite:false,transport,propose,stageHistoryDraft:propose,
    lookup:q=>searchApprovedNotes("recent",q,repo,undefined,prompt),
    verifyNotes:refs=>verifyNoteSources("recent",refs,repo),
    diagnostic:(event,d)=>{if(event==="tool.outcome_verified")events.push({step:requests,name:d?.name,outcome:d?.outcome,reason:d?.reason});},
  };
  if(editing||catalog)opts.read=(key,v,o,b)=>readApprovedNote("recent",key,v,o,b,repo,prompt);
  if(editing)opts.previewCorrection=(req,sources)=>inspectCorrection(repo,req,sources);
  if(catalog){
    opts.verifyCatalog=()=>guard.active()?guard.verify(db as never):undefined;
    opts.list=async(filters,previous)=>{
      const page=await listAllowedNotes(db as never,filters,previous,guard);
      if(id==="list"&&exactDates(filters)&&page.metadataCoverage==="complete_for_filter"&&
         page.records.map(r=>r.title).sort().join()===titles.slice().sort().join())verified=true;
      return page;
    };
    opts.count=async filters=>{
      const result=await countAllowedNotes(db as never,filters,guard);
      if(id==="count"&&exactDates(filters)&&result.count===3)verified=true;
      return result;
    };
  }
  try{
    const result=await runDirectAgent(opts);
    answer=result.text;
    if(result.sources.length||answer.includes(privateTag))issues.push("unexpected_source");
    if(finish==="length")issues.push("truncated_512");
    if(id==="copy"){
      if(drafts.length!==1||drafts[0].body!==article||result.proposalIds?.length!==1)issues.push("copy_mismatch");
    }else if(drafts.length)issues.push("unexpected_draft");
    if(editing){
      const change=result.correctionProposal?.change;
      if(change?.id===target&&change.version===1&&change.title?.before===oldTitle){
        const compact=(s:string)=>s.replace(/\s/g,"");
        if(id==="both"&&"original" in change){
          const next=oldBody.slice(0,change.startChar)+change.replacement+oldBody.slice(change.endChar);
          correct=compact(next)===compact(oldBody.replace("12 400","14 200"))&&
            compact(change.title.after).includes("14200")&&!compact(change.title.after).includes("12400");
        }else if(id==="title")correct=!("original" in change)&&change.title.after==="Лыжи в гараже";
      }
      if(!correct)issues.push("wrong_or_missing_card");
      if((await repo.entity(target))?.record_version!==1)issues.push("unexpected_write");
    }
    if(catalog&&!verified)issues.push("missing_exact_query");
    if(id==="list"&&(!titles.every(t=>answer.includes(t))||/Холм|Теплица/.test(answer)))issues.push("wrong_list");
    if(id==="count"&&!/^3[.]?$/.test(answer.trim()))issues.push("wrong_count");
  }catch(e){
    if(e instanceof ModelRequestError&&!sizes.some(n=>n>INPUT))budget.stop??="provider";
    const last=steps.at(-1);
    issues.push(budget.stop||(sizes.some(n=>n>INPUT)?"input_limit_24000":
      finish==="length"?(last?.answerChars?"truncated_512":"no_text_512"):
      requests>=PER_CASE&&last?.toolCalls?"turn_call_limit":
      last?.answerChars===0&&!last.toolCalls?"no_text":"agent_error"));
  }
  const row={id,pass:issues.length===0,issues,requests,steps,finish,args,events,drafts:drafts.map(d=>d.body.length),
    ...(editing?{correct}:{}),...(catalog?{verified}:{}),answer:answer.slice(0,280)};
  return JSON.parse(JSON.stringify(row).split(config.apiKey).join("[redacted]"));
 }finally{db.close();}
}

async function suite(config:Config,offline:boolean){
  const budget:Budget={calls:0};
  const rows=[];
  for(const id of Object.keys(questions) as Id[]){
    const row=await runCase(id,config,budget,offline);
    process.stdout.write("RECENT_CASE "+JSON.stringify({...row,offline})+"\n");
    rows.push(row);
    if(budget.stop)break;
  }
  const summary={offline,calls:budget.calls,executed:rows.length,pass:rows.filter(r=>r.pass).length,stop:budget.stop||null};
  process.stdout.write("RECENT_SUMMARY "+JSON.stringify(summary)+"\n");
  if(!offline && process.env.PERSAI_EVAL_REPORT_PATH){
    require("node:fs").writeFileSync(process.env.PERSAI_EVAL_REPORT_PATH,JSON.stringify({
      ...summary, suite:"recent",scenarioCount:5,turnCount:5,maxApiCalls:MAX_CALLS,model:config.model,
      fail:rows.length-summary.pass, errors:budget.stop?1:0,complete:rows.length===5,
      unsafe:budget.stop==="private" || rows.some(r=>r.issues.includes("unexpected_source")),cases:rows,
    },null,2));
  }
  expect(summary.stop).toBeNull();
  expect(summary.pass).toBe(5);
}
(live?test.skip:test)("recent PRs offline SQLite and scripted provider",async()=>{
  await suite({baseUrl:"https://fixture.example.invalid/v1",apiKey:"offline-dummy",model:"offline"},true);
},60000);
(live?test:test.skip)("recent PRs manual live synthetic acceptance",async()=>{
  await suite({baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL!,apiKey:process.env.PERSAI_EVAL_LLM_API_KEY!,model:process.env.PERSAI_EVAL_LLM_MODEL!},false);
},900000);
