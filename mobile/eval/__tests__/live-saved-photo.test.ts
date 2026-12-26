/** Opt-in, paid. The whole path of a saved receipt photo: the production note
 * writer, the queue after the save, the configured model, the revision and the
 * app's search. Only the phone parts (files, encryption, OCR) are replaced. */
import * as fs from "node:fs";
import * as path from "node:path";
import {realHttpsTransport} from "../real-https-transport";
import {saveMediaNote} from "../../src/media/attachments";
import {pendingAttachmentText} from "../../src/media/saved-text";
import {saveMediaPreferences} from "../../src/media/preferences";
import {saveTransferPrompts} from "../../src/direct-agent/transfer-prompts";
import {defaultDirectPreferences} from "../../src/direct-agent/settings";
import {SqliteMemoryRepository} from "../../src/local-memory/repository";
import {SCHEMA_SQL} from "../../src/local-memory/storage";
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
let mockUnlocked = true;
let mockDb: any;
const mockFiles = new Map<string, Uint8Array>();
let mockFailure = false;
let mockFailUri = '';
const mockSizes = new Map<string, number>();
let mockMaxRead = 0;
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  randomUUID: () => require('node:crypto').randomUUID(),
  digest: async (_a: string, bytes: Uint8Array) => new Uint8Array(require('node:crypto').createHash('sha256').update(bytes).digest()).buffer,
  digestStringAsync: async (_a: string, text: string) => require('node:crypto').createHash('sha256').update(text).digest('hex'),
}));
jest.mock('../../src/local-memory/storage', () => ({
  ...jest.requireActual('../../src/local-memory/storage'),
  localMemorySessionUnlocked: () => mockUnlocked,
  waitForApplicationSession: async()=>{},
  onLocalMemorySessionChange: ()=>()=>{},
  withLocalMemoryDatabase: async (_p: string, cb: any) => cb(mockDb),
}));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' }, FileMode: { ReadOnly: 'r', WriteOnly: 'w' },
  Directory: class { uri: string; constructor(...parts: any[]) { this.uri = parts.join('/'); } create() {} },
  File: class {
    uri: string;
    constructor(...parts: any[]) { this.uri = parts.map(p => p.uri || p).join('/'); }
    get size() { return mockSizes.get(this.uri) ?? mockFiles.get(this.uri)?.length ?? 0; }
    get md5() { return mockFiles.has(this.uri) ? require('node:crypto').createHash('md5').update(mockFiles.get(this.uri)).digest('hex') : null; }
    get exists() { return mockFiles.has(this.uri); }
    create() { mockFiles.set(this.uri, new Uint8Array()); }
    delete() { mockFiles.delete(this.uri); }
    open() {
      const uri = this.uri; let offset = 0;
      return { size: mockFiles.get(uri)?.length, close() {}, readBytes(n: number) {
        mockMaxRead = Math.max(mockMaxRead, n);
        if ((mockFailure || mockFailUri === uri) && offset > 0) throw new Error('disk read failed');
        const bytes = mockFiles.get(uri)!.slice(offset, offset + n); offset += bytes.length; return bytes;
      }, writeBytes(bytes: Uint8Array) { mockFiles.set(uri, new Uint8Array([...mockFiles.get(uri)!, ...bytes])); } };
    }
  },
}));
let sqlite: any;
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON;'); sqlite.exec(SCHEMA_SQL);
  mockDb = {
    execAsync: async (s: string) => sqlite.exec(s),
    runAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).run(...p),
    getFirstAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).get(...p) || null,
    getAllAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).all(...p),
  };
  mockUnlocked = true; mockFailure = false; mockFailUri = ''; mockMaxRead = 0; mockFiles.clear(); mockSizes.clear();
});
afterEach(() => sqlite.close());
const mockStore=new Map<string,string>();
jest.mock("expo-secure-store",()=>({getItemAsync:async(k:string)=>mockStore.get(k)??null,setItemAsync:async(k:string,v:string)=>{mockStore.set(k,v);}}));
let mockConnection:any;
jest.mock("../../src/direct-agent/settings",()=>({...jest.requireActual("../../src/direct-agent/settings"),
  loadDirectConnections:async()=>({connections:[mockConnection],activeId:mockConnection.id})}));
jest.mock("expo-file-system/legacy",()=>({EncodingType:{Base64:"base64"},
  getInfoAsync:async(uri:string)=>({exists:mockFiles.has(uri),isDirectory:false,size:mockFiles.get(uri)?.length??0}),
  readAsStringAsync:async(uri:string)=>Buffer.from(mockFiles.get(uri)!).toString("base64")}));
