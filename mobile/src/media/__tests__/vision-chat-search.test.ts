import { photoSearchReadiness83 } from "../photo-readiness";
import { searchLocalPhotosFromChat83 } from "../vision-chat-search";
import { searchWithVision83 } from "../vision-memory-query";
import { preparePhotoMatchChatAttachment83 } from "../vision-photo-query";
import { withLocalMemoryDatabase,localMemorySessionUnlocked } from "../../local-memory/storage";
import { SqliteMemoryRepository } from "../../local-memory/repository";
import type { ChatAttachment } from "../../direct-agent/chat-attachments";

jest.mock("../photo-readiness",()=>({photoSearchReadiness83:jest.fn()}));
jest.mock("../vision-memory-query",()=>({searchWithVision83:jest.fn()}));
jest.mock("../vision-photo-query",()=>({preparePhotoMatchChatAttachment83:jest.fn()}));
jest.mock("../../local-memory/storage",()=>({
  localMemorySessionUnlocked:jest.fn(),withLocalMemoryDatabase:jest.fn(),
}));
jest.mock("../../local-memory/repository",()=>({SqliteMemoryRepository:jest.fn()}));
const textSearch=searchWithVision83 as jest.Mock;
const imageVector=preparePhotoMatchChatAttachment83 as jest.Mock;
const lease=withLocalMemoryDatabase as jest.Mock;
const Repo=SqliteMemoryRepository as jest.Mock;
const unlocked=localMemorySessionUnlocked as jest.Mock;
const search=jest.fn();
const attachment:ChatAttachment={id:"photo",name:"img.jpg",mime:"image/jpeg",kind:"image",data:"/9j/2Q==",size:4};
const photo={entity:{id:"note-1",title:"Красный велосипед"},score:0.7,
  originals:[{attachmentId:"a",kind:"image"}]};
beforeEach(()=>{
  jest.clearAllMocks();
  (photoSearchReadiness83 as jest.Mock).mockResolvedValue({state:"ready",total:9,ready:9});
  unlocked.mockReturnValue(true);
  lease.mockImplementation(async (_:string,cb:(db:unknown)=>Promise<unknown>)=>cb({}));
  Repo.mockImplementation(()=>({searchMemory:search}));
  imageVector.mockResolvedValue({model:"eg2|vision|768|sha256:"+"a".repeat(64),values:new Float32Array(768)});
  textSearch.mockResolvedValue([photo]);
  search.mockResolvedValue([photo]);
});
test("text result contains only verified photo-source hits and same scope",async()=>{
  textSearch.mockResolvedValueOnce([photo,{entity:{id:"text-note",title:"ordinary note"}}]);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"красный велосипед"});
  expect(result.memory).toEqual([{id:"note-1",title:"Красный велосипед",via:"search",photo:true,photoAttachmentId:"a"}]);
  expect(textSearch).toHaveBeenCalledWith("guest","красный велосипед",{
    sensitivities:["standard","inherit"],limit:20,requireVisionModel:true,
    minImageSimilarity:0.65,
  });
});
test("image query reuses canonical encrypted searchMemory with same ACL; never calls text search",async()=>{
  search.mockResolvedValueOnce([{...photo,originals:[{...photo.originals[0],uri:"file:///original.jpg",
    imageVector:[0.875],data:attachment.data}]}]);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]);
  expect(imageVector).toHaveBeenCalledWith(attachment,undefined);
  expect(result.memory).toEqual([{id:"note-1",title:photo.entity.title,via:"search",photo:true,photoAttachmentId:"a"}]);
  expect(JSON.stringify(result)).not.toMatch(/imageVector|file:\/\/\/original|0\.875/);
  expect(JSON.stringify(result)).not.toContain(attachment.data);
  expect(result.text).not.toMatch(/раскрыть|кнопке/);
  expect(search).toHaveBeenCalledWith("",{
    sensitivities:["standard","inherit"],limit:20,
    imageVector:{model:expect.any(String),values:expect.any(Float32Array)},
    minImageSimilarity:0.77,
  });
  expect(textSearch).not.toHaveBeenCalled();
});
test("two attached pictures are rejected instead of guessing which one to search",async()=>{
  await expect(searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[
    attachment,{...attachment,id:"other"},
  ])).rejects.toThrow("vision_query_one_image");
  expect(search).not.toHaveBeenCalled();
});
test("a match keeps its version, the day it was added and its similarity, and the result tells the coverage",async()=>{
  const at="2026-12-29T12:45:32.000Z";
  search.mockResolvedValueOnce([{...photo,originals:[{attachmentId:"a",kind:"image",imageSimilarity:0.991,recordVersion:3,addedAt:at}]}]);
  const one=await searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]);
  expect(one).toMatchObject({coverage:"complete",memory:[{version:3,addedAt:at,similarity:0.991}]});
  expect(one.more).toBeUndefined();
  (photoSearchReadiness83 as jest.Mock).mockResolvedValueOnce({state:"partial",total:9,ready:4});
  search.mockResolvedValueOnce([{...photo,originals:Array.from({length:7},(_,i)=>({attachmentId:"a"+i,kind:"image"}))}]);
  expect(await searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]))
    .toMatchObject({coverage:"partial",compared:4,total:9,more:true});
});
test("lock expiry prevents result display",async()=>{
  imageVector.mockImplementationOnce(async()=>{unlocked.mockReturnValue(false);return {model:"model",values:new Float32Array(768)};});
  await expect(searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]))
    .rejects.toThrow("application_locked");
  expect(search).not.toHaveBeenCalled();
});

