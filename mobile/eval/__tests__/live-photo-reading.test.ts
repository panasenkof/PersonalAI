/** Opt-in, paid. The production import reader sends generated receipt photos to
 * the configured model. Each photo is read as the app sends it today and with
 * the original size, twice. Only sums that are printed on the receipt count. */
import * as fs from "node:fs";
import * as path from "node:path";
import {realHttpsTransport} from "../real-https-transport";
import {extractMedia} from "../../src/media/extract";
import {defaultDirectPreferences} from "../../src/direct-agent/settings";
jest.mock("expo-file-system/legacy",()=>({EncodingType:{Base64:"base64"},
  getInfoAsync:async()=>({exists:true,isDirectory:false,size:1000}),
  readAsStringAsync:async(uri:string)=>require("node:fs").readFileSync(uri.slice(7)).toString("base64")}));
jest.mock("expo-video",()=>({createVideoPlayer:jest.fn()}));
jest.mock("expo-image-manipulator",()=>({ImageManipulator:{},SaveFormat:{JPEG:"jpeg"}}));
jest.mock("../../src/media/video-audio",()=>({videoAudio:jest.fn()}));
jest.mock("../../src/media/whisper",()=>({initWhisper:jest.fn(),getWhisperStatus:()=>({state:"absent"}),transcribeAudioFile:jest.fn()}));
jest.mock("../../src/media/russian-ocr",()=>({refreshRussianOcrStatus:jest.fn(),getRussianOcrStatus:()=>({ready:false})}));
jest.mock("../../src/media/preferences",()=>({loadMediaPreferences:jest.fn()}));

const enabled=process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && process.env.PERSAI_EVAL_LLM_API_KEY;
const market=["94,90","58,00","389,70","176,83","1149,00","219,50","87,40","1950,00","630,00","268,60","160,06","215,60","134,30","8,00","5541,89","312,46"];
const PHOTOS:Record<string,string[]>={garden:["840","400","1240"],market,far:market};
(enabled?test:test.skip)("reads receipt photos",async()=>{
  const rows:string[]=[];
  for(const [name,sums] of Object.entries(PHOTOS))for(const detail of ["low","original"])for(const run of [1,2]){
    let text="",error="",usage:unknown;
    const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const body=JSON.parse(String(init?.body));
      const image=body.messages[0].content.find((p:any)=>p.type==="image_url").image_url;
      if(detail==="low"&&image.detail!=="low")throw Error("PRODUCTION_DETAIL_CHANGED");
      image.detail=detail;
      const response=await realHttpsTransport(input,{...init,body:JSON.stringify({...body,max_tokens:Math.min(body.max_tokens,8000)})});
      const raw=await response.json();usage=(raw as any)?.usage;
      return {ok:response.ok,status:response.status,json:async()=>raw} as Response;
    }) as typeof fetch;
    try{
      text=await extractMedia({uri:"file://"+path.join(__dirname,"../receipts",name+".jpg"),name:name+".jpg",mimeType:"image/jpeg"},
        {...defaultDirectPreferences,provider:"openai-compatible",baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL!,
          model:process.env.PERSAI_EVAL_LLM_MODEL!,apiKey:process.env.PERSAI_EVAL_LLM_API_KEY!,webSearchKey:""},
        true,undefined,transport,undefined,undefined,undefined,"document-text");
    }catch(e){error=String((e as Error).message).slice(0,200);}
    const digits=text.replace(/[\s\u00a0\u202f]+(?=\d{3}(?:\D|$))/g,"").replace(/(\d)\.(\d{2})(?!\d)/g,"$1,$2");
    const missing=sums.filter(s=>!new RegExp("(?<![\\d,])"+s+"(?![\\d])").test(digits));
    rows.push("PERSAI_PHOTO "+JSON.stringify({name,detail,run,found:sums.length-missing.length,of:sums.length,missing,error,usage,text}));
    process.stdout.write(rows.at(-1)+"\n");
  }
  fs.writeFileSync(process.env.PERSAI_EVAL_REPORT_PATH||"photo-report.txt",JSON.stringify(rows));
},1_200_000);
