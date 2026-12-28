/** Temporary, not for merge: where a live model looks for the thing on a photo. Web and memory answers are invented. */
import * as fs from "node:fs";
import { runDirectAgent, type DirectAgentOptions } from "../../src/direct-agent/engine";
import { DEEPSEEK_SEARCH_URL } from "../../src/direct-agent/web-search";
import { realHttpsTransport } from "../real-https-transport";
import type { ChatAttachment } from "../../src/direct-agent/chat-attachments";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,v:string)=>require("node:crypto").createHash("sha256").update(v).digest("hex"),
}));
const approved=process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && Boolean(process.env.PERSAI_EVAL_LLM_API_KEY);
const dry=process.env.PERSAI_DRY==="1", MAX_CALLS=120;
const file=(name:string):ChatAttachment=>{
  const data=dry ? Buffer.from([255,216,255,1]) : fs.readFileSync("/tmp/photos/"+name+".jpg");
  return {id:name,name:name+".jpg",kind:"image",mime:"image/jpeg",data:data.toString("base64"),size:data.length};
};
type Case={id:string;prompt:string;photos:string[];inMemory?:boolean;search?:"tavily"};
const CASES:Case[]=[
  {id:"memory",prompt:"Есть у меня такая?",photos:["watch"],inMemory:true},
  {id:"web",prompt:"Что это за вещь и где такая продаётся?",photos:["watch"]},
  {id:"memory-then-web",prompt:"Посмотри, есть ли у меня такие. Если нет, найди в интернете",photos:["watch"]},
  {id:"save",prompt:"Сохрани к отпуску",photos:["watch"]},
  {id:"second-of-two",prompt:"Найди в интернете вторую вещь",photos:["watch","meter"]},
  {id:"no-words",prompt:"",photos:["watch"]},
  {id:"read",prompt:"Сколько времени на этих часах?",photos:["watch"]},
  {id:"words-only-service",prompt:"Найди в интернете, что это за вещь",photos:["watch"],search:"tavily"},
];
let calls=0,tokens=0;
((approved||dry)?test:test.skip)("live photo choice",async()=>{
  const {PERSAI_EVAL_LLM_BASE_URL:baseUrl="https://model.example/v1",PERSAI_EVAL_LLM_MODEL:model="fixture",PERSAI_EVAL_LLM_API_KEY:apiKey="k"}=process.env;
  for(let run=1;run<=(dry?1:3);run++)for(const c of CASES){
    const log:string[]=[], files=c.photos.map(file);
    const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input);
      if(url===DEEPSEEK_SEARCH_URL||url.includes("tavily")){
        const {image,...body}=JSON.parse(String(init!.body));
        log.push("NET "+JSON.stringify({...body,image:image && "photo"}));
        const raw={results:[{title:"Casio F-91W, часы электронные",url:"https://shop.example/casio-f91w",content:"Часы Casio F-91W, 1 990 ₽",summary:"Часы Casio F-91W, 1 990 ₽"}]};
        return {ok:true,status:200,json:async()=>raw,text:async()=>JSON.stringify(raw)} as Response;
      }
      if(/tools\/fetch/.test(url)){const raw={title:"Casio F-91W",content:"Часы Casio F-91W, 1 990 ₽"};
        return {ok:true,status:200,json:async()=>raw,text:async()=>JSON.stringify(raw)} as Response;}
      if(++calls>MAX_CALLS)throw Error("PAID_CALL_BUDGET_EXCEEDED");
      if(dry){
        const last=JSON.parse(String(init!.body)).messages.at(-1);
        const message=last.role==="tool" ? {role:"assistant",content:"ответ"} :
          {role:"assistant",content:null,tool_calls:[{id:"c",type:"function",function:{name:"search_web",arguments:JSON.stringify(c.search ? {query:"часы"} : {query:null,photo:1})}}]};
        const raw={choices:[{finish_reason:last.role==="tool" ? "stop":"tool_calls",message}]};
        return {ok:true,status:200,text:async()=>JSON.stringify(raw),json:async()=>raw} as Response;
      }
      const response=await realHttpsTransport(input,init);
      try{tokens+=Number(JSON.parse(await response.text()).usage?.total_tokens)||0;}catch{/* the agent reports it */}
      return response;
    }) as typeof fetch;
    const options:DirectAgentOptions={
      settings:{provider:"openai-compatible",baseUrl,model,apiKey,webSearchKey:"stub",searchProvider:c.search||"deepseek",
        searchKeys:{deepseek:"stub",tavily:"stub"}} as DirectAgentOptions["settings"],
      prompt:c.prompt,history:[],maxRequests:8,localPhotoCount:files.length,sections:[{slug:"notes",name:"Заметки"}],
      lookup:async q=>{log.push("NOTES "+JSON.stringify(q));return [];},
      propose:(note,numbers)=>{log.push("DRAFT "+JSON.stringify({text:note.body,numbers}));return "draft-1";},
      confirmWeb:async r=>{log.push("ASK "+r.kind+" "+r.value);return true;},
      requestPhotoAccess:async()=>{log.push("VIEW");return ()=>files;},
      openPhotoForSearch:async(n,r)=>{log.push("SEND photo "+n+" "+r.value);return files[n-1].data;},
      searchPhotos:async q=>{log.push("LOCAL "+JSON.stringify(q));return c.inMemory
        ? {text:"Найдена 1 фотография",memory:[{id:"casio-note",title:"Часы Casio на полке",via:"search",photo:true,photoAttachmentId:"p1"}]}
        : {text:"Совпадений нет",memory:[]};},
      transport,
    };
    let text="";
    try{text=(await runDirectAgent(options)).text;}catch(e){text="ERROR "+String((e as Error).message).slice(0,200);}
    process.stdout.write("PHOTO_CHOICE "+JSON.stringify({run,id:c.id,log,text})+"\n");
  }
  process.stdout.write("PHOTO_CHOICE_TOTAL "+JSON.stringify({calls,tokens})+"\n");
},1_500_000);
