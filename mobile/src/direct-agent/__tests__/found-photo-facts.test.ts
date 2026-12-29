import { createToolCatalog } from "../tool-catalog";
import type { ChatAttachment } from "../chat-attachments";
import type { DirectAgentOptions, FoundPhoto } from "../engine";

const settings={provider:"openai-compatible",baseUrl:"https://model.example/v1",model:"m",
  apiKey:"test-only",webSearchKey:""} as DirectAgentOptions["settings"];
const addedAt="2026-12-29T12:45:32.000Z";
const match=(id:string,photoAttachmentId:string,similarity=0.987):FoundPhoto=>(
  {id,title:"Фото от 29 декабря",via:"search",photo:true,photoAttachmentId,version:2,addedAt,similarity});
const body="Куплен в подарок брату";
const read=(content=body)=>jest.fn(async(id:string,version:number,offset=0,budget=6000)=>{
  const part=content.slice(offset,offset+budget),end=offset+part.length,hasMore=end<content.length;
  return {id,revision:version,title:"Фото от 29 декабря",content:part,offset,totalChars:content.length,hasMore,
    ...(hasMore?{nextOffset:end}:{}),noteCreatedAt:addedAt,
    evidence:{recordId:id,recordVersion:version,startChar:offset,endChar:end,coverage:hasMore||offset?"excerpt":"complete"}};
});
const shown:ChatAttachment={id:"own",name:"own.jpg",kind:"image",mime:"image/jpeg",data:"/9j/2Q==",size:4};
const BY_PHOTO={mode:"image",description:""}, VIEW="request_photo_access", FIND="search_local_photos";
function harness(more:Partial<DirectAgentOptions>={},memory=[match("note","saved")]) {
  const options:DirectAgentOptions={settings,prompt:"Есть ли у меня такой?",history:[],lookup:jest.fn(async()=>[]),propose:jest.fn(),
    localPhotoCount:1,requestPhotoAccess:jest.fn(async()=>()=>[shown]),read:read(),verifyNotes:jest.fn(async()=>{}),
    searchPhotos:jest.fn(async()=>({text:"Нашёл одно подходящее фото.",memory,coverage:"complete" as const,compared:7,total:7})),
    diagnostic:jest.fn(),...more};
  // The turn wraps the diagnostic once it has sources, so keep the mock itself.
  return {options,trace:options.diagnostic as jest.Mock,catalog:createToolCatalog(options,[])};
}
const outcome=(trace:jest.Mock)=>trace.mock.calls
  .filter(([event])=>event==="tool.outcome_verified").map(([,fields])=>fields);

test("a saved match comes with where it is kept, since when, how similar it is and the note text",async()=>{
  const {options,trace,catalog}=harness();
  const result=await catalog.run(FIND,BY_PHOTO) as any;
  expect(result).toMatchObject({status:"found",coverage:"complete",compared:7,total:7,
    photos:[{id:"note",photoAttachmentId:"saved",version:2,addedAt,similarity:0.99}],
    notes:[{id:"note",version:2,content:body,status:"complete_saved_note_text",noteCreatedAt:addedAt}]});
  expect(result.hint).toContain("не вложение сообщения");
  expect(result.hint).toContain("не доказывает");
  // The delivered text is a dependency of the answer like any other note.
  expect(options.noteSources).toEqual([expect.objectContaining({id:"note",version:2})]);
  // The chat keeps only the plain reference to the exact original.
  expect(catalog.memory()).toEqual([{id:"note",title:"Фото от 29 декабря",via:"search",photo:true,photoAttachmentId:"saved"}]);
  expect(outcome(trace)).toEqual([expect.objectContaining({name:FIND,mode:"image",count:1,coverage:"complete",compared:7,total:7})]);
});

test("photos of one note share its text, a long text says how to read on",async()=>{
  const {options,catalog}=harness({read:read("д".repeat(9000))},[match("note","front"),match("note","label",0.9)]);
  const result=await catalog.run(FIND,BY_PHOTO) as any;
  expect(result.photos.map((p:any)=>[p.photoAttachmentId,p.similarity])).toEqual([["front",0.99],["label",0.9]]);
  expect(result.notes).toHaveLength(1);
  expect(result.notes[0]).toMatchObject({status:"partial_saved_note",hasMore:true,totalChars:9000});
  expect(result.notes[0].nextOffset).toBe(result.notes[0].content.length);
  expect(options.read).toHaveBeenCalledTimes(1);
  expect(await catalog.run("read_local_note",{id:"note",version:2,offset:result.notes[0].nextOffset,budget:null})).toMatchObject({outcome:"read"});
});

