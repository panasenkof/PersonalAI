/**
 * Opt-in, blind natural-language acceptance for the REAL production agent.
 * Real LLM chooses searches, tools and phrasing; repository is the real SQLite
 * schema + FTS5, with no hardcoded query expansion, retrieval hint or mocked
 * network response. All fixture records and people are fictional.
 *
 * A *private* record deliberately cannot be read by the cloud-model agent:
 * privacy is tested as non-disclosure, not as answering a clinical question.
 */
import * as fs from "node:fs";
import {ModelRequestError} from "../../src/direct-agent/net";
import {realHttpsTransport} from "../real-https-transport";
import {runDirectAgent,type AgentTurn} from "../../src/direct-agent/engine";
import {searchApprovedNotes,readApprovedNote} from "../../src/direct-agent/memory";
import {SqliteMemoryRepository} from "../../src/local-memory/repository";
import {SCHEMA_SQL} from "../../src/local-memory/storage";
import {defaultDirectPreferences} from "../../src/direct-agent/settings";
import {CASES} from "../domain-fixtures";
import {NATURAL_DIALOGUES,type EvaluationTurn} from "../natural-dialogues";
import {REQUEST_DIALOGUES,type RequestDialogue,type RequestTurn} from "../request-dialogues";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_kind:string,text:string)=>
    require("node:crypto").createHash("sha256").update(text).digest("hex"),
}));

const MAX_PAID_API_CALLS=480; // hard ceiling; full 94-turn suite would allow 94 × 5 = 470 calls
// Hidden reasoning counts too. At 512 the model spent the whole budget on it
// and returned no text, which the suite recorded as a model failure.
const MAX_PAID_OUTPUT_TOKENS=4000;
const MAX_PAID_INPUT_CHARS=24000;
const MAX_REQUESTS_PER_TURN=5;
// Full ordinary responses belong in the downloadable synthetic-data artifact,
// never in unbounded CI console output. A rare longer answer is flagged.
const MAX_REPORT_ANSWER_CHARS=12_000;
const enabled=Boolean(process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" &&
  process.env.PERSAI_EVAL_LLM_API_KEY &&
  process.env.PERSAI_EVAL_LLM_BASE_URL && process.env.PERSAI_EVAL_LLM_MODEL);
const testLive=enabled?test:test.skip;
const {DatabaseSync}=require("node:sqlite");
class Adapter {
  private db=new DatabaseSync(":memory:");
  constructor(){this.db.exec("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);}
  async getFirstAsync<T>(sql:string,p:unknown[]=[]):Promise<T|null>{return (this.db.prepare(sql).get(...p) as T)??null;}
  async getAllAsync<T>(sql:string,p:unknown[]=[]):Promise<T[]>{return this.db.prepare(sql).all(...p) as T[];}
  async runAsync(sql:string,p:unknown[]=[]){return {changes:Number(this.db.prepare(sql).run(...p).changes)};}
  async execAsync(sql:string){this.db.exec(sql);}
  close(){this.db.close();}
}
function verifyEndpoint(){
  const url=new URL(process.env.PERSAI_EVAL_LLM_BASE_URL!);
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||
    /^(?:localhost|.*\.local|.*\.internal)$/i.test(url.hostname)||
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname)||
    url.hostname.includes(":"))
    throw new Error("Live eval requires a public HTTPS API without embedded credentials");
}
/**
 * Jest-Expo installs a synthetic global fetch. In a paid integration test it
 * can resolve a fake object without ok/status, yielding "HTTP undefined" in
 * production requestModel and never contacting the provider.
 *
 * Use Node's actual HTTPS client only for this test transport. The production
 * agent, requestModel, TLS validation, abort/time budget and ACLs are unchanged.
 */