jest.mock("expo-video",()=>({createVideoPlayer:jest.fn()}));
jest.mock("expo-image-manipulator",()=>({ImageManipulator:{},SaveFormat:{JPEG:"jpeg"}}));
jest.mock("../../src/media/video-audio",()=>({videoAudio:jest.fn()}));
jest.mock("../../src/media/whisper",()=>({initWhisper:jest.fn(),getWhisperStatus:()=>({state:"absent"}),transcribeAudioFile:jest.fn()}));
jest.mock("../../src/media/russian-ocr",()=>({refreshRussianOcrStatus:async()=>{},getRussianOcrStatus:()=>({ready:true}),
  recognizeRussianPhoto:async()=>"прочитал телефон"}));

const stub=process.env.PERSAI_EVAL_STUB==="1";
const enabled=stub || (process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && process.env.PERSAI_EVAL_LLM_API_KEY);
const market=["94,90","58,00","389,70","176,83","1149,00","219,50","87,40","1950,00","630,00","268,60","160,06","215,60","134,30","8,00","5541,89","312,46"];
const PHOTOS:Record<string,string[]>={garden:["840","400","1240"],market,far:market};
let calls=0,usage:unknown,details:string[]=[];
(enabled?test:test.skip)("saved receipts are read by the model and found by their sums",async()=>{
  mockConnection={...defaultDirectPreferences,id:"live",name:"live",provider:"openai-compatible",
    baseUrl:process.env.PERSAI_EVAL_LLM_BASE_URL||"https://api.deepseek.com",model:process.env.PERSAI_EVAL_LLM_MODEL||"deepseek-flash",
    apiKey:process.env.PERSAI_EVAL_LLM_API_KEY||"stub",webSearchKey:""};
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    if(++calls>16)throw Error("PAID_CALL_LIMIT");
    const body=JSON.parse(String(init?.body));
    details.push(body.messages[0].content[1].image_url.detail);
    if(stub)return {ok:true,status:200,json:async()=>({choices:[{message:{content:"семена 840 ₽ грунт 400 ₽ ИТОГО 1 240 ₽"}}]})} as Response;
    const response=await realHttpsTransport(input,{...init,body:JSON.stringify({...body,max_tokens:Math.min(body.max_tokens,8000)})});
    const raw=await response.json();usage=(raw as any)?.usage;
    return {ok:response.ok,status:response.status,json:async()=>raw} as Response;
  }) as typeof fetch;
  await saveMediaPreferences("guest",{visionId:"",speechId:"",fileAsrMode:"device",photoTextMode:"online"});
  const repo=new SqliteMemoryRepository(mockDb);
  const save=async(name:string,run:number,sensitivity:"standard"|"sensitive"="standard")=>{
    const uri="file:///"+name+".jpg";
    // One changed trailing byte after the JPEG end keeps the second save from being a replay.
    mockFiles.set(uri,new Uint8Array([...fs.readFileSync(path.join(__dirname,"../receipts",name+".jpg")),run]));
    const started=Date.now();
    const id=await saveMediaNote("guest",{file:{uri,name:name+".jpg",mimeType:"image/jpeg"},title:"Чек "+name+" "+run,body:"",sensitivity});
    const note=await pendingAttachmentText("guest",id)?.done;
    return {id,text:String(note?.payload.extracted_text||""),ms:Date.now()-started};
  };
  const show=(row:object)=>process.stdout.write("PERSAI_SAVED_PHOTO "+JSON.stringify(row)+"\n");
  await saveTransferPrompts("guest","sensitive");
  show({check:"questions on",calls,text:(await save("garden",11)).text});
  await saveTransferPrompts("guest","none");
  show({check:"closed note",calls,text:(await save("garden",12,"sensitive")).text});
  if(calls)throw Error("SENT_WITHOUT_PERMISSION");
  for(const [name,sums] of Object.entries(PHOTOS).slice(1))for(const run of [1,2,3,4,5,6,7,8]){
    usage=undefined;details=[];
    const {id,text,ms}=await save(name,run);
    void text.replace(/[\s\u00a0\u202f]+(?=\d{3}(?:\D|$))/g,"").replace(/(\d)\.(\d{2})(?!\d)/g,"$1,$2");
    // A right number next to the wrong name is an error too, so compare whole lines.
    const names=["Молоко","Хлеб","Сыр","Яблоки","Кофе","Масло","Крупа","Корм","Наполнитель","Чай","Томаты","Йогурт","Мыло","Пакет","ИТОГО","НДС"];
    const lines=text.split("\n").map(line=>line.replace(/(\d)[ \u00a0\u202f](?=\d{3},)/g,"$1"));
    const missing=names.filter((name,i)=>!lines.some(line=>line.startsWith(name)&&new RegExp("(?<!\\d)"+sums[i]+"(?!\\d)").test(line)));
    const total=name==="garden"?"1240":"5541,89";
    const found=(await repo.searchNotes(total)).some(note=>note.id===id);
    show({name,run,details,read:sums.length-missing.length,of:sums.length,missing,total,found,ms,usage,text});
  }
},1_200_000);
