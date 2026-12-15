/** Step 9T3, baseline C1: real store + actual Responses tool loop + canonical
 * verified host adapters, with synthetic fixtures. NO paid LLM and NO
 * physical Android claims. Canonical SQL transaction integration is covered
 * separately by local-memory/__tests__/chat-note-move.test.ts. */
import { DirectChatStore } from "../chat-store";
import { runDirectAgent } from "../engine";
import { parseConversation,type ConversationRepository,type SavedConversation } from "../conversations";
import {appendDictation} from "../../media/voice";
import {MAX_USER_PROMPT_CHARS} from "../limits";
import { searchApprovedNotes,readApprovedNote,saveApprovedNote } from "../memory";
import { previewMove,confirmMove,undoMove } from "../move-proposal";
import { localMemorySessionUnlocked,waitForApplicationSession } from "../../local-memory/storage";
import { searchLocalPhotosFromChat83 } from "../../media/vision-chat-search";
import type { ChatAttachment } from "../chat-attachments";

jest.mock("../../local-memory/storage",()=>({
  waitForApplicationSession:jest.fn(async()=>{}),withLocalMemoryDatabase:jest.fn(),
  localMemorySessionUnlocked:jest.fn(()=>true),
}));
jest.mock("../memory",()=>({
  proposableMemorySections:jest.fn().mockResolvedValue([{slug:"notes",name:"Заметки"},
    {slug:"recipes",name:"Рецепты"}]),
  searchApprovedNotes:jest.fn(),readApprovedNote:jest.fn(),
  saveApprovedNote:jest.fn(),
}));
jest.mock("../move-proposal",()=>({
  ...jest.requireActual("../move-proposal"),
  previewMove:jest.fn(),confirmMove:jest.fn(),undoMove:jest.fn(),
}));
jest.mock("../../media/vision-chat-search",()=>({
  localPhotoIntent83:jest.fn(()=>null),
  searchLocalPhotosFromChat83:jest.fn(),
}));
jest.mock("expo-crypto",()=>({randomUUID:()=>
  "id-"+Math.random().toString(36).slice(2)}));
jest.mock("../agent-preferences",()=>({loadModelCallLimit:jest.fn(async()=>6)}));
const settings={provider:"openai",baseUrl:"https://api.openai.com/v1",model:"gpt-4.1-mini",
  apiKey:"synthetic-only",allowWeb:false,webSearchKey:""} as any;
const move={
  noteId:"note-lasagna",expectedVersion:4,title:"Лазанья с соусом",
  fromCollectionId:"c-notes",fromName:"Заметки",
  toCollectionId:"c-recipes",toName:"Рецепты",
  reason:"Это рецепт, его удобно хранить с рецептами",
  attachmentCount:1,hasSource:true,
};
const receipt={
  noteId:move.noteId,title:move.title,
  fromCollectionId:move.fromCollectionId,fromName:move.fromName,
  toCollectionId:move.toCollectionId,toName:move.toName,
  batch:"notes:move:11111111-2222-3333-4444-555555555555",verified:true,
};
const moveArgs={noteId:move.noteId,expectedVersion:4,
  targetSectionSlug:"recipes",reason:move.reason};