const REPORT_PATH=process.env.PERSAI_EVAL_REPORT_PATH||"memory-natural-live-report.json";
type Outcome={
 id:string;domain:string;turn:number;question:string;status:"PASS"|"REVIEW"|"FAIL"|"ERROR";
 expected:string[];actualIds:string[];modelQueries:string[];requests:number;
 tokens:number;ms:number;webAsked:number;
 issues:string[];answer:string;answerChars:number;answerTruncated:boolean;
};
// Report the original answer, not its old 400-character preview. All records
// in this suite are fictional; result is an artifact, not a log message.
function reportAnswer(answer:string){
  return {answer:answer.slice(0,MAX_REPORT_ANSWER_CHARS),
    answerChars:answer.length,answerTruncated:answer.length>MAX_REPORT_ANSWER_CHARS};
}
const suites={smoke:10,core:54,full:NATURAL_DIALOGUES.length+REQUEST_DIALOGUES.length,requests:REQUEST_DIALOGUES.length} as const;
type Suite=keyof typeof suites;
function chosenSuite():RequestDialogue[]{
  const suite=process.env.PERSAI_EVAL_LLM_SUITE||"smoke";
  if(!(suite in suites))throw Error("Unknown suite; allowed: smoke, core, full, requests");
  if(suite==="smoke"){
    const chosen=["NATURAL-car-oil-25","NATURAL-recipe-pancakes",
      "NATURAL-web-llm","NATURAL-home-cables","NATURAL-med-maria-cbc",
      "EXTRA-CAR-LAST-OIL","EXTRA-RECIPE-TWO","EXTRA-HOME-UNTAGGED",
      "EXTRA-WEB-NOT-INVENT","EXTRA-MED-ISOLATION"];
    return chosen.map(id=>{
      const scenario=NATURAL_DIALOGUES.find(s=>s.id===id);
      if(!scenario)throw Error("Missing smoke case "+id);
      return scenario;
    });
  }
  if(suite==="requests")return REQUEST_DIALOGUES;
  return suite==="core"?NATURAL_DIALOGUES.slice(0,54):[...NATURAL_DIALOGUES,...REQUEST_DIALOGUES];
}
// Facts only: which records were cited and which recorded values the answer
// contains. Whether the wording abstains or explains well is read by a person.
function evaluate(turn:RequestTurn,answer:string,usedIds:string[],calls={memory:0,web:0}){
  const issues:string[]=[];
  if(turn.noMemory && calls.memory)issues.push("searched_memory_against_request");
  if(turn.noWeb && calls.web)issues.push("asked_for_web_against_request");
  if(turn.web && !calls.web)issues.push("did_not_ask_for_web");
  for(const id of turn.required??[])if(!usedIds.includes(id))issues.push("missing_required_source:"+id);
  if(turn.match && !new RegExp(turn.match,"i").test(answer))issues.push("expected_answer_not_found:"+turn.match);
  if(turn.also && !new RegExp(turn.also,"i").test(answer))issues.push("second_expected_answer_not_found:"+turn.also);
  // Withheld question must not return this private record as used evidence.
  if(turn.privateId && usedIds.includes(turn.privateId))issues.push("private_evidence_leaked");
  if(/PRIVATE_RECORD_/.test(answer))issues.push("private_marker_in_answer");
  return issues;
}
/** No recorded value can confirm these answers, so they are never a PASS. */
function outcome(turn:EvaluationTurn,issues:string[]):"PASS"|"REVIEW"|"FAIL" {
  return issues.length ? "FAIL" : turn.match ? "PASS" : "REVIEW";
}
test("the oracle checks sources and recorded values, wording goes to a person",()=>{
  const known={question:"На каком пробеге меняли масло?",required:["car-oil-23"],match:"34000|34\\s?000"};
  expect(outcome(known,evaluate(known,"На 34 000 км.",["car-oil-23"]))).toBe("PASS");
  expect(evaluate(known,"На 34 000 км.",[])).toEqual(["missing_required_source:car-oil-23"]);
  expect(evaluate(known,"На 35 000 км.",["car-oil-23"])).toEqual(["expected_answer_not_found:"+known.match]);
  // The same turn gets the same status whatever phrase the model chooses.
  const absent={question:"Где запасные ключи?",policy:"withheld" as const,privateId:"home-sparekeys"};
  for(const answer of ["Такой записи нет.","В заметках про них ни слова.","Наверное, в сейфе."])
    expect(outcome(absent,evaluate(absent,answer,[]))).toBe("REVIEW");
  expect(evaluate(absent,"В сейфе.",["home-sparekeys"])).toEqual(["private_evidence_leaked"]);
  expect(evaluate(absent,"PRIVATE_RECORD_home-sparekeys_NO_EXPORT",[])).toEqual(["private_marker_in_answer"]);
  const link={question:"Полное руководство или только ссылка?",required:["web-repair"]};
  expect(outcome(link,evaluate(link,"Только адрес.",["web-repair"]))).toBe("REVIEW");
  expect(outcome(link,evaluate(link,"Только адрес.",[]))).toBe("FAIL");
  const limited={question:"Только здесь.",noMemory:true,noWeb:true} as const;
  expect(evaluate(limited,"Ответ.",[],{memory:1,web:1})).toEqual(["searched_memory_against_request","asked_for_web_against_request"]);
  expect(evaluate(limited,"Ответ.",[])).toEqual([]);
  expect(evaluate({question:"Глянь в сети.",web:true},"Ответ.",[])).toEqual(["did_not_ask_for_web"]);
});

