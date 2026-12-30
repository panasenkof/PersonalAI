import { runDirectAgent } from "../engine";
import { DirectChatStore } from "../chat-store";
import type { ConversationRepository, SavedConversation } from "../conversations";
import type { ChatAttachment } from "../chat-attachments";
import { DEEPSEEK_SEARCH_URL } from "../web-search";
import { localMemorySessionUnlocked } from "../../local-memory/storage";
import { searchLocalPhotosFromChat83 } from "../../media/vision-chat-search";
import { photoForWebSearch } from "../../media/photo-copy";

jest.mock("../../local-memory/storage",()=>({
  waitForApplicationSession:jest.fn(async()=>{}),withLocalMemoryDatabase:jest.fn(),
  localMemorySessionUnlocked:jest.fn(()=>true),onLocalMemorySessionChange:jest.fn(()=>()=>{}),
}));
jest.mock("../memory",()=>({
  proposableMemorySections:jest.fn().mockResolvedValue([{slug:"notes",name:"Заметки"}]),
  searchApprovedNotes:jest.fn().mockResolvedValue([]),readApprovedNote:jest.fn(),
  saveApprovedNote:jest.fn(),verifyNoteSources:jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../media/vision-chat-search",()=>({searchLocalPhotosFromChat83:jest.fn()}));
jest.mock("../../media/photo-copy",()=>({
  photoThumbnail:jest.fn(async(photo:object)=>({...photo,data:"/9j/AA==",mime:"image/jpeg",name:"small.jpg"})),photoForModel:jest.fn(),photoForWebSearch:jest.fn(async(photo:{id:string})=>"clean-copy-of-"+photo.id),
}));
jest.mock("../../media/saved-photos",()=>({savedPhotos:jest.fn(),savedPhotoCounts:jest.fn(async()=>new Map())}));
jest.mock("expo-crypto",()=>({
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,text:string)=>require("node:crypto").createHash("sha256").update(text).digest("hex"),
  randomUUID:()=>"id-"+Math.random().toString(36).slice(2),
}));
jest.mock("../agent-preferences",()=>({loadModelCallLimit:jest.fn(async()=>6)}));
jest.mock("../transfer-prompts",()=>({
  ...jest.requireActual("../transfer-prompts"),
  loadTransferPrompts:jest.fn(async()=>"all"),needsTransferPrompt:jest.fn(()=>true),
}));
const asks=()=>require("../transfer-prompts").needsTransferPrompt as jest.Mock;
const localSearch=searchLocalPhotosFromChat83 as jest.Mock;
const copy=photoForWebSearch as jest.Mock;

const saved=()=>require("../../media/saved-photos") as {savedPhotos:jest.Mock;savedPhotoCounts:jest.Mock};
const settings={provider:"openai-compatible",baseUrl:"https://model.example/v1",model:"model",
  apiKey:"synthetic-only",webSearchKey:"search-key",searchProvider:"deepseek"} as any;
const photo=(id:string,byte:number):ChatAttachment=>({id,name:id+"-private.jpg",kind:"image",mime:"image/jpeg",
  data:Buffer.from([255,216,255,byte,byte,byte]).toString("base64"),size:6});
const first=photo("first",11), second=photo("second",22);
const tools=(...calls:[string,unknown][])=>({ok:true,status:200,json:async()=>({choices:[{finish_reason:"tool_calls",
  message:{role:"assistant",content:null,tool_calls:calls.map(([name,args],i)=>(
    {id:name+i,type:"function",function:{name,arguments:JSON.stringify(args)}}))}}]})});
const answer=(text:string)=>({ok:true,status:200,json:async()=>({choices:[{finish_reason:"stop",message:{role:"assistant",content:text}}]})});
const page="https://shop.example/casio";
const pages=(results:unknown[]=[{title:"Casio F-91W",url:page,snippet:"Часы",rerank_score:2.4,image:{originurl:"https://img.example/1.jpg"}}])=>(
  {ok:true,status:200,json:async()=>({results})});
const byPhoto=(n:number|null,query:string|null=null):[string,unknown]=>["search_web",{query,photo:n}];

async function turn(responses:unknown[],{files=[first],decide=true,web=settings,onAsk}:{files?:ChatAttachment[];decide?:boolean;web?:any;
  onAsk?:(store:DirectChatStore,id:string)=>void}={}) {
  const records=new Map<string,SavedConversation>();
  const repo:ConversationRepository={
    load:jest.fn(async()=>[...records.values()].map(r=>JSON.parse(JSON.stringify(r)))),
    save:jest.fn(async row=>{records.set(row.id,JSON.parse(JSON.stringify(row)));}),
    remove:jest.fn(async id=>{records.delete(id);}),
  };
  const transport=jest.fn(async(_url:string,_init:{body:string})=>{
    const next=responses.shift();
    if(!next)throw new Error("scripted budget exceeded");
    return next;
  });
  const diagnostic=jest.fn();
  const store=new DirectChatStore("guest",repo,(options:any)=>runDirectAgent({...options,diagnostic,transport:transport as unknown as typeof fetch}));
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  const approvals:any[]=[];
  store.subscribe(()=>{
    const a=store.getSnapshot().transferApproval;
    if(!a)return;
    approvals.push(a);
    onAsk?.(store,id);
    a.decide(decide);
  });
  store.setAttachments(id,files);
  store.setQuestion("Что это за вещь и где такая продаётся?");
  await store.send(web);
  const calls=transport.mock.calls;
  const searches=calls.filter(([url])=>url===DEEPSEEK_SEARCH_URL).map(([,init])=>JSON.parse(init.body));
  const model=calls.filter(([url])=>url!==DEEPSEEK_SEARCH_URL).map(([,init])=>JSON.parse(init.body));
  const result=(n:number)=>JSON.parse(model[n].messages.at(-1).content);
  const schema=(name:string)=>model[0].tools.find((t:any)=>t.function.name===name)?.function.parameters;
  const webSent=store.getSnapshot().conversations[0].webSent;
  store.dispose();
  // Neither the original nor the copy may reach the model, the trace or the saved chat.
  const kept=JSON.stringify([model,diagnostic.mock.calls,[...records.values()]]);
  for(const secret of [first.data,second.data,"clean-copy-of","first-private","second-private"])expect(kept).not.toContain(secret);
  return {approvals,searches,model,result,schema,webSent,saved:records.get(id)!};
}

beforeEach(()=>{
  jest.clearAllMocks();
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  asks().mockReturnValue(true);
  localSearch.mockResolvedValue({text:"Совпадений нет",memory:[]});
});

test("after one permission only the chosen photo leaves, as a clean copy, without being shown to the model",async()=>{
  const run=await turn([tools(byPhoto(2,"цена")),pages(),answer("Похоже на Casio F-91W.")],{files:[first,second]});
  expect(run.schema("search_web")).toMatchObject({required:["query","photo"],properties:{photo:{minimum:1,maximum:2}}});
  expect(run.approvals).toHaveLength(1);
  expect(run.approvals[0]).toMatchObject({kind:"photo",provider:"deepseek",value:"цена",photo:second});
  expect(copy).toHaveBeenCalledTimes(1);
  expect(run.searches).toEqual([{type:"image_to_image",image:{base64:"clean-copy-of-second"},query:"цена",count:6,need_content:false}]);
  expect(run.result(1).context).toContain("не доказывает");
  expect(run.saved.rows.at(-1)?.sources).toContain(page);
});

test("a refusal sends nothing and closes the web for this turn",async()=>{
  const run=await turn([tools(byPhoto(1)),tools(byPhoto(null,"часы casio")),answer("Без поиска.")],{decide:false});
  expect(run.approvals).toHaveLength(1);
  expect(run.searches).toEqual([]);
  expect(copy).not.toHaveBeenCalled();
});

test("the standing choice not to ask sends without a window and says what was sent",async()=>{
  asks().mockReturnValue(false);
  const run=await turn([tools(byPhoto(1)),pages(),answer("Нашёл.")]);
  expect(run.approvals).toEqual([]);
  expect(run.searches).toEqual([{type:"image_to_image",image:{base64:"clean-copy-of-first"},count:6,need_content:false}]);
  expect(run.webSent).toEqual([{provider:"deepseek",kind:"photo",value:""}]);
});

test("the same photo is not sent twice, even when nothing was found",async()=>{
  const run=await turn([tools(byPhoto(1)),pages([]),tools(byPhoto(1,"часы")),answer("Не нашлось.")]);
  expect(run.searches).toHaveLength(1);
  expect(run.approvals).toHaveLength(1);
  expect(run.result(2)).toMatchObject({error:"duplicate_search"});
});

test("a service failure is reported as a failure, not as an absence of matches",async()=>{
  const run=await turn([tools(byPhoto(1)),{ok:false,status:402,json:async()=>({}),text:async()=>""},answer("Поиск не удался.")]);
  expect(run.searches).toHaveLength(1);
  expect(run.result(1)).toMatchObject({error:"web_search_failed",message:expect.stringContaining("закончились деньги")});
});

test.each([[0],[3],[1.5],["1"]])("photo number %p is refused before any question",async number=>{
  const run=await turn([tools(byPhoto(number as number)),answer("Какое фото?")],{files:[first,second]});
  expect(run.approvals).toEqual([]);
  expect(run.searches).toEqual([]);
});

test("words about an unseen photo do not go to the web",async()=>{
  const run=await turn([tools(byPhoto(null,"красный велосипед")),answer("Нужен снимок.")]);
  expect(run.approvals).toEqual([]);
  expect(run.searches).toEqual([]);
  expect(run.result(1)).toMatchObject({error:"photo_not_viewed"});
});

test("one attached photo serves the memory first and then the internet",async()=>{
  const run=await turn([tools(["search_local_photos",{mode:"image",description:"",photo:2}]),tools(byPhoto(2)),pages(),answer("В памяти нет, в сети есть.")],
    {files:[first,second]});
  expect(localSearch).toHaveBeenCalledWith("guest",{mode:"image",description:""},[second],expect.any(Object));
  expect(run.searches).toHaveLength(1);
  expect(run.approvals.map(a=>a.kind)).toEqual(["photo"]);
});

test("a photo the model has already seen can still be looked up in memory",async()=>{
  const run=await turn([tools(["request_photo_access",{}]),tools(["search_local_photos",{mode:"image",description:""}]),answer("Нет похожих.")]
    .map(x=>x),{files:[photo("viewed",33)]});
  expect(run.approvals.map(a=>a.kind)).toEqual(["photos"]);
  expect(localSearch).toHaveBeenCalledTimes(1);
});

test.each(["tavily","yandex"])("%s takes only words: the model is told so and has no photo field",async searchProvider=>{
  const run=await turn([answer("Этот поисковик ищет по словам.")],{web:{...settings,searchProvider,searchFolderId:"folder"}});
  expect(run.schema("search_web")).toBeUndefined();
  expect(JSON.stringify(run.model[0])).toContain("ищет только по словам");
});

test("leaving the app while the window is open cancels the sending",async()=>{
  const run=await turn([tools(byPhoto(1)),answer("Без поиска.")],{onAsk:store=>store.dismissPrivateOverlays()});
  expect(run.searches).toEqual([]);
  expect(copy).not.toHaveBeenCalled();
});

test("a lock during preparation of the copy stops the sending",async()=>{
  copy.mockImplementationOnce(async()=>{(localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);return "clean-copy-of-first";});
  const run=await turn([tools(byPhoto(1)),answer("Без поиска.")]);
  expect(run.searches).toEqual([]);
});

describe("a photo saved with a note",()=>{
  const read=jest.fn(async()=>[second]);
  const find:[string,unknown]=["search_local_notes",{query:"часы"}];
  const bySaved=(more:object={}):[string,unknown]=>["search_web",{query:null,noteId:"watch",photoAttachmentId:null,...more}];
  const noSample={files:[] as ChatAttachment[]};
  beforeEach(()=>{
    (require("../memory").searchApprovedNotes as jest.Mock).mockResolvedValue([
      {id:"watch",title:"Часы деда",section:"Заметки",version:2,body:"Лежат на полке",excerptOnly:false}]);
    saved().savedPhotoCounts.mockResolvedValue(new Map([["watch",1]]));
    saved().savedPhotos.mockResolvedValue({title:"Часы деда",total:1,ids:["a1"],otherIds:[],read});
    read.mockResolvedValue([second]);
  });
  afterAll(()=>(require("../memory").searchApprovedNotes as jest.Mock).mockResolvedValue([]));
  const fields=(body:any)=>Object.keys(body.tools.find((t:any)=>t.function.name==="search_web").function.parameters.properties);

  test("is offered after the note is found, and leaves once with a window that names the note",async()=>{
    const run=await turn([tools(find),tools(bySaved()),pages(),answer("Похожие часы есть.")],noSample);
    expect(fields(run.model[0])).toEqual(["query"]);
    expect(fields(run.model[1])).toEqual(["query","noteId","photoAttachmentId"]);
    expect(run.approvals).toHaveLength(1);
    expect(run.approvals[0]).toMatchObject({kind:"photo",provider:"deepseek",photo:second,note:"Часы деда"});
    expect(run.searches).toEqual([{type:"image_to_image",image:{base64:"clean-copy-of-second"},count:6,need_content:false}]);
    expect(saved().savedPhotos).toHaveBeenCalledWith("guest","watch",undefined,expect.anything());
  });

  test("a refusal sends nothing",async()=>{
    const run=await turn([tools(find),tools(bySaved()),answer("Без поиска.")],{...noSample,decide:false});
    expect(run.approvals).toHaveLength(1);
    expect(run.searches).toEqual([]);
    expect(copy).not.toHaveBeenCalled();
  });

  test("a note not found in this turn, or given together with an attached photo, asks nothing",async()=>{
    const unknown=await turn([tools(find),tools(bySaved({noteId:"invented"})),answer("Нет.")],noSample);
    expect(unknown.result(2)).toMatchObject({error:"unknown_note_photos"});
    const both=await turn([tools(find),tools(bySaved({photo:1})),answer("Нет.")]);
    expect(both.result(2)).toMatchObject({error:"invalid_photo_choice"});
    expect([...unknown.approvals,...both.approvals]).toEqual([]);
    expect(saved().savedPhotos).not.toHaveBeenCalled();
  });

  test("several photos need a choice before any window; the chosen one is sent",async()=>{
    saved().savedPhotos.mockResolvedValue({title:"Часы деда",total:2,ids:["a1","a2"],otherIds:[],read});
    const run=await turn([tools(find),tools(bySaved()),tools(bySaved({photoAttachmentId:"a2"})),pages(),answer("Есть.")],noSample);
    expect(run.result(2)).toMatchObject({error:"photo_not_chosen",photoAttachmentIds:["a1","a2"]});
    expect(run.approvals).toHaveLength(1);
    expect(saved().savedPhotos).toHaveBeenLastCalledWith("guest","watch","a2",expect.anything());
    expect(run.searches).toHaveLength(1);
  });

  test("the same saved photo is not sent twice under another spelling",async()=>{
    const run=await turn([tools(find),tools(bySaved()),pages([]),tools(bySaved({photoAttachmentId:"a1"})),answer("Нет.")],noSample);
    expect(run.searches).toHaveLength(1);
    expect(run.result(3)).toMatchObject({error:"duplicate_search"});
  });

  test("a note closed before or during the window is not sent",async()=>{
    saved().savedPhotos.mockResolvedValueOnce(undefined);
    const closed=await turn([tools(find),tools(bySaved()),answer("Нет.")],noSample);
    expect(closed.result(2)).toMatchObject({error:"saved_photos_not_available"});
    expect(closed.approvals).toEqual([]);
    read.mockReset();
    read.mockResolvedValueOnce([second]).mockRejectedValueOnce(new Error("note_changed"));
    const during=await turn([tools(find),tools(bySaved()),answer("Нет.")],noSample);
    expect(during.approvals).toHaveLength(1);
    expect(during.searches).toEqual([]);
    expect(copy).not.toHaveBeenCalled();
  });

  test("searching by a saved photo does not open words about an unseen attached one",async()=>{
    const run=await turn([tools(find),tools(bySaved({photo:null})),pages(),tools(["search_web",{query:"красный велосипед",photo:null,noteId:null,photoAttachmentId:null}]),answer("Нет.")]);
    expect(run.searches).toHaveLength(1);
    expect(run.result(3)).toMatchObject({error:"photo_not_viewed"});
  });

  test("a word service gets no saved photo fields",async()=>{
    const run=await turn([tools(find),answer("Только словами.")],{...noSample,web:{...settings,searchProvider:"tavily"}});
    expect(fields(run.model[1])).toEqual(["query"]);
  });
});

test("a sent message keeps small pictures, and a retry still works with the photos themselves",async()=>{
  const records:SavedConversation[]=[];
  const runner=jest.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({text:"Часы",sources:[],requests:1});
  const store=new DirectChatStore("guest",{load:async()=>[],save:async row=>{records.push(JSON.parse(JSON.stringify(row)));},remove:async()=>{}},runner);
  await store.initialize();
  const chat=()=>store.getSnapshot().conversations[0];
  store.setAttachments(chat().id,[first]);
  store.setQuestion("Что это?");
  await store.send(settings);
  const small=[expect.objectContaining({kind:"image",data:"/9j/AA=="})];
  expect(chat().rows[0]).toMatchObject({photoCount:1,attachments:small});
  await store.retry(settings,chat().id,chat().rows.at(-1)!.id);
  expect(runner.mock.calls[1][0]).toMatchObject({localPhotoCount:1,attachments:[]});
  expect(chat().turnPhotos?.files).toEqual([first]);
  expect(records.at(-1)!.rows.filter(r=>r.role==="user")).toHaveLength(1);
  expect(records.at(-1)!.rows[0].attachments).toEqual(small);
  store.dispose();
});
