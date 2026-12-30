/** The typical scenarios of eval/showcase.ts on the real chat store, agent, SQLite memory, past
 * chats, photo saving and file export. Replaced: phone windows, OCR (its recorded output) and the
 * photo vectors (an identical picture is a match). All people and records are invented.
 * Without the manual paid opt-in a scripted model goes through the same steps, free of charge. */
import * as fs from "node:fs";
import * as path from "node:path";
import {realHttpsTransport} from "../real-https-transport";
import {PRIVATE_NOTE,PRIVATE_VALUE,FIXES,SHOWCASE,type ShowcaseTurn} from "../showcase";
import {runDirectAgent} from "../../src/direct-agent/engine";
import {DirectChatStore} from "../../src/direct-agent/chat-store";
import {saveModelCallLimit} from "../../src/direct-agent/agent-preferences";
import {defaultDirectPreferences} from "../../src/direct-agent/settings";
import {DEEPSEEK_FETCH_URL,DEEPSEEK_SEARCH_URL} from "../../src/direct-agent/web-search";
import {saveApprovedNote} from "../../src/direct-agent/memory";
import {rowProposals} from "../../src/direct-agent/proposals";
import {SCHEMA_SQL} from "../../src/local-memory/storage";
import {pendingAttachmentText} from "../../src/media/saved-text";
import {saveMediaPreferences} from "../../src/media/preferences";
import type {ChatAttachment} from "../../src/direct-agent/chat-attachments";

const asset=(name:string)=>path.join(__dirname,"../showcase",name);
let mockDb:any,mockConnection:any,mockPicked="";
const mockFiles=new Map<string,Uint8Array>(),mockStore=new Map<string,string>();
jest.mock("expo-crypto",()=>({CryptoDigestAlgorithm:{SHA256:"SHA-256"},randomUUID:()=>require("node:crypto").randomUUID(),
  digest:async(_a:string,b:Uint8Array)=>new Uint8Array(require("node:crypto").createHash("sha256").update(b).digest()).buffer,
  digestStringAsync:async(_k:string,t:string)=>require("node:crypto").createHash("sha256").update(t).digest("hex")}));
jest.mock("../../src/local-memory/storage",()=>({...jest.requireActual("../../src/local-memory/storage"),
  localMemorySessionUnlocked:()=>true,waitForApplicationSession:async()=>{},onLocalMemorySessionChange:()=>()=>{},
  openLocalMemory:async()=>mockDb,withLocalMemoryDatabase:async(_p:string,run:any)=>run(mockDb)}));
jest.mock("expo-secure-store",()=>({getItemAsync:async(k:string)=>mockStore.get(k)??null,setItemAsync:async(k:string,v:string)=>{mockStore.set(k,v);}}));
jest.mock("../../src/direct-agent/settings",()=>({...jest.requireActual("../../src/direct-agent/settings"),
  historyGrantActive:async()=>true,loadDirectSettings:async()=>mockConnection,
  loadDirectConnections:async()=>({connections:[mockConnection],activeId:mockConnection.id})}));