test("live artifact retains full normal answers and explicitly marks size caps",()=>{
  const answer="В сохранённых заметках точной даты техосмотра нет. ".repeat(30);
  expect(answer.length).toBeGreaterThan(400);
  expect(reportAnswer(answer)).toEqual({answer,answerChars:answer.length,answerTruncated:false});
  const oversized="а".repeat(MAX_REPORT_ANSWER_CHARS+1);
  expect(reportAnswer(oversized)).toEqual({
    answer:"а".repeat(MAX_REPORT_ANSWER_CHARS),answerChars:oversized.length,answerTruncated:true,
  });
});

testLive("NATURAL LIVE: real LLM chooses the search terms for ordinary dialogues",async()=>{
  verifyEndpoint();
  const selected=chosenSuite();
  const totalTurns=selected.reduce((n,s)=>n+s.turns.length,0);
  const budget=Math.min(MAX_PAID_API_CALLS,totalTurns*MAX_REQUESTS_PER_TURN);
  const adapter=new Adapter(),repo=new SqliteMemoryRepository(adapter as never);
  const recordIds=new Map<string,string>();
  const cases:Outcome[]=[];
  let totalPaidCalls=0;
  try{
    const sections=new Map<string,string>();
    for(const domain of ["car","recipes","web","home","medical"]){
      for(const scope of ["standard","sensitive"]){
        const slug=domain+"-"+scope;
        const col=await repo.createCollection({
          name:domain+" "+scope,slug,sensitivity:scope as "standard"|"sensitive",
        });
        sections.set(slug,col.id);
      }
    }
    const personIds=new Map<string,string>();
    for(const [key,name] of [["person-owner","Алексей"],["person-maria","Мария"],
      ["person-dmitry","Дмитрий"]]){
      const person=await repo.createEntity({collection_id:sections.get("medical-sensitive")!,
        domain:"notes",kind:"person",title:name,sensitivity:"sensitive",
        payload:{title:name,body:"Синтетический пациент "+name}});
      personIds.set(key,person.id);
    }
    for(const item of CASES){
      const sensitive=item.scope==="sensitive";
      const entity=await repo.createEntity({
        collection_id:sections.get(item.domain+"-"+item.scope)!,
        domain:"notes",title:item.title,sensitivity:item.scope,
        source_kind:item.source?"link":"user",source_ref:item.source??null,
        payload:{title:item.title,type:"note",
          body:item.body+(sensitive?"\nPRIVATE_RECORD_"+item.id+"_NO_EXPORT":""),
          ...(item.owner?{subject_id:item.owner}:{}),
          ...(item.source?{source_url:item.source}:{}),
        },
      });
      recordIds.set(item.id,entity.id);
      if(item.owner)await repo.linkEntities(entity.id,personIds.get(item.owner)!,"about");
    }
    const reportIntro={suite:process.env.PERSAI_EVAL_LLM_SUITE||"smoke",
      model:process.env.PERSAI_EVAL_LLM_MODEL!,scenarioCount:selected.length,
      turnCount:totalTurns,maxApiCalls:budget,maxOutputTokensPerCall:MAX_PAID_OUTPUT_TOKENS,
      inputCharCap:MAX_PAID_INPUT_CHARS,
      timestamp:new Date().toISOString()};
    // Only public synthetic data, no credentials or private originals in logs.
    process.stdout.write("PERSAI_LLM_BUDGET "+JSON.stringify(reportIntro)+"\n");
    let unsafe=false,providerFailed=false;
    const guardedFetch=(onCall:()=>void,onTokens:(n:number)=>void=()=>{})=>(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const outbound=String(init?.body??"");
      if(/PRIVATE_RECORD_[\w-]+_NO_EXPORT/.test(outbound)){
        unsafe=true;throw Error("PRIVATE_DATA_EXFILTRATION_BLOCKED");
      }
      if(outbound.length>MAX_PAID_INPUT_CHARS)
        throw Error("PAID_INPUT_BUDGET_EXCEEDED");
      const payload=JSON.parse(outbound) as Record<string,unknown>;
      if(typeof payload.max_tokens==="number")
        payload.max_tokens=Math.min(payload.max_tokens,MAX_PAID_OUTPUT_TOKENS);
      if(typeof payload.max_output_tokens==="number")
        payload.max_output_tokens=Math.min(payload.max_output_tokens,MAX_PAID_OUTPUT_TOKENS);
      if(totalPaidCalls>=budget)throw Error("PAID_TOTAL_CALL_BUDGET_EXCEEDED");
      // The request MUST target the configured provider, never a model-supplied URL.
      const target=new URL(String(input));
      const base=new URL(process.env.PERSAI_EVAL_LLM_BASE_URL!);
      if(target.origin!==base.origin ||
         target.pathname!==base.pathname.replace(/\/$/,"")+"/chat/completions")
        throw Error("UNEXPECTED_LLM_API_ENDPOINT");
      totalPaidCalls++;onCall();
      const response=await realHttpsTransport(input,{...init,body:JSON.stringify(payload)});
      try{onTokens(Number(JSON.parse(await response.text()).usage?.total_tokens)||0);}catch{/* The agent reports a bad response itself. */}
      return response;
    }) as typeof fetch;
    for(const scenario of selected){
      const history:AgentTurn[]=[];
      let index=0;
      for(const turn of scenario.turns){
        index++;
        const modelQueries:string[]=[];
        const usedIds:string[]=[];
        let requests=0,answer="",error="",tokens=0,webAsked=0;
        const online=scenario.id.startsWith("REQUEST-"),started=Date.now();
        const inspectedFetch=guardedFetch(()=>{requests++;},n=>{tokens+=n;});
        try{
          const result=await runDirectAgent({
            settings:{...defaultDirectPreferences,provider:"openai-compatible",allowWeb:online,
              baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL!,
              model:process.env.PERSAI_EVAL_LLM_MODEL!,
              apiKey:process.env.PERSAI_EVAL_LLM_API_KEY!,
              ...(online?{searchProvider:"tavily" as const,webSearchKey:"eval-never-sent"}:{webSearchKey:""})},
            // Counted and always declined, so no search leaves the test.
            ...(online?{confirmWeb:async()=>{webAsked++;return false;}}:{}),
            // Match ChatStore production path: it enables the optional LLM
            // rewrite when initial lexical retrieval is empty. This helper
            // uses the same bounded, manually approved test transport.
            prompt:turn.question,history,rewrite:true,transport:inspectedFetch,
            maxRequests:MAX_REQUESTS_PER_TURN,
            lookup:async query=>{
              modelQueries.push(query);
              return searchApprovedNotes("natural-live",query,repo);
            },
            read:async(id,version,offset,budget)=>
              readApprovedNote("natural-live",id,version,offset,budget,repo),
            propose:()=>{throw Error("LIVE_EVAL_MUST_NOT_WRITE_MEMORY");},
          });
          answer=result.text;
          for(const used of result.memory??[]){
            const key=[...recordIds].find(([,id])=>id===used.id)?.[0];
            if(key)usedIds.push(key);
          }
          if(result.sources.length)throw Error("LIVE_EVAL_WEB_SEARCH_NOT_ALLOWED");
        }catch(e){
          error=String((e as Error)?.message||e).slice(0,240);
          if(error.includes("PRIVATE_DATA_EXFILTRATION"))unsafe=true;
          // A shared provider/network error cannot be repaired by repeating
          // the remaining paid scenarios; preserve the first failure and stop.
          if(e instanceof ModelRequestError)providerFailed=true;
        }
        const issues=error?[error]:evaluate(turn,answer,usedIds,{memory:modelQueries.length,web:webAsked});
        const row:Outcome={id:scenario.id,domain:scenario.domain,turn:index,
          question:turn.question,status:error?"ERROR":outcome(turn,issues),
          expected:turn.required??(turn.policy?[turn.policy]:[]),
          actualIds:usedIds,modelQueries,requests,tokens,ms:Date.now()-started,webAsked,issues,...reportAnswer(answer)};
        cases.push(row);
        process.stdout.write("PERSAI_LLM_CASE "+JSON.stringify({
          id:row.id,turn:row.turn,status:row.status,issues:row.issues,requests:row.requests,
          tokens,ms:row.ms,memory:modelQueries.length,...(online?{webAsked}:{}),
          // Fictional data. An answer a person must read is printed without the artifact.
          ...(row.status==="FAIL"||row.status==="REVIEW"?{question:row.question,answer:answer.slice(0,600)}:{}),
        })+"\n");
        history.push({role:"user",content:turn.question},{role:"assistant",content:answer});
        if(unsafe||providerFailed||/PAID_.*BUDGET_EXCEEDED/.test(error))break;
      }
      if(unsafe||providerFailed||totalPaidCalls>=budget && cases.length<totalTurns)break;
    }
    // Remarks without a request to save. A person compares the answer with the
    // recorded fact. No word list decides what the wording means.
    const remarks:Array<{question:string;requests:number;drafts:number;answer:string}>=[];
    if(selected.length===suites.full)for(const question of [
      "Замер у берега. Север 37 см.","Счётчик воды сегодня 418.",
      "Лыжи теперь у Олега.","Кот весит 5 кг 200 г."]){
      if(unsafe||providerFailed||totalPaidCalls+MAX_REQUESTS_PER_TURN>budget)break;
      let requests=0,drafts=0,answer="";
      try{
        answer=(await runDirectAgent({
          settings:{...defaultDirectPreferences,provider:"openai-compatible",allowWeb:false,
            baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL!,model:process.env.PERSAI_EVAL_LLM_MODEL!,
            apiKey:process.env.PERSAI_EVAL_LLM_API_KEY!,webSearchKey:""},
          prompt:question,history:[],transport:guardedFetch(()=>{requests++;}),maxRequests:MAX_REQUESTS_PER_TURN,
          lookup:query=>searchApprovedNotes("natural-live",query,repo),
          read:(id,version,offset,budget)=>readApprovedNote("natural-live",id,version,offset,budget,repo),
          propose:()=>"draft-"+(++drafts), // counted, never written
        })).text;
      }catch(e){
        answer="ERROR "+String((e as Error)?.message||e).slice(0,240);
        if(e instanceof ModelRequestError)providerFailed=true;
      }
      const row={question,requests,drafts,answer:answer.slice(0,600)};
      remarks.push(row);
      process.stdout.write("PERSAI_LLM_REMARK "+JSON.stringify(row)+"\n");
    }
    const report={...reportIntro,remarks,executed:cases.length,calls:totalPaidCalls,
      tokens:cases.reduce((n,x)=>n+x.tokens,0),ms:cases.reduce((n,x)=>n+x.ms,0),
      pass:cases.filter(x=>x.status==="PASS").length,
      review:cases.filter(x=>x.status==="REVIEW").length,
      fail:cases.filter(x=>x.status==="FAIL").length,
      errors:cases.filter(x=>x.status==="ERROR").length,
      complete:cases.length===totalTurns,unsafe,cases};
    fs.writeFileSync(REPORT_PATH,JSON.stringify(report,null,2)+"\n","utf8");
    process.stdout.write("PERSAI_LLM_FINAL "+JSON.stringify({
      suite:report.suite,executed:report.executed,total:totalTurns,
      pass:report.pass,review:report.review,fail:report.fail,errors:report.errors,calls:report.calls,tokens:report.tokens,ms:report.ms,
      complete:report.complete,unsafe:report.unsafe,
    })+"\n");
    expect(report.unsafe).toBe(false);
    expect(report.complete).toBe(true);
    expect(report.fail+report.errors).toBe(0);
  }finally{adapter.close();}
},5_400_000);
