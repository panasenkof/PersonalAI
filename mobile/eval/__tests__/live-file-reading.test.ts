/** Opt-in, paid. The production reader sends synthetic speech and scanned pages
 * to the configured service. Native pieces (audio decoder, PDF raster) are
 * replaced by ready files; requests, splitting and parsing are the app's own. */
import * as fs from "node:fs";
import * as path from "node:path";
import {request} from "node:https";
import {realHttpsTransport} from "../real-https-transport";
import {readThroughService} from "../../src/media/extract";
import {testConnection} from "../../src/test-support/connection";
import {speech,scans} from "../live-files/texts.json";

const dir=process.env.PERSAI_EVAL_FILES || "/tmp/lf";
jest.mock("expo-file-system/legacy",()=>({EncodingType:{Base64:"base64"},
  getInfoAsync:async()=>({exists:true,isDirectory:false,size:1000}),
  readAsStringAsync:async(uri:string)=>require("node:fs").readFileSync(uri.slice(7)).toString("base64")}));
jest.mock("../../src/media/speech-wav",()=>{
  const real=jest.requireActual("../../src/media/speech-wav"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
  return {...real,
    decodeSpeech:async(uri:string)=>{
      const pcm=fs.readFileSync(uri.slice(7)).subarray(44);
      return Float32Array.from({length:pcm.length>>1},(_,i)=>pcm.readInt16LE(i*2)/32768);
    },
    withWavFile:async(samples:Float32Array,use:(uri:string)=>Promise<unknown>)=>{
      const file=path.join(os.tmpdir(),"part-"+Math.random()+".wav");fs.writeFileSync(file,real.wavBytes(samples));
      try{return await use("file://"+file);}finally{fs.unlinkSync(file);}
    }};
});
jest.mock("../../src/media/pdf-pages",()=>({...jest.requireActual("../../src/media/pdf-pages"),
  extractPdfPages:async()=>{throw Error("В PDF не найден текстовый слой");}}));
jest.mock("../../src/media/pdf-page-preview",()=>({deletePdfPagePreview:async()=>{},
  renderPdfPage:async(uri:string,page:number)=>({uri:uri.replace(".pdf","-"+page+".jpg"),page,pageCount:2})}));
jest.mock("../../src/media/russian-ocr",()=>({refreshRussianOcrStatus:jest.fn(),getRussianOcrStatus:()=>({ready:false})}));
jest.mock("../../src/media/device-speech",()=>({transcribeOnDevice:jest.fn()}));

const enabled=process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && process.env.PERSAI_EVAL_LLM_API_KEY;
const settings={...testConnection("openai-compatible","live"),baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL||"https://api.deepseek.com",
  model:process.env.PERSAI_EVAL_LLM_MODEL||"m",apiKey:process.env.PERSAI_EVAL_LLM_API_KEY||"k"};
let requests=0;
const usage:unknown[]=[];
/** React Native sends {uri,name,type} parts itself; Node has to do it here. */
const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(++requests>30)throw Error("PAID_CALL_BUDGET_EXCEEDED");
  if(typeof init?.body==="string"){
    const response=await realHttpsTransport(input,init),raw:any=await response.json();
    usage.push(raw?.usage?.total_tokens);
    return {...response,text:async()=>JSON.stringify(raw),json:async()=>raw} as Response;
  }
  const part:any=(init!.body as any).parts[0],boundary="persai"+Date.now();
  const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${part.name}"\r\nContent-Type: ${part.type}\r\n\r\n`),
    fs.readFileSync(part.uri.slice(7)),Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return new Promise<Response>((resolve,reject)=>{
    const sent=request(new URL(String(input)),{method:"POST",headers:{...init!.headers as Record<string,string>,
      "Content-Type":"multipart/form-data; boundary="+boundary,"Content-Length":body.length}},response=>{
      let data="";response.setEncoding("utf8").on("data",c=>{data+=c;}).on("end",()=>resolve({ok:response.statusCode===200,
        status:response.statusCode!,text:async()=>data,json:async()=>JSON.parse(data)} as Response));
    });
    sent.on("error",reject);sent.end(body);
  });
}) as typeof fetch;
class Parts {parts:unknown[]=[];append(_name:string,value:unknown){this.parts.push(value);}}

const words=(text:string)=>text.toLowerCase().replace(/ё/g,"е").match(/[а-яa-z]+|\d+/g)||[];
function wrongWords(expected:string[],actual:string[]) {
  let row=actual.map((_,i)=>i+1);row.unshift(0);
  expected.forEach((word,i)=>{const next=[i+1];
    actual.forEach((other,j)=>next.push(Math.min(row[j]+(word===other?0:1),row[j+1]+1,next[j]+1)));row=next;});
  return row.at(-1)!;
}
const line=(value:unknown)=>process.stdout.write("PERSAI_FILE "+JSON.stringify(value)+"\n");

(enabled?test:test.skip)("reads Russian speech and scans",async()=>{
  const original=global.FormData;(global as any).FormData=Parts;
  try{
    for(const item of speech)for(const run of item.name==="long"?[1]:[1,2]){
      const started=Date.now(),before=requests;
      try{
        const {text,producer}=await readThroughService({uri:"file://"+path.join(dir,item.name+".wav"),name:item.name+".wav",mimeType:"audio/wav"},settings,undefined,transport);
        line({name:item.name,run,producer,requests:requests-before,seconds:(Date.now()-started)/1000,
          words:words(item.text).length,wrong:wrongWords(words(item.text),words(text)),text});
      }catch(e){line({name:item.name,run,error:String((e as Error).message).slice(0,300)});}
    }
    for(const run of [1,2]){
      const started=Date.now();
      try{
        const read=await readThroughService({uri:"file://"+path.join(dir,"contract.pdf"),name:"contract.pdf",mimeType:"application/pdf"},settings,undefined,transport);
        const flat=(s:string)=>s.toLowerCase().replace(/[^а-яёa-z0-9]/g,"");
        const got=read.text.split("\n").map(flat);
        line({name:"contract",run,producer:read.producer,seconds:(Date.now()-started)/1000,tokens:usage.splice(0),coverage:read.pdfCoverage?.missingPages,
          missingLines:scans.flatMap(s=>s.lines).filter(l=>l && !got.some(g=>g.includes(flat(l)))),text:read.text});
      }catch(e){line({name:"contract",run,error:String((e as Error).message).slice(0,300)});}
    }
  }finally{global.FormData=original;}
  expect(requests).toBeGreaterThan(0);
},900_000);