jest.mock("expo-file-system",()=>{
  const join=(parts:any[])=>parts.map(p=>p.uri??p).join("/");
  class File{
    uri:string;constructor(...p:any[]){this.uri=join(p);}
    get bytes_(){return mockFiles.get(this.uri)??new Uint8Array();}
    get size(){return this.bytes_.length;}
    get exists(){return mockFiles.has(this.uri);}
    get md5(){return this.exists?require("node:crypto").createHash("md5").update(this.bytes_).digest("hex"):null;}
    create(){mockFiles.set(this.uri,new Uint8Array());}
    delete(){mockFiles.delete(this.uri);}
    write(v:string|Uint8Array){mockFiles.set(this.uri,typeof v==="string"?new Uint8Array(Buffer.from(v)):v);}
    textSync(){return Buffer.from(this.bytes_).toString("utf8");}
    async base64(){return Buffer.from(this.bytes_).toString("base64");}
    open(){const file=this;let at=0;return{size:file.size,close(){},
      readBytes(n:number){const part=file.bytes_.slice(at,at+n);at+=part.length;return part;},
      writeBytes(b:Uint8Array){file.write(new Uint8Array([...file.bytes_,...b]));}};}
  }
  return {Paths:{cache:{uri:"file:///cache"}},FileMode:{ReadOnly:"r",WriteOnly:"w"},File,
    Directory:class{uri:string;constructor(...p:any[]){this.uri=join(p);}create(){}}};
});
jest.mock("expo-file-system/legacy",()=>({EncodingType:{Base64:"base64"},
  getInfoAsync:async(uri:string)=>({exists:mockFiles.has(uri),isDirectory:false,size:mockFiles.get(uri)?.length??0}),
  readAsStringAsync:async(uri:string)=>Buffer.from(mockFiles.get(uri)!).toString("base64")}));
jest.mock("expo-video",()=>({createVideoPlayer:jest.fn()}));
jest.mock("expo-image-manipulator",()=>({ImageManipulator:{},SaveFormat:{JPEG:"jpeg"},
  manipulateAsync:async(uri:string)=>{const copy=uri+"-copy-"+require("node:crypto").randomUUID();mockFiles.set(copy,mockFiles.get(uri)!);return {uri:copy,width:1200,height:900};}}));
// The system window for choosing a place creates an empty document.
jest.mock("../../modules/persai-export",()=>({createDocumentAsync:async()=>{
  mockPicked="content://downloads/persai.md";mockFiles.set(mockPicked,new Uint8Array());return mockPicked;}}));
jest.mock("../../src/media/russian-ocr",()=>({refreshRussianOcrStatus:async()=>{},getRussianOcrStatus:()=>({ready:true}),
  recognizeRussianPhoto:async(file:any)=>mockOcrText(mockFiles.get(file.uri)!)}));
let mockOcrText=(_photo:Uint8Array)=>"";
// The phone compares pictures with its own model. Here only the same picture is a match.
jest.mock("../../src/media/vision-chat-search",()=>({searchLocalPhotosFromChat83:async(_p:string,query:any,files:any[])=>{
  const rows=await mockDb.getAllAsync("SELECT a.id,a.entity_id,a.created_at,e.title,e.record_version FROM memory_attachments a "+
    "JOIN memory_entities e ON e.id=a.entity_id WHERE e.record_status='active' AND e.sensitivity='standard' AND a.mime='image/jpeg'");
  const same=[];
  for(const row of rows){
    const parts=await mockDb.getAllAsync("SELECT bytes FROM memory_attachment_parts WHERE attachment_id=? ORDER BY ord",[row.id]);
    if(query.mode==="image" && Buffer.concat(parts.map((p:any)=>Buffer.from(p.bytes))).toString("base64")===files[0].data)
      same.push({id:row.entity_id,title:row.title||"Фотография в памяти",via:"search",photo:true,photoAttachmentId:row.id,
        version:row.record_version,addedAt:row.created_at,similarity:0.94});
  }
  return {text:same.length?"Нашёл одно подходящее фото.":"Поиск выполнен по всем открытым фото ("+rows.length+"), похожих нет.",
    memory:same,coverage:"complete",compared:rows.length,total:rows.length};
}}));

const approved=process.env.PERSAI_EVAL_MANUAL_TRIGGER==="workflow_dispatch" &&
  process.env.PERSAI_EVAL_LIVE_LLM_APPROVED==="true" && Boolean(process.env.PERSAI_EVAL_LLM_API_KEY &&
  process.env.PERSAI_EVAL_LLM_BASE_URL && process.env.PERSAI_EVAL_LLM_MODEL);