const image:ChatAttachment={
  id:"synthetic-image",name:"red-bike.jpg",kind:"image",mime:"image/jpeg",
  data:Buffer.from([255,216,255,3,5,7]).toString("base64"),size:6,
};
function tool(name:string,args:unknown,call_id:string){
  return {ok:true,status:200,json:async()=>({status:"completed",output:[{
    type:"function_call",name,call_id,arguments:JSON.stringify(args),
  }]})};
}
function answer(text:string){
  return {ok:true,status:200,json:async()=>({status:"completed",output:[{
    type:"message",content:[{type:"output_text",text}],
  }]})};
}
function fixture(responses:unknown[]){
  const records=new Map<string,SavedConversation>();
  const repo:ConversationRepository={
    load:jest.fn(async()=>[...records.values()].map(r=>JSON.parse(JSON.stringify(r)))),
    save:jest.fn(async row=>{records.set(row.id,JSON.parse(JSON.stringify(row)));}),
    remove:jest.fn(async id=>{records.delete(id);}),
  };
  const transport=jest.fn().mockImplementation(async()=>{
    const value=responses.shift();
    if(!value)throw new Error("scripted LLM budget exceeded");
    return value;
  });
  const runner=jest.fn((options:any)=>runDirectAgent({
    ...options,transport:transport as unknown as typeof fetch,
  }));
  return {records,repo,transport,runner,store:new DirectChatStore("guest",repo,runner)};
}
beforeEach(()=>{
  jest.clearAllMocks();
  (waitForApplicationSession as jest.Mock).mockResolvedValue(undefined);
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  (searchApprovedNotes as jest.Mock).mockResolvedValue([{
    id:move.noteId,title:move.title,section:"Заметки",version:4,
    body:"Соус бешамель, томаты и сыр",excerptOnly:false,
  }]);
  (readApprovedNote as jest.Mock).mockResolvedValue({
    id:move.noteId,revision:4,title:move.title,
    content:"Соус бешамель, томаты и сыр",offset:0,totalChars:27,hasMore:false,
    source:{recordId:move.noteId,sourceRef:"https://example.test/recipe",
      location:"unknown"},
    evidence:{recordId:move.noteId,recordVersion:4,startChar:0,endChar:27,
      coverage:"complete",originalPage:null,originalTime:null},
  });
  (previewMove as jest.Mock).mockResolvedValue(move);
  (confirmMove as jest.Mock).mockResolvedValue(receipt);
  (undoMove as jest.Mock).mockResolvedValue(undefined);
  (searchLocalPhotosFromChat83 as jest.Mock).mockResolvedValue({
    text:"Нашёл фотографию велосипеда",memory:[{
      id:"note-bike",title:"Красный велосипед у дерева",via:"search",
      photo:true,photoAttachmentId:"photo-bike",
    }],
  });
});

const receiptFile:ChatAttachment={
  id:"receipt",kind:"text",mime:"text/plain",name:"receipt.txt",data:"Итого 840",size:9,
};

test("X016: an uncaptioned turn survives reopen, then a dictated comparison carries only the new file",async()=>{
  const {store,repo,runner,transport,records}=fixture([answer("Что сравнить?"),answer("Суммы равны.")]);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[image,receiptFile]);
  store.setQuestion("  ");
  await store.send({...settings,allowWeb:true});
  expect(searchApprovedNotes).not.toHaveBeenCalled();
  const first=records.get(id)!;
  expect(first.title).toBe("Вложения");
  expect(first.rows[0]).toMatchObject({role:"user",text:"",attachments:[{id:image.id},{id:receiptFile.id}]});
  expect(JSON.stringify(first)).not.toContain("Посмотри приложенные файлы");
  store.dispose();

  const reopened=new DirectChatStore("guest",repo,runner);
  await reopened.initialize();
  const order={...receiptFile,id:"order",name:"order.txt",data:"К оплате 840"};
  reopened.setAttachments(id,[order]);
  reopened.setQuestion(appendDictation("Сравни","суммы",MAX_USER_PROMPT_CHARS)!);
  await reopened.send(settings);
  expect(transport).toHaveBeenCalledTimes(2);
  const [before,after]=transport.mock.calls.map(([,init])=>JSON.parse(init.body).input);
  expect(before.at(-1).content.filter((block:any)=>block.text?.startsWith("Вложение:")).map((block:any)=>block.text))
    .toEqual(["Вложение: "+image.name,"Вложение: "+receiptFile.name]);
  expect(JSON.stringify(before)).toContain(image.data);
  expect(JSON.stringify(after)).not.toContain("Посмотри приложенные файлы");
  const [previous,current]=after.filter((row:any)=>row.role==="user");
  expect(JSON.stringify(previous)).toContain(receiptFile.data);
  expect(JSON.stringify(previous)).not.toContain(image.data);
  expect(JSON.stringify(previous)).toContain("не переданы");
  expect(current.content.at(-1).text).toContain("Вопрос пользователя:\nСравни суммы");
  expect(JSON.stringify(current)).toContain(order.data);
  expect(JSON.stringify(current)).not.toContain(receiptFile.data);
  expect(records.get(id)?.rows.filter(row=>row.role==="user")).toMatchObject([
    {text:""},{text:"Сравни суммы",attachments:[{id:order.id}]},
  ]);
  expect(saveApprovedNote).not.toHaveBeenCalled();
  reopened.dispose();
});

