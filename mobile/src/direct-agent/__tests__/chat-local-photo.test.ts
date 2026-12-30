import { DirectChatStore } from "../chat-store";
import type { ConversationRepository, SavedConversation } from "../conversations";
import { searchLocalPhotosFromChat83 } from "../../media/vision-chat-search";
import { waitForApplicationSession, localMemorySessionUnlocked } from "../../local-memory/storage";
import type { ChatAttachment } from "../chat-attachments";

jest.mock("../../local-memory/storage",()=>({
  waitForApplicationSession:jest.fn(async()=>{}),
  withLocalMemoryDatabase:jest.fn(),
  onLocalMemorySessionChange:jest.fn(()=>()=>{}),
  localMemorySessionUnlocked:jest.fn(()=>true),
}));
jest.mock("../../media/vision-chat-camera",()=>({
  discardCameraPhotoDraft83:jest.fn(),
  stageChatImageForNote83:jest.fn(async()=>"file:///staged"),
}));
jest.mock("../../media/attachments",()=>({saveMediaNote:jest.fn(async()=>"saved")}));
jest.mock("../../media/vision-chat-search",()=>({
  searchLocalPhotosFromChat83:jest.fn(),
}));
jest.mock("expo-crypto",()=>({randomUUID:()=>"id-"+Math.random().toString(36).slice(2)}));
jest.mock("../agent-preferences",()=>({loadModelCallLimit:jest.fn(async()=>4)}));
jest.mock("../../media/saved-photos",()=>({savedPhotos:jest.fn(),savedPhotoCounts:jest.fn(async()=>new Map())}));
jest.mock("../transfer-prompts",()=>({
  ...jest.requireActual("../transfer-prompts"),
  loadTransferPrompts:jest.fn(async()=>"all"),needsTransferPrompt:jest.fn(()=>true),
}));
const saved=()=>require("../../media/saved-photos").savedPhotos as jest.Mock;
const asks=()=>require("../transfer-prompts").needsTransferPrompt as jest.Mock;
const search=searchLocalPhotosFromChat83 as jest.Mock;
const settings={provider:"openai-compatible",apiKey:"never-send",model:"remote",
  baseUrl:"https://model.example/v1"} as any;
function fixture(){
  const records=new Map<string,SavedConversation>();
  const repo:ConversationRepository={
    load:jest.fn(async()=>[...records.values()]),
    save:jest.fn(async c=>{records.set(c.id,JSON.parse(JSON.stringify(c)));}),
    remove:jest.fn(async id=>{records.delete(id);}),
  };
  const runner=jest.fn().mockResolvedValue({text:"Ответ помощника",sources:[],requests:1});
  return {records,repo,runner};
}
const image:ChatAttachment={
  id:"captured",name:"photo.jpg",kind:"image",mime:"image/jpeg",
  data:Buffer.from([255,216,255,1,2,3]).toString("base64"),size:6,
};
const matching={text:"Найдены фотографии",memory:[{
  id:"saved-note",title:"Велосипед",via:"search",photo:true,photoAttachmentId:"saved-image",
}]};
beforeEach(()=>{
  jest.clearAllMocks();
  (waitForApplicationSession as jest.Mock).mockResolvedValue(undefined);
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  search.mockResolvedValue(matching);
});