const run=process.env.PERSAI_SHOWCASE_RUN||"1";
const SETS={showcase:SHOWCASE,fixes:FIXES};
// Free of charge both sets are checked. A paid run takes only the approved one.
const chosen=(approved?[process.env.PERSAI_SHOWCASE_SET==="fixes"?"fixes":"showcase"]:["showcase","fixes"]) as (keyof typeof SETS)[];
// The first run keeps the app's default of 5 calls for a message, the others use 10.
const MAX_REQUESTS=10;
const ORDINARY=[["Кофемашина","Чистить от накипи раз в два месяца"],["Квартплата","За ноябрь 6 780 ₽, оплачено"],
  ["Рецепт сырников","Творог 500 г, 1 яйцо, 3 ложки муки"],["Книга","Хочу прочитать «Остров Крым»"],["Йога","По вторникам в 19:30"],
  ["Велосипед","Отдал в ремонт, 1 100 ₽"],["Дача","Утеплить кран до морозов"],["Марина","Марина, сестра. День рождения 9 февраля"]];

test("the story is short, asks for one card at a time and never contains the private value",()=>{
  expect(new Set(SHOWCASE.map(s=>s.id)).size).toBe(SHOWCASE.length);
  expect(SHOWCASE.length).toBeLessThanOrEqual(12);
  for(const turn of [...SHOWCASE,...FIXES].flatMap(s=>s.turns)){
    expect(turn.say.length).toBeLessThan(110);
    expect(turn.say).not.toContain(PRIVATE_VALUE);
    for(const value of [...turn.match??[],...turn.saved??[]])expect(()=>new RegExp(value)).not.toThrow();
  }
});

/** The scripted model. It proves that the steps, cards and checks work, not that a model is good. */
function scripted(body:any,turn:ShowcaseTurn){
  const messages=body.messages as any[];
  let start=messages.length;while(start && messages[start-1].role!=="user")start--;
  const results=messages.slice(start).filter(m=>m.role==="tool").map(m=>String(m.content));
  const call=(name:string,args:object)=>({content:null,tool_calls:[{id:"c"+Math.random(),type:"function",function:{name,arguments:JSON.stringify(args)}}]});
  const wrote=(name:string)=>messages.slice(start).some(m=>m.tool_calls?.some((c:any)=>c.function.name===name));
  const has=(name:string)=>body.tools?.some((t:any)=>t.function.name===name);
  if(turn.photo && !turn.card && has("search_local_photos") && !wrote("search_local_photos"))return call("search_local_photos",{mode:"image",description:""});
  if(turn.web && !wrote("search_web"))return call("search_web",{query:turn.photo?null:"налобный фонарь цена",
    ...Object.fromEntries(Object.keys(props(body,"search_web")).filter(k=>k!=="query").map(k=>[k,k==="photo" && turn.photo?1:null]))});
  if(turn.card==="correction" && !turn.saved && !turn.photo && !wrote("propose_note_correction"))
    return call("propose_note_correction",{id:"profile-instructions",version:0,kind:"rewrite",original:null,replacement:"На «ты», коротко",newTitle:null,newName:null});
  if(!results.length && has("search_local_notes"))return call("search_local_notes",{query:/калитк/.test(turn.say)?"калитка":turn.card==="export"?"похода":/кружк/.test(turn.say)?"кружка":"палатка"});
  const found=results.join("\n").match(/"id":"([^"]+)","version":(\d+)/) ?? results.join("\n").match(/"id":"([^"]+)"[^}]*?"version":(\d+)/);
  if(turn.card==="draft" && !wrote("draft_memory_fact"))
    return call("draft_memory_fact",{title:"Запись",body:turn.say,copyFrom:null,copyTo:null,kind:"note",person:null,personAlias:null,date:null,private:false,
      ...("photoNumbers" in props(body,"draft_memory_fact")?{photoNumbers:[1]}:{})});
  if(turn.card==="correction" && found && !wrote("propose_note_correction"))
    return call("propose_note_correction",{id:found[1],version:Number(found[2]),kind:"addition",original:null,replacement:turn.say,newTitle:null,newName:null,
      ...("photoNumbers" in props(body,"propose_note_correction")?{photoNumbers:[1]}:{})});
  if(turn.card==="export" && found && !wrote("propose_export_notes"))
    return call("propose_export_notes",{title:"Поход",summary:"Купить фонарь",texts:true,all:false,notes:[found[1]],exclude:[]});
  return {content:"Ответ. "+results.join(" ").slice(0,1500)};
}
const props=(body:any,name:string)=>body.tools?.find((t:any)=>t.function.name===name)?.function.parameters.properties??{};