test("X016: the task in the preceding user turn reaches the model with the next file",async()=>{
  const {store,transport,records}=fixture([answer("Пришлите чек."),answer("840")]);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  const task="Пришлю чек, найди итог";
  store.setQuestion(task);
  await store.send(settings);
  store.setAttachments(id,[receiptFile]);
  await store.send(settings);
  expect(transport).toHaveBeenCalledTimes(2);
  const request=JSON.parse(transport.mock.calls[1][1].body);
  const [system,previous,answerRow,submitted]=request.input;
  expect(system.content).toContain("Без подписи учитывай уже поставленную задачу");
  expect(previous).toMatchObject({role:"user",content:expect.stringContaining(task)});
  expect(answerRow).toMatchObject({role:"assistant",content:"Пришлите чек."});
  expect(JSON.stringify(submitted)).toContain(receiptFile.data);
  expect(records.get(id)?.rows.map(row=>row.text)).toEqual([task,"Пришлите чек.","","840"]);
  expect(searchApprovedNotes).toHaveBeenCalledTimes(1);
  store.dispose();
});

test("X016: the common guard rejects invalid turns before lookup or transport",async()=>{
  const lookup=jest.fn(),transport=jest.fn();
  for (const provider of ["openai","openai-compatible","anthropic"]) {
    const send=(prompt:string,attachments:ChatAttachment[])=>runDirectAgent({
      settings:{...settings,provider},history:[],prompt,attachments,lookup,transport,propose:jest.fn(),
    });
    await expect(send(" ",[])).rejects.toThrow("Введите вопрос");
    await expect(send("x".repeat(MAX_USER_PROMPT_CHARS+1),[image])).rejects.toThrow("слишком длинное");
    await expect(send("Чек",[receiptFile,{...image,data:""}])).rejects.toThrow("Изображение");
    await expect(send("",Array(4).fill(image))).rejects.toThrow("до 3");
  }
  expect(lookup).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

test("9T3-C1: exact search → read → LLM proposal → user confirm → real receipt → user undo survives reopen",async()=>{
  const responses=[
    tool("search_local_notes",{query:"лазанья"},"find"),
    tool("read_local_note",{id:move.noteId,version:4,offset:0,budget:4000},"read"),
    tool("propose_move_local_note",moveArgs,"propose"),
    answer("Нашёл запись. Предлагаю перенос; подтвердите карточку."),
  ];
  const {store,runner,records,repo,transport}=fixture(responses);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Найди мою лазанью, прочитай и предложи перенести в Рецепты");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(4);
  expect(readApprovedNote).toHaveBeenCalledWith("guest",move.noteId,4,0,4000);
  expect(previewMove).toHaveBeenCalledWith("guest",moveArgs);
  expect(confirmMove).not.toHaveBeenCalled();
  const proposalRow=store.getSnapshot().conversations[0].rows.at(-1)!;
  expect(proposalRow.moveProposal).toEqual(move);
  const secondRequest=JSON.parse(transport.mock.calls[1][1].body);
  expect(secondRequest.input.some((m:any)=>m.type==="function_call_output"&&
    m.call_id==="find")).toBe(true);
  const fourthRequest=JSON.parse(transport.mock.calls[3][1].body);
  const proposalResponse=fourthRequest.input.find((m:any)=>m.call_id==="propose"&&
    m.type==="function_call_output");
  expect(JSON.parse(proposalResponse.output)).toMatchObject({
    saved:false,requiresUserTap:true,status:"awaiting_user_confirmation",
  });
  await store.confirmProposal(proposalRow.id);
  expect(confirmMove).toHaveBeenCalledWith("guest",move);
  const confirmed=store.getSnapshot().conversations[0].rows.find(r=>r.id===proposalRow.id);
  expect(confirmed?.moveReceipt).toEqual(receipt);
  expect(parseConversation(JSON.stringify(records.get(id)))?.rows.find(r=>r.id===proposalRow.id)?.moveReceipt)
    .toEqual(receipt);
  await store.undoProposal(proposalRow.id);
  expect(undoMove).toHaveBeenCalledWith("guest",receipt);
  expect(store.getSnapshot().conversations[0].rows.find(r=>r.id===proposalRow.id)?.moveReceipt?.undone)
    .toBe(true);
  store.dispose();
  const reloaded=new DirectChatStore("guest",repo);
  await reloaded.initialize();
  expect(reloaded.getSnapshot().conversations[0].rows.find(r=>r.id===proposalRow.id)?.moveReceipt?.undone)
    .toBe(true);
  reloaded.dispose();
});

test("9T3-C1: made-up ID cannot create a confirmation card or write any note",async()=>{
  const responses=[
    tool("propose_move_local_note",{...moveArgs,noteId:"forged-id"},"forged"),
    answer("Не удалось подтвердить запись. Сначала нужно найти её в памяти."),
  ];
  const {store,transport}=fixture(responses);
  await store.initialize();
  store.setQuestion("Перенеси несуществующую запись в Рецепты");
  await store.send(settings);
  expect(previewMove).not.toHaveBeenCalled();
  expect(confirmMove).not.toHaveBeenCalled();
  const output=JSON.parse(transport.mock.calls[1][1].body).input.find((m:any)=>
    m.type==="function_call_output"&&m.call_id==="forged");
  expect(JSON.parse(output.output)).toMatchObject({error:"note_not_selected_for_move"});
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.moveProposal).toBeUndefined();
  store.dispose();
});

test("9T3-C1: host rejects stale preview after model receives a valid note handle",async()=>{
  (previewMove as jest.Mock).mockRejectedValueOnce(new Error("stale_memory_version"));
  const {store,transport}=fixture([
    tool("search_local_notes",{query:"лазанья"},"find"),
    tool("propose_move_local_note",moveArgs,"propose"),
    answer("Версия записи изменилась. Повторите поиск."),
  ]);
  await store.initialize();
  store.setQuestion("Найди и перенеси запись в Рецепты");
  await store.send(settings);
  expect(previewMove).toHaveBeenCalledTimes(1);
  expect(confirmMove).not.toHaveBeenCalled();
  const output=JSON.parse(transport.mock.calls[2][1].body).input.find((m:any)=>
    m.type==="function_call_output"&&m.call_id==="propose");
  expect(JSON.parse(output.output)).toMatchObject({error:"tool_failed_or_unavailable"});
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.moveProposal).toBeUndefined();
  store.dispose();
});

test("9T3-C1: photo query uses the one local search adapter through LLM without sending original bytes",async()=>{
  const {store,transport}=fixture([
    tool("search_local_photos",{mode:"image",description:""},"photo"),
    answer("Нашёл фото велосипеда в памяти телефона."),
  ]);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[image]);
  await store.searchPhotosWithAgent(settings,image,id);
  expect(searchLocalPhotosFromChat83).toHaveBeenCalledWith("guest",
    {mode:"image",description:""},[image],expect.any(Object));
  expect(transport).toHaveBeenCalledTimes(2);
  const outbound=transport.mock.calls.map(call=>JSON.stringify(JSON.parse(call[1].body)));
  expect(outbound.join("")).not.toContain(image.data);
  expect(outbound.join("")).not.toContain("image_url");
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.memory?.[0])
    .toMatchObject({photo:true,photoAttachmentId:"photo-bike"});
  store.dispose();
});