test("all ordinary photo chat queries call agent; no automatic direct photo route",async()=>{
  const {records,repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Найди фото красного велосипеда");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(runner.mock.calls[0][0].prompt).toBe("Найди фото красного велосипеда");
  expect(typeof runner.mock.calls[0][0].searchPhotos).toBe("function");
  expect(search).not.toHaveBeenCalled();
  expect(records.get(store.getSnapshot().activeId!)?.rows.at(-1)?.role)
    .toBe("assistant");
  store.dispose();
});

test("inaccessible or locked photo tool cannot show data after AppLock changes",async()=>{
  const {repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Найди фото велосипеда");
  runner.mockImplementationOnce(async(options:any)=>{
    (localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
    await expect(options.searchPhotos({mode:"text",description:"велосипед"}))
      .rejects.toThrow("application_locked");
    return {text:"Нет доступа",sources:[],requests:1};
  });
  await store.send(settings);
  expect(search).not.toHaveBeenCalled();
  store.dispose();
});

test("failed camera search cannot silently fall back to a direct search",async()=>{
  const {repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[image]);
  runner.mockRejectedValueOnce(new Error("model_unavailable"));
  store.setQuestion("У меня есть такой снимок?");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(search).not.toHaveBeenCalled();
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.role).toBe("info");
  expect(store.getSnapshot().conversations[0].turnPhotos?.files).toEqual([image]);
  expect(store.getSnapshot().conversations[0].busy).toBe(false);
  const failed=store.getSnapshot().conversations[0].rows.at(-1)!;
  store.setQuestion("Черновик про выставку");
  await store.retry(settings,id,failed.id);
  expect(runner).toHaveBeenCalledTimes(2);
  expect(runner.mock.calls[1][0]).toMatchObject({prompt:"У меня есть такой снимок?",localPhotoCount:1,attachments:[]});
  expect(store.getSnapshot().conversations[0].question).toBe("Черновик про выставку");
  expect(store.getSnapshot().conversations[0].rows.filter(row=>row.role==="user")).toHaveLength(1);
  store.dispose();
});

test("model missing local vision keeps a retry handle, never saves the query image",async()=>{
  const {records,repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[image]);
  runner.mockResolvedValueOnce({
    text:"Установите модель для поиска фотографий",sources:[],requests:2,
    photoAction:"model",
  });
  store.setQuestion("У меня есть такой снимок?");
  await store.send(settings);
  const state=store.getSnapshot().conversations[0];
  expect(state.turnPhotos).toMatchObject({files:[image]});
  expect(records.get(id)?.rows.at(-1)?.photoAction).toBe("model");
  expect(JSON.stringify(records.get(id))).not.toContain(image.data);
  const reopened=new DirectChatStore("guest",repo,runner);
  await reopened.initialize();
  await reopened.retry(settings,id,state.rows.at(-1)!.id);
  expect(reopened.getSnapshot().notice).toContain("Прикрепите");
  expect(runner).toHaveBeenCalledTimes(1);
  reopened.dispose();
  runner.mockImplementationOnce(async options=>{
    const found=await options.searchPhotos({mode:"image",description:""});
    return {...found,sources:[],requests:2};
  });
  await store.retry(settings,id,state.rows.at(-1)!.id);
  expect(search).toHaveBeenCalledWith("guest",{mode:"image",description:""},[image],expect.any(Object));
  expect(records.get(id)?.rows.at(-1)?.memory?.[0].photoAttachmentId).toBe("saved-image");
  expect(store.getSnapshot().conversations[0].turnPhotos).toEqual({files:[image]});
  expect(JSON.stringify(records.get(id))).not.toContain(image.data);
  expect(runner).toHaveBeenCalledTimes(2);
  store.dispose();
});

test.each(["dismiss","lock"])("a kept photo ends on %s and can't follow a new message, and the model is told so",async reason=>{
  const {repo,runner,records}=fixture();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  runner.mockResolvedValueOnce({text:"Что проверить?",sources:[],requests:1});
  store.setAttachments(id,[image]);
  await store.send(settings);
  const reference=store.getSnapshot().conversations[0].turnPhotos!;
  expect(reference.files).toEqual([image]);
  store.setQuestion("Новая задача");
  if(reason==="dismiss")store.dismissPhotos(id);
  if(reason==="lock")require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0](false);
  expect(store.getSnapshot().conversations[0].turnPhotos).toBeUndefined();
  await store.send(settings);
  expect(runner.mock.calls[1][0]).toMatchObject({localPhotoCount:0,prompt:"Новая задача",photosGone:true});
  expect(JSON.stringify(records.get(id))).not.toContain(image.data);
  store.dispose();
});

test("the photo stays through a search, other messages and a rejected card, until it is saved into a note",async()=>{
  const {discardCameraPhotoDraft83:discard}=require("../../media/vision-chat-camera");
  const {saveMediaNote}=require("../../media/attachments");
  const {repo,runner,records}=fixture();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const chat=()=>store.getSnapshot().conversations[0];
  const say=async(text:string,act?:(options:any)=>Promise<void>)=>{
    runner.mockImplementationOnce(async options=>{await act?.(options);return {text:"Ответ",sources:[],requests:1};});
    store.setQuestion(text);
    await store.send(settings);
    return runner.mock.calls.at(-1)![0];
  };
  store.setAttachments(chat().id,[image],{attachment:image,originalUri:"file:///camera"});
  expect(await say("Есть у меня такой?",o=>o.searchPhotos({mode:"image",description:""}))).toMatchObject({localPhotoCount:1});
  expect(await say("Какая завтра погода?")).toMatchObject({localPhotoCount:1,previousPhotos:true});
  // A text file does not push the photo out.
  store.setAttachments(chat().id,[{id:"file",kind:"text",mime:"text/plain",name:"list.txt",data:"Текст",size:5}]);
  expect(await say("А что в файле?")).toMatchObject({localPhotoCount:1,previousPhotos:true});
  const propose=async(o:any)=>{o.propose({title:"Клубок",body:"Клубок ниток"},[1]);};
  await say("Сохрани в заметку",propose);
  expect(chat().rows.filter(r=>r.role==="user").map(r=>r.photoCount)).toEqual([1,undefined,undefined,undefined]);
  // The open card holds the photo, and the model knows it.
  expect(await say("А ещё?")).toMatchObject({draftedPhotos:[1],pendingNotes:[{photoNumbers:[1]}]});
  store.dismiss(chat().drafts[0]);
  expect(discard).not.toHaveBeenCalled();
  expect(await say("Нет, новой заметкой",propose)).toMatchObject({draftedPhotos:[]});
  expect(chat().drafts[0].photos).toEqual({count:1,originals:1});
  await store.approve(chat().drafts[0],true);
  expect(saveMediaNote.mock.calls[0][1].files).toEqual([{name:image.name,uri:"file:///camera",mimeType:image.mime}]);
  expect(chat().turnPhotos).toBeUndefined();
  expect(discard).toHaveBeenCalledWith("file:///camera");
  expect(await say("Спасибо")).toMatchObject({localPhotoCount:0,photosGone:true});
  expect(JSON.stringify(records.get(chat().id))).not.toContain(image.data);
  store.dispose();
});

test("a stopped answer and another open chat keep the photo, a new photo replaces it",async()=>{
  const {repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  const chat=()=>store.getSnapshot().conversations.find(c=>c.id===id)!;
  runner.mockImplementationOnce(()=>{store.create();store.stop(id);throw new Error("aborted");});
  store.setAttachments(id,[image]);
  store.setQuestion("Что это?");
  await store.send(settings);
  expect(chat().rows.at(-1)?.text).toBe("Запрос остановлен");
  store.select(id);
  expect(chat().turnPhotos?.files).toEqual([image]);
  const next={...image,id:"next"};
  store.setAttachments(id,[next]);
  store.setQuestion("А это?");
  await store.send(settings);
  expect(runner.mock.calls[1][0]).toMatchObject({localPhotoCount:1,replacedPhotoCount:1});
  expect(runner.mock.calls[1][0].previousPhotos).toBeUndefined();
  expect(chat().turnPhotos?.files).toEqual([next]);
  store.dispose();
});

test("X016: cancel frees camera ownership, the next gallery draft saves just its prepared copy",async()=>{
  const {discardCameraPhotoDraft83:discard,stageChatImageForNote83:stage}=require("../../media/vision-chat-camera");
  const {saveMediaNote}=require("../../media/attachments");
  const {repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const chat=()=>store.getSnapshot().conversations[0];
  const camera={attachment:image,originalUri:"file:///camera"};
  runner.mockImplementation(async options=>{
    options.propose({title:"Росток",body:"Расцвёл"});
    return {text:"Проверьте",sources:[],requests:1};
  });
  store.setAttachments(chat().id,[image],camera);
  await store.send(settings);
  const draft=chat().drafts[0];
  store.dismiss(draft);
  store.dismissPhotos(chat().id);
  expect(discard).toHaveBeenCalledWith(camera.originalUri);
  expect(store.draftPhotos(draft.id)).toEqual([]);
  expect(saveMediaNote).not.toHaveBeenCalled();
  expect(stage).not.toHaveBeenCalled();

  const gallery={...image,id:"gallery"};
  store.setAttachments(chat().id,[gallery]);
  await store.send(settings);
  expect(chat().drafts[0].photos).toEqual({count:1,originals:0});
  await store.approve(chat().drafts[0],true);
  expect(stage).toHaveBeenCalledWith(gallery);
  expect(saveMediaNote).toHaveBeenCalledTimes(1);
  expect(saveMediaNote.mock.calls[0][1].files).toEqual([{name:image.name,uri:"file:///staged",mimeType:image.mime}]);
  expect(discard).toHaveBeenLastCalledWith("file:///staged");
  store.dispose();
});

describe("saved photos of a found note",()=>{
  const read=jest.fn(async()=>[image]);
  async function open(decision?:boolean,connection=settings){
    const {repo,runner}=fixture();
    const store=new DirectChatStore("guest",repo,runner);await store.initialize();
    const shown:string[]=[];
    store.subscribe(()=>{const a=store.getSnapshot().transferApproval;if(a){shown.push(a.value);a.decide(!!decision);}});
    let result:any, offered=false;
    runner.mockImplementationOnce(async(options:any)=>{
      offered=Boolean(options.requestSavedPhotos);
      result=await options.requestSavedPhotos?.("trip");
      result=result && {...result,photos:result.photos?.()};
      return {text:"Ответ",sources:[],requests:1};
    });
    store.setQuestion("Какого цвета куртка?");
    await store.send(connection);
    store.dispose();
    return {result,shown,offered};
  }
  beforeEach(()=>{
    asks().mockReturnValue(true);
    saved().mockResolvedValue({title:"Поездка",total:4,ids:["a","b","c"],otherIds:["d"],read});
  });
  test("the question names the note, the count and the recipient; the originals are read only after a yes",async()=>{
    const yes=await open(true);
    expect(yes.shown).toEqual(["remote · model.example\nЗапись: Поездка\nФото: 3 из 4"]);
    expect(yes.result).toEqual({ids:["a","b","c"],otherIds:["d"],photos:[image]});
    read.mockClear();
    const no=await open(false);
    expect(no.result.photos).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
  test("the standing choice skips the question; a closed note stays closed",async()=>{
    asks().mockReturnValue(false);
    expect(await open()).toMatchObject({shown:[],result:{photos:[image]}});
    saved().mockResolvedValue(undefined);
    expect((await open()).result).toBeUndefined();
  });
});

test("a photo of the message is offered for saving only as its original, never as the reduced copy",async()=>{
  const {repo,runner}=fixture();
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  const other={...image,id:"other",name:"other.jpg"};
  store.setAttachments(id,[image,other],undefined,[{id:image.id,uri:"content://docs/document/1",name:"Полный.jpg",mimeType:"image/jpeg",size:5_000_000,md5:"aa"}]);
  let offered:any[]=[];
  runner.mockImplementation(async(options:any)=>{
    offered=[1,2].map(n=>options.saveFile.message("photo",n));
    return {text:"Готово",sources:[],requests:1};
  });
  store.setQuestion("Положи фото на Диск");
  await store.send(settings);
  expect(offered).toEqual([{name:"Полный.jpg",mime:"image/jpeg",size:5_000_000,origin:{kind:"message",key:image.id}},undefined]);
  // The photo stays in the chat, so the next message may ask for it too.
  store.setQuestion("Ещё раз");
  await store.send(settings);
  expect(offered[0]).toBeDefined();
  store.dispose();
});