test.each([["model_missing","model"],["empty","import"],["unprepared","prepare"]])("readiness %s offers recovery without inference",async(state,action)=>{
  (photoSearchReadiness83 as jest.Mock).mockResolvedValueOnce({state,total:2,ready:0});
  const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"коробка"});
  expect(result.photoAction).toBe(action);
  expect(textSearch).not.toHaveBeenCalled();
  expect(imageVector).not.toHaveBeenCalled();
});

test("successful visual matches do not offer prepare action for a partial index",async()=>{
  for(const ready of [1,8]){
    (photoSearchReadiness83 as jest.Mock).mockResolvedValueOnce({state:"partial",total:9,ready});
    const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"красный велосипед"});
    expect(result.memory).toHaveLength(1);
    expect(result.photoAction).toBeUndefined();
    expect(result.text).not.toMatch(/записей:|Результаты упорядочены/);
  }
});
test("empty visual matches still offer index recovery when coverage is partial",async()=>{
  (photoSearchReadiness83 as jest.Mock).mockResolvedValueOnce({state:"partial",total:9,ready:4});
  textSearch.mockResolvedValueOnce([]);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"велосипед"});
  expect(result.photoAction).toBe("prepare");
  expect(result.text).toContain("по 4 из 9");
});
test("nothing similar among all prepared photos is an answer, not an unprepared index",async()=>{
  search.mockResolvedValueOnce([]);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]);
  expect(result).toMatchObject({memory:[],coverage:"complete",compared:9,total:9});
  expect(result.photoAction).toBeUndefined();
  expect(result.text).toContain("по всем открытым фото (9)");
});

test("all matched originals of a single note are returned, in similarity order",async()=>{
  textSearch.mockResolvedValueOnce([{...photo,originals:[
    {attachmentId:"a",kind:"image"}, {attachmentId:"b",kind:"image"},{attachmentId:"c",kind:"image"},
  ]}]);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"велосипед"});
  expect(result.memory.map(m=>m.photoAttachmentId)).toEqual(["a","b","c"]);
  expect(result.text).toContain("3");
});

test("photo-only search keeps closest six from a larger ranked collection",async()=>{
  const ranked=Array.from({length:9},(_,i)=>({
    entity:{id:"note-"+i,title:"Велосипед "+i},
    originals:[{attachmentId:"image-"+i,kind:"image"}],
  }));
  textSearch.mockResolvedValueOnce(ranked);
  const result=await searchLocalPhotosFromChat83("guest",{mode:"text",description:"велосипед"});
  expect(result.memory).toHaveLength(6);
  expect(result.memory.map(m=>m.photoAttachmentId)).toEqual(
    Array.from({length:6},(_,i)=>"image-"+i));
  expect(result.text).toContain("Остальные варианты можно раскрыть");
  expect(result.text).not.toContain("Все найденные снимки показаны");
});
test("image-to-image search also returns no more than six matches",async()=>{
  search.mockResolvedValueOnce(Array.from({length:9},(_,i)=>({
    entity:{id:"note-"+i,title:"Велосипед "+i},
    originals:[{attachmentId:"image-"+i,kind:"image"}],
  })));
  const result=await searchLocalPhotosFromChat83("guest",{mode:"image",description:""},[attachment]);
  expect(result.memory).toHaveLength(6);
  expect(result.memory[0].photoAttachmentId).toBe("image-0");
  expect(result.memory[5].photoAttachmentId).toBe("image-5");
});

test.each(["text","image"] as const)("ranks attachments across notes before limiting %s results", async mode => {
  const originals = [0.99,0.89,0.88,0.87,0.86,0.85].map((imageSimilarity,i) =>
    ({attachmentId:"a"+i,kind:"image",imageSimilarity}));
  const hits = [{...photo,originals},{entity:{id:"other",title:"Другой велосипед"},
    originals:[{attachmentId:"b",kind:"image",imageSimilarity:0.98}]}];
  (mode === "image" ? search : textSearch).mockResolvedValueOnce(hits);
  const result = await searchLocalPhotosFromChat83("guest",{mode,description:"велосипед"},
    mode === "image" ? [attachment] : []);
  expect(result.memory.map(item=>item.photoAttachmentId)).toEqual(["a0","b","a1","a2","a3","a4"]);
});