test("a note closed or changed after the search is not shown, its neighbours are",async()=>{
  const good=read();
  const {catalog}=harness({read:jest.fn(async(id,...rest)=>{
    if(id==="closed")throw new Error("stale_memory_version");
    return good(id,...rest);
  })},[match("closed","x"),match("note","saved")]);
  const result=await catalog.run(FIND,BY_PHOTO) as any;
  expect(result).toMatchObject({count:1,photos:[{id:"note"}]});
  expect(JSON.stringify(result)).not.toContain("closed");
  expect(catalog.memory()).toHaveLength(1);
});

test.each([["found",[match("note","saved")]],["empty",[]]] as const)("viewing the attached photo stays possible after a local search: %s",async(_,memory)=>{
  const {options,trace,catalog}=harness({requestSavedPhotos:jest.fn()},[...memory]);
  await catalog.run(FIND,BY_PHOTO);
  const tool=catalog.forRequest(4).definitions.find(d=>d.name===VIEW)!;
  const args=memory.length?{noteId:null,photoAttachmentId:null}:{};
  expect(Object.keys((tool.parameters as any).properties)).toEqual(Object.keys(args));
  expect(await catalog.run(VIEW,args)).toMatchObject({approved:true});
  expect(options.requestPhotoAccess).toHaveBeenCalledWith([1]);
  expect(catalog.takePhotos()).toEqual([shown]);
  expect(outcome(trace)[1]).toMatchObject({name:VIEW,source:"message",approved:true});
});

test("only the chosen attached photo is shown, the others stay available",async()=>{
  const {options,catalog}=harness({localPhotoCount:3});
  expect(catalog.definitions.find(d=>d.name===VIEW)!.parameters).toMatchObject({required:["photo"],properties:{photo:{maximum:3}}});
  expect(await catalog.run(VIEW,{photo:4})).toMatchObject({error:"invalid_photo_number"});
  expect(options.requestPhotoAccess).not.toHaveBeenCalled();
  expect(await catalog.run(VIEW,{photo:2})).toMatchObject({approved:true,photos:[2]});
  catalog.takePhotos();
  expect(catalog.forRequest(4).correction).toContain("показаны не все");
  expect(await catalog.run(VIEW,{photo:2})).toMatchObject({error:"photos_already_shown",hint:expect.stringContaining("не отказывал")});
  expect(await catalog.run(VIEW,{photo:null})).toMatchObject({approved:true,photos:[1,3]});
  expect((options.requestPhotoAccess as jest.Mock).mock.calls).toEqual([[[2]],[[1,3]]]);
});

test("a refusal and a limit of the app are different reasons",async()=>{
  const refused=harness({requestPhotoAccess:jest.fn(async()=>undefined)});
  expect(await refused.catalog.run(VIEW,{})).toMatchObject({approved:false});
  expect(await refused.catalog.run(VIEW,{})).toMatchObject({error:"permission_not_given"});
  expect(refused.options.requestPhotoAccess).toHaveBeenCalledTimes(1);
  const {trace,catalog}=harness();
  await catalog.run(VIEW,{});
  catalog.takePhotos();
  catalog.forRequest(4);
  expect(await catalog.run(VIEW,{})).toMatchObject({error:"photos_already_shown"});
  expect(outcome(trace).at(-1)).toMatchObject({outcome:"failed",error:"photos_already_shown"});
});

test.each([["complete",7,undefined],["partial",4,"prepare"]] as const)("an empty result over a %s index is a finished search",async(coverage,compared,photoAction)=>{
  const {trace,catalog}=harness({searchPhotos:jest.fn(async()=>({text:"Похожих нет.",memory:[],coverage,compared,total:7,...(photoAction?{photoAction}:{})}))});
  expect(await catalog.run(FIND,BY_PHOTO)).toMatchObject({status:"no_matches",count:0,coverage,compared,total:7,
    hint:expect.stringContaining("похожего фото среди сохранённых нет")});
  expect(catalog.finish().photoAction).toBe(photoAction);
  expect(outcome(trace)[0]).toMatchObject({outcome:"empty",coverage,compared,total:7});
});
