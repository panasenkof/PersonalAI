import { runDirectAgent, type DirectAgentOptions } from "../engine";
import { createToolCatalog } from "../tool-catalog";
import type { ChatAttachment } from "../chat-attachments";

const jpeg=(id:string):ChatAttachment=>({id,name:id+".jpg",kind:"image",mime:"image/jpeg",
  data:Buffer.from([255,216,255,1,2,3]).toString("base64"),size:6});
const note={id:"trip",version:2,title:"Поездка",body:"Прогулка у реки",photos:2};
const settings={provider:"openai-compatible",baseUrl:"https://api.deepseek.com/v1",model:"deepseek-flash",
  apiKey:"test-only",webSearchKey:"",allowWeb:false} as DirectAgentOptions["settings"];
const granted=()=>jest.fn(async()=>({ids:["a1"],otherIds:["a2"],photos:()=>[jpeg("a1")]}));
const options=(more:Partial<DirectAgentOptions>={}):DirectAgentOptions=>({
  settings,prompt:"Какого цвета куртка на снимке у реки?",history:[],
  lookup:jest.fn(async()=>[note]),propose:jest.fn(),requestSavedPhotos:granted(),...more});
const PHOTOS="request_photo_access";
const offered=(catalog:ReturnType<typeof createToolCatalog>)=>
  catalog.forRequest(4).definitions.find(d=>d.name===PHOTOS);

test("saved photos are offered only after this turn found a note that has them",async()=>{
  const requestSavedPhotos=granted();
  const catalog=createToolCatalog(options({requestSavedPhotos}),[]);
  expect(offered(catalog)).toBeUndefined();
  await catalog.run(PHOTOS,{noteId:"trip",photoAttachmentId:null});
  expect(requestSavedPhotos).not.toHaveBeenCalled();
  expect(await catalog.run("search_local_notes",{query:"река"})).toMatchObject({notes:[{id:"trip",photos:2}]});
  expect(offered(catalog)?.parameters).toMatchObject({required:["noteId","photoAttachmentId"]});
  expect(await catalog.run(PHOTOS,{noteId:"invented",photoAttachmentId:null})).toMatchObject({error:"unknown_note_photos"});
  expect(requestSavedPhotos).not.toHaveBeenCalled();
});

test("a note without photos never opens the capability",async()=>{
  const {photos:_,...plain}=note;
  const catalog=createToolCatalog(options({lookup:jest.fn(async()=>[plain])}),[]);
  await catalog.run("search_local_notes",{query:"река"});
  expect(offered(catalog)).toBeUndefined();
});

test("a photo found by its look can be opened, whatever words describe it",async()=>{
  const searchPhotos=jest.fn(async()=>({text:"Нашёл",memory:[
    {id:"trip",title:"Поездка",via:"search" as const,photo:true as const,photoAttachmentId:"a2"}]}));
  const requestSavedPhotos=granted();
  const catalog=createToolCatalog(options({searchPhotos,requestSavedPhotos}),[]);
  expect(await catalog.run("search_local_photos",{mode:"text",description:"рыба в сети"})).toMatchObject({count:1});
  expect(await catalog.run(PHOTOS,{noteId:"trip",photoAttachmentId:"a2"})).toMatchObject({approved:true});
  expect(requestSavedPhotos).toHaveBeenCalledWith("trip","a2");
});

test("a refusal gives no pixels and ends the requests",async()=>{
  const requestSavedPhotos=jest.fn(async()=>({ids:["a1"],otherIds:[]}));
  const catalog=createToolCatalog(options({requestSavedPhotos}),[]);
  await catalog.run("search_local_notes",{query:"река"});
  expect(await catalog.run(PHOTOS,{noteId:"trip",photoAttachmentId:null})).toMatchObject({approved:false});
  expect(catalog.takePhotos()).toEqual([]);
  expect(offered(catalog)).toBeUndefined();
  await catalog.run(PHOTOS,{noteId:"trip",photoAttachmentId:null});
  expect(requestSavedPhotos).toHaveBeenCalledTimes(1);
});

test("two openings a turn, one set per request",async()=>{
  const requestSavedPhotos=granted();
  const catalog=createToolCatalog(options({requestSavedPhotos}),[]);
  await catalog.run("search_local_notes",{query:"река"});
  const open=()=>catalog.run(PHOTOS,{noteId:"trip",photoAttachmentId:null});
  expect(await open()).toMatchObject({approved:true});
  expect(await open()).toMatchObject({error:"photos_already_requested"});
  expect(catalog.takePhotos()).toHaveLength(1);
  expect(await open()).toMatchObject({approved:true});
  expect(catalog.takePhotos()).toHaveLength(1);
  await open();
  expect(requestSavedPhotos).toHaveBeenCalledTimes(2);
});

test("the original reaches the model in exactly one request and not as a tool result",async()=>{
  const call=(name:string,args:unknown,id:string)=>({choices:[{message:{role:"assistant",content:null,
    tool_calls:[{id,type:"function",function:{name,arguments:JSON.stringify(args)}}]}}]});
  const replies=[call("search_local_notes",{query:"река"},"1"),
    call(PHOTOS,{noteId:"trip",photoAttachmentId:null},"2"),
    call("search_local_notes",{query:"куртка"},"3"),
    {choices:[{message:{role:"assistant",content:"Куртка красная. [[M1]]"}}]}];
  const bodies:string[]=[];
  const transport=jest.fn(async(_url:unknown,init:any)=>{
    bodies.push(String(init.body));
    const body=replies.shift();
    return {ok:true,status:200,json:async()=>body,text:async()=>JSON.stringify(body)};
  });
  const result=await runDirectAgent(options({maxRequests:6,transport:transport as unknown as typeof fetch}));
  expect(result.text).toContain("Куртка красная");
  expect(bodies.map(b=>b.includes("data:image/jpeg;base64"))).toEqual([false,false,true,false]);
});
