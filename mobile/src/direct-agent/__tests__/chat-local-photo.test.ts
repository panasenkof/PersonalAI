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
const settings={provider:"openai",apiKey:"never-send",model:"remote",
  baseUrl:"https://api.openai.com/v1",allowWeb:false} as any;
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
  expect(store.getSnapshot().conversations[0].turnPhotos).toBeUndefined();
  expect(JSON.stringify(records.get(id))).not.toContain(image.data);
  expect(runner).toHaveBeenCalledTimes(2);
  store.dispose();
});

test.each(["dismiss","replace","lock"])("a pending photo reference expires on %s and can't follow a new message",async reason=>{
  const {repo,runner,records}=fixture();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  runner.mockResolvedValueOnce({text:"Что проверить?",sources:[],requests:1,photosUnused:true});
  store.setAttachments(id,[image]);
  await store.send(settings);
  const reference=store.getSnapshot().conversations[0].turnPhotos!;
  expect(reference.files).toEqual([image]);
  store.setQuestion("Новая задача");
  if(reason==="dismiss")store.dismissPhotoReply(id,reference.rowId);
  if(reason==="replace"){
    store.setAttachments(id,[{id:"file",kind:"text",mime:"text/plain",name:"list.txt",data:"Текст",size:5}]);
    store.setAttachments(id,[]);
  }
  if(reason==="lock")require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0](false);
  expect(store.getSnapshot().conversations[0].turnPhotos).toBeUndefined();
  await store.send(settings);
  expect(runner.mock.calls[1][0]).toMatchObject({localPhotoCount:0,prompt:"Новая задача"});
  expect(JSON.stringify(records.get(id))).not.toContain(image.data);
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
    expect(yes.shown).toEqual(["remote · api.openai.com\nЗапись: Поездка\nФото: 3 из 4"]);
    expect(yes.result).toEqual({ids:["a","b","c"],otherIds:["d"],photos:[image]});
    read.mockClear();
    const no=await open(false);
    expect(no.result.photos).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
  test("the standing choice skips the question; a closed note stays closed; a text-only model is not offered photos",async()=>{
    asks().mockReturnValue(false);
    expect(await open()).toMatchObject({shown:[],result:{photos:[image]}});
    saved().mockResolvedValue(undefined);
    expect((await open()).result).toBeUndefined();
    expect((await open(true,{...settings,provider:"openai-compatible",baseUrl:"https://api.deepseek.com/v1",model:"deepseek-v4-pro"})).offered).toBe(false);
  });
});