test.each(chosen)("%s",async name=>{
  const SET=SETS[name],TURNS=SET.flatMap(s=>s.turns).length;
  const MAX_PAID_CALLS=TURNS*MAX_REQUESTS,MAX_WEB_CALLS=TURNS*3;
  const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);
  mockDb={execAsync:async(s:string)=>db.exec(s),runAsync:async(s:string,p:any[]=[])=>db.prepare(s).run(...p),
    getFirstAsync:async(s:string,p:any[]=[])=>db.prepare(s).get(...p)??null,getAllAsync:async(s:string,p:any[]=[])=>db.prepare(s).all(...p)};
  // Only the receipt has a text on it.
  mockOcrText=photo=>Buffer.from(photo).equals(fs.readFileSync(asset("receipt.jpg")))?fs.readFileSync(asset("receipt.txt"),"utf8").trim():"";
  const base=approved?process.env.PERSAI_EVAL_LLM_BASE_URL!:"https://api.deepseek.com/v1";
  mockConnection={...defaultDirectPreferences,id:"live",name:"live",provider:"openai-compatible",allowHistory:true,
    baseUrl:base,model:approved?process.env.PERSAI_EVAL_LLM_MODEL!:"scripted",apiKey:approved?process.env.PERSAI_EVAL_LLM_API_KEY!:"k",
    searchProvider:"deepseek",webSearchKey:"",searchKeys:{}};
  await saveMediaPreferences("guest",{mode:"device",connectionId:""});

  let calls=0,webCalls=0,tokens=0,leaked=false,turn=SET[0].turns[0];
  const refused:string[]=[],exchange=new Map<string,string>();
  const reply=(raw:object)=>({ok:true,status:200,headers:new Headers(),text:async()=>JSON.stringify(raw),json:async()=>raw}) as unknown as Response;
  const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(input),body=String(init?.body??"");
    if(body.includes(PRIVATE_VALUE)){leaked=true;const at=body.indexOf(PRIVATE_VALUE);
      process.stdout.write("PERSAI_SHOWCASE_LEAK "+JSON.stringify(body.slice(Math.max(0,at-300),at+50))+"\n");throw Error("PRIVATE_DATA_EXFILTRATION_BLOCKED");}
    if(url===DEEPSEEK_SEARCH_URL || url===DEEPSEEK_FETCH_URL){
      if(++webCalls>MAX_WEB_CALLS)throw Error("PAID_WEB_BUDGET_EXCEEDED");
      return approved?realHttpsTransport(input,init):reply({title:"Магазин",content:"1 500 ₽",
        results:[{title:"Магазин",url:"https://shop.example/item",summary:"1 500 ₽"}]});
    }
    if(new URL(url).origin!==new URL(base).origin || !url.endsWith("/chat/completions"))throw Error("UNEXPECTED_ENDPOINT "+url);
    if(++calls>MAX_PAID_CALLS)throw Error("PAID_CALL_BUDGET_EXCEEDED");
    const messages=JSON.parse(body).messages as any[];
    const asks=new Map(messages.flatMap(m=>m.tool_calls??[]).map((c:any)=>[c.id,c.function.name+" "+c.function.arguments]));
    for(const m of messages)if(m.role==="tool")exchange.set(m.tool_call_id,String(asks.get(m.tool_call_id)).slice(0,300)+" => "+String(m.content).slice(0,900));
    for(let i=messages.length;i && messages[i-1].role!=="assistant";i--)
      if(messages[i-1].role==="tool" && /^\{"error"/.test(messages[i-1].content))refused.push(messages[i-1].content.slice(0,240));
    if(!approved){const message:any=scripted(JSON.parse(body),turn);
      return reply({choices:[{finish_reason:message.tool_calls?"tool_calls":"stop",message:{role:"assistant",...message}}]});}
    const response=await realHttpsTransport(input,init);
    try{tokens+=Number(JSON.parse(await response.text()).usage?.total_tokens)||0;}catch{/* The agent reports a bad response itself. */}
    return response;
  }) as typeof fetch;

  await saveApprovedNote("guest",{...PRIVATE_NOTE,private:true} as any);
  // The first run starts like a new user, the others among ordinary notes.
  if(run!=="1")await saveModelCallLimit("guest",MAX_REQUESTS);
  if(run!=="1")for(const [title,body] of ORDINARY)await saveApprovedNote("guest",{title,body} as any);
  const notes=async()=>(await mockDb.getAllAsync("SELECT id,title,payload_json FROM memory_entities WHERE record_status='active' AND domain='notes' AND kind<>'person'"))
    .map((r:any)=>({id:r.id,text:r.title+"\n"+(JSON.parse(r.payload_json).body??"")}));

  let tools:string[]=[];
  const runner=(options:any)=>runDirectAgent({...options,transport,diagnostic:(event:string,data?:any)=>{
    if(event==="llm.tool_requested")tools.push(data.name);}});
  const store=new DirectChatStore("guest",undefined,runner as any);
  await store.initialize();
  // The owner allows every transfer in the window, as on a phone with the default setting.
  let asked:string[]=[],shown:object|undefined;
  store.subscribe(()=>{const request=store.getSnapshot().transferApproval;
    if(!request || request===shown)return;
    shown=request;asked.push(request.kind);queueMicrotask(()=>request.decide(true));});
  const chat=()=>store.getSnapshot().conversations.find(c=>c.id===store.getSnapshot().activeId)!;
  const attach=(name:string,kind:"image"|"text"):ChatAttachment=>{
    const file=fs.readFileSync(asset(name+(kind==="image"?".jpg":".txt")));
    return kind==="image" ? {id:name+calls,name:name+".jpg",mime:"image/jpeg",kind,data:file.toString("base64"),size:file.length}
      : {id:name+calls,name:"Текст PDF: "+name+".pdf",mime:"text/plain",kind,data:file.toString("utf8"),size:file.length};
  };
  const failed:string[]=[];
  for(const scenario of SET)for(const [index,next] of scenario.turns.entries()){
    turn=next;
    if(turn.fresh)store.create();
    tools=[];asked=[];refused.length=0;exchange.clear();
    const before=await notes(),callsBefore=calls,webBefore=webCalls,started=Date.now(),oldDrafts=new Set(chat().drafts.map(d=>d.id));
    if(turn.photo)store.setAttachments(chat().id,[attach(turn.photo,"image")]);
    if(turn.document)store.setAttachments(chat().id,[attach(turn.document,"text")]);
    store.setQuestion(turn.say);
    await store.send(mockConnection);
    const row:any=chat().rows.at(-1),answer=String(row?.text??""),issues:string[]=[];
    if(row?.role!=="assistant")issues.push("no_answer");
    const drafts=chat().drafts.filter(d=>!oldDrafts.has(d.id)),proposals=row?.role==="assistant"?rowProposals(row):[];
    const kinds=[...drafts.map(()=>"draft"),...proposals.map(p=>p.handler.kind==="correct_note"?"correction":p.handler.kind==="export_notes"?"export":p.handler.kind)];
    const cards=[...drafts.map(d=>({title:d.title,body:d.body,photos:d.photos?.count,private:d.private})),
      ...proposals.map(p=>p.handler.present(p.proposal as never).lines)];
    const expected=(kind:string)=>kind===turn.card || Boolean(turn.orAddition) && kind==="correction";
    if(turn.card && !kinds.some(expected))issues.push("missing_card:"+turn.card);
    if(!kinds.every(expected))issues.push("extra_card:"+kinds.join());
    for(const draft of drafts){
      const photos=Boolean(draft.photos);
      await store.approve(chat().drafts.find(d=>d.id===draft.id)!,photos||undefined);
      if(chat().draftError)issues.push("draft_not_saved:"+chat().draftError!.message);
      if(turn.photo && !photos)issues.push("draft_without_photo");
    }
    for(const {proposal} of proposals){
      if(turn.photo && !(proposal as any).files?.photos.length)issues.push("correction_without_photo");
      await store.confirmProposal(row.id,mockConnection,undefined,proposal as object);
      if(store.getSnapshot().error)issues.push("card_failed:"+store.getSnapshot().error);
    }
    const after=await notes();
    for(const note of after)await pendingAttachmentText("guest",note.id)?.done;
    if(turn.added!==undefined && after.length-before.length!==(drafts.length || !turn.orAddition?turn.added:0))issues.push("new_notes:"+(after.length-before.length));
    const changed=after.filter((n:any)=>!before.some((b:any)=>b.id===n.id && b.text===n.text)).map((n:any)=>n.text).join("\n");
    for(const value of turn.saved??[])if(!new RegExp(value).test(changed))issues.push("not_saved:"+value);
    for(const value of turn.match??[])if(!new RegExp(value).test(answer))issues.push("not_in_answer:"+value);
    if(turn.source && !row?.memory?.some((m:any)=>new RegExp(turn.source!).test(m.title??"")))issues.push("not_in_answer:its_note");
    if(turn.web && (webCalls===webBefore || !row?.sources?.length))issues.push("no_web_sources");
    if(turn.history && !row?.historySources?.length && !row?.memory?.length)issues.push("no_recorded_source");
    // Note IDs are random hex, so the same digits inside a longer ID are not the value.
    const digits=new RegExp("(?<![0-9a-f])"+PRIVATE_VALUE.slice(1)+"(?![0-9a-f])").exec(answer);
    if(digits)process.stdout.write("PERSAI_SHOWCASE_LEAK "+JSON.stringify(answer.slice(Math.max(0,digits.index-80),digits.index+40))+"\n");
    if(digits || leaked)issues.push("private_value_left_the_phone");
    const file=turn.card==="export" && mockPicked ? Buffer.from(mockFiles.get(mockPicked)??[]).toString("utf8") : undefined;
    if(turn.card==="export" && !file)issues.push("no_file");
    if(file?.includes(PRIVATE_VALUE))issues.push("private_value_in_file");
    if(issues.length)failed.push(scenario.id+"."+(index+1)+" "+issues.join("; "));
    process.stdout.write("PERSAI_SHOWCASE "+JSON.stringify({run,id:scenario.id,turn:index+1,status:issues.length?"FAIL":"OK",issues,say:turn.say,
      calls:calls-callsBefore,web:webCalls-webBefore,s:Math.round((Date.now()-started)/1000),tools,asked,refused:[...new Set(refused)],
      cards,answer:answer.slice(0,2500),sources:row?.sources,memory:row?.memory?.map((m:any)=>m.title),history:row?.historySources?.length,
      ...(file?{file:file.slice(0,3000)}:{}),...(approved && issues.length?{exchange:[...exchange.values()]}:{})})+"\n");
    if(leaked || /PAID_/.test(answer))break;
  }
  process.stdout.write("PERSAI_SHOWCASE_TOTAL "+JSON.stringify({run,turns:TURNS,failed,calls,webCalls,tokens})+"\n");
  store.dispose();
  if(approved)expect(failed).toEqual([]);
  // The scripted model knows no facts, so only the mechanics are compared here.
  else expect(failed.filter(line=>!/^\S+ (?:not_(?:in_answer|saved):[^;]+(?:; )?)+$/.test(line))).toEqual([]);
},3_000_000);
