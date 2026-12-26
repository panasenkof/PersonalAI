import React from "react";
import {act,fireEvent,render,waitFor} from "@testing-library/react-native";
import {MemoryConflictError} from "../../local-memory/types";
import {MemoryNoteScreen} from "../../screens/MemoryNoteScreen";
import {applyRecognitionCandidate} from "../attachments";
import {pendingAttachmentText} from "../saved-text";

const mockNote={id:"n",record_version:1,record_status:"active",collection_id:"c",domain:"notes",
  title:"Бронь",kind:"note",sensitivity:"sensitive",payload:{body:"Отпуск",source_file:"бронь.txt",source_unread_files:[0]}};
const mockRevise=jest.fn();
const mockChange=jest.fn(),mockUndo=jest.fn(),mockBack=jest.fn();
const mockParams:{entityId:string;edit?:boolean;eventSource?:import("../../local-memory/types").NoteSource}={entityId:"n"};
const mockCurrent=jest.fn();
const mockSegment=jest.fn();
jest.mock("../../local-memory/source-retrieval",()=>({
  ...jest.requireActual("../../local-memory/source-retrieval"),
  readLocalApprovedSourceSegment:(...args:unknown[])=>mockSegment(...args),
}));
const mockObservation=jest.fn();
const mockUnlocked=jest.fn(()=>true);
let mockSession:(unlocked:boolean)=>void;
const mockFile={id:"a",entity_id:"n",name:"бронь.txt",mime:"text/plain"};
jest.mock("@react-navigation/native",()=>({useNavigation:()=>({goBack:mockBack}),useRoute:()=>({params:mockParams}),usePreventRemove:jest.fn()}));
jest.mock("@react-navigation/elements",()=>({useHeaderHeight:()=>56}));
jest.mock("react-native-safe-area-context",()=>({useSafeAreaInsets:()=>({bottom:16})}));
let mockAsk=true,mockSection="sensitive";
const mockVision={provider:"openai-compatible",model:"deepseek-flash"},mockUpload=jest.fn(async(..._args:unknown[])=>"Итого 1 240 ₽");
jest.mock("../../direct-agent/transfer-prompts",()=>({useTransferPrompts:()=>mockAsk?"all":"none",needsTransferPrompt:()=>mockAsk}));
jest.mock("../../profile/ProfileContext",()=>({useProfile:()=>"guest"}));
jest.mock("../../direct-agent/ChatContext",()=>{const store={}; return {useDirectChat:()=>({store})};});
jest.mock("../../local-memory/repository",()=>({localMemoryRepository:async()=>({
  changeNotes:mockChange,undoNotes:mockUndo,
  reviseEntity:mockRevise,observation:mockObservation,noteSourcesCurrent:mockCurrent,entity:async()=>mockNote,listCollections:async()=>[{id:"c",sensitivity:mockSection}],aliases:async()=>[],indexTerms:async()=>[]})}));
jest.mock("../../local-memory/storage",()=>({onLocalMemorySessionChange:(fn:(unlocked:boolean)=>void)=>{mockSession=fn;return ()=>{};},localMemorySessionUnlocked:()=>mockUnlocked()}));
jest.mock("../../local-memory/sections",()=>({SECTIONS:[],collectionTree:()=>[],ensureSections:async()=>[{id:"c",slug:"notes",name:"Заметки",sensitivity:mockSection}]}));
jest.mock("../../components/BottomSheet",()=>({BottomSheet:({visible,children}:any)=>visible?children:null}));
jest.mock("../../components/NoteAiEditor",()=>({NoteAiEditor:()=>null}));
jest.mock("../../components/VoiceInput",()=>({VoiceInput:()=>null}));
jest.mock("../../screens/MemoryTemporalTimeline",()=>({MemoryTemporalTimeline:()=>null}));
jest.mock("../../screens/VerifiedRelativeConversations",()=>({VerifiedRelativeConversations:()=>null}));
jest.mock("../../direct-agent/enrich-runner",()=>({scheduleIndexTerms:jest.fn()}));
jest.mock("../vector-runner",()=>({scheduleVectors:jest.fn()}));
jest.mock("../saved-text",()=>({pendingAttachmentText:jest.fn()}));
jest.mock("../AppendNoteAttachments",()=>({AppendNoteAttachments:()=>null}));
jest.mock("../AttachmentView",()=>({AttachmentView:({reading,onRecognize}:any)=>{
  const {Text}=require("react-native");
  return <Text onPress={()=>onRecognize(mockFile)}>{reading?"Читаю":"Повторить"}</Text>;
}}));
jest.mock("../attachments",()=>({materializeAttachment:async()=>"file:///preview.txt",
  savedOriginalRevision:async()=>"fingerprint",applyRecognitionCandidate:jest.fn()}));
let mockOnline=false;
jest.mock("../preferences",()=>({mediaConnections:async()=>{if(!mockOnline)throw new Error("Offline");return {vision:mockVision,speech:mockVision,fileAsrMode:"device"};}}));
jest.mock("../extract",()=>({savedPhotoConnection:async()=>mockOnline?mockVision:null,extractMedia:(...args:unknown[])=>mockUpload(...args),savedReadingMode:async()=>"text",readSavedMedia:async()=>({text:"Поезд 145"})}));

test("X013: reading finishes while the note is open, retry stays offline and needs separate acceptance",async()=>{
  let finish!:(n:unknown)=>void;
  (pendingAttachmentText as jest.Mock).mockReturnValue({profile:"guest",id:"n",version:1,done:new Promise(resolve=>{finish=resolve;})});
  const screen=render(<MemoryNoteScreen/>);
  expect(await screen.findByText("Читаю")).toBeTruthy();
  await act(async()=>finish(undefined));
  fireEvent.press(await screen.findByText("Повторить"));
  fireEvent.press(await screen.findByText("Распознать"));
  expect(await screen.findByText("Поезд 145")).toBeTruthy();
  expect(applyRecognitionCandidate).not.toHaveBeenCalled();
  (applyRecognitionCandidate as jest.Mock).mockResolvedValue({...mockNote,record_version:2,payload:{...mockNote.payload,extracted_text:"Поезд 145"}});
  fireEvent.press(screen.getByLabelText("Применить новый текст"));
  expect(await screen.findByTestId("note-extracted-summary")).toBeTruthy();
  expect(applyRecognitionCandidate).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
    attachment:mockFile,expectedSourceVersion:"fingerprint",text:"Поезд 145"}));
});


test("X013: local result appears in the open card without saving it again",async()=>{
  let finish!:(n:unknown)=>void;
  (pendingAttachmentText as jest.Mock).mockReturnValue({profile:"guest",id:"n",version:1,done:new Promise(resolve=>{finish=resolve;})});
  const screen=render(<MemoryNoteScreen/>);
  expect(await screen.findByText("Читаю")).toBeTruthy();
  await act(async()=>finish({...mockNote,record_version:2,payload:{...mockNote.payload,extracted_text:"Номер брони 708"}}));
  expect(await screen.findByText("Номер брони 708")).toBeTruthy();
  expect(screen.queryByText("Читаю")).toBeNull();
});

test("a range from a chat opens at the checked version and never substitutes another passage",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,range:{startChar:1,endChar:4}};
  try {
    mockCurrent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const current=render(<MemoryNoteScreen/>);
    expect(await current.findByText("Фрагмент из ответа · тпу")).toBeTruthy();
    current.unmount();
    const revoked=render(<MemoryNoteScreen/>);
    expect(await revoked.findByText("Фрагмент изменился или больше недоступен.")).toBeTruthy();
    expect(revoked.queryByText("Фрагмент из ответа · тпу")).toBeNull();
    expect(revoked.queryByTestId("note-edit-action")).toBeNull();
    expect(revoked.queryByLabelText("Меню записи")).toBeNull();
    expect(revoked.queryByText(/Отпуск|Бронь/)).toBeNull();
  } finally {delete mockParams.eventSource;}
});

test.each(["version","owner","event","permission","range","lock"])("D04: %s invalidates the source before rendering note actions",async failure=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:failure==="version"?2:1,event:{
    id:"o",version:1,field:"text",startChar:0,endChar:failure==="range"?99:13}};
  mockObservation.mockResolvedValue({id:"o",entity_id:failure==="owner"?"other":"n",
    record_version:failure==="event"?2:1,occurred_at:"2026-03-01",payload:{text:"Петуния 5 мая"}});
  mockCurrent.mockResolvedValue(failure!=="permission");
  mockUnlocked.mockReturnValue(failure!=="lock");
  try {
    const ui=render(<MemoryNoteScreen/>);
    expect(await ui.findByText("Событие изменилось или больше недоступно.")).toBeTruthy();
    expect(ui.queryByTestId("note-edit-action")).toBeNull();
    expect(ui.queryByText(/Петуния|Отпуск|Бронь/)).toBeNull();
  } finally {delete mockParams.eventSource;mockUnlocked.mockReturnValue(true);}
});

test.each([true,false])("D04: event access must remain uninterrupted up to rendering (%s)",async interrupted=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,event:{id:"o",version:1,field:"text",startChar:0,endChar:13}};
  mockObservation.mockResolvedValue({id:"o",entity_id:"n",record_version:1,occurred_at:"2026-03-01",
    payload:{text:"Петуния 5 мая. Другая фраза"}});
  let allow!:(v:boolean)=>void;
  const gate=new Promise<boolean>(resolve=>{allow=resolve;});
  mockCurrent.mockClear().mockReturnValueOnce(gate);
  try {
    const ui=render(<MemoryNoteScreen/>);
    await waitFor(()=>expect(mockCurrent).toHaveBeenCalledWith([mockParams.eventSource]));
    expect(ui.queryByTestId("note-edit-action")).toBeNull();
    if (interrupted) act(()=>{mockSession(false);mockSession(true);});
    await act(async()=>allow(true));
    if(interrupted){
      expect(await ui.findByText("Событие изменилось или больше недоступно.")).toBeTruthy();
      expect(ui.queryByTestId("note-edit-action")).toBeNull();
      expect(ui.queryByText(/Петуния|Бронь|Отпуск/)).toBeNull();
      return;
    }
    expect(await ui.findByText(/Событие.*01\.03\.2026.*Петуния 5 мая/)).toBeTruthy();
    expect(ui.queryByText(/Другая фраза/)).toBeNull();
    expect(ui.getByTestId("note-edit-action")).toBeTruthy();
  } finally {delete mockParams.eventSource;}
});

test.each([true,false])("opening the complete note also requires its exact version and access (%s)",async allowed=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1};
  mockCurrent.mockClear().mockResolvedValueOnce(allowed);
  try {
    const ui=render(<MemoryNoteScreen/>);
    await waitFor(()=>expect(mockCurrent).toHaveBeenCalledWith([{id:"n",version:1}]));
    if(allowed) {
      expect(await ui.findByTestId("note-edit-action")).toBeTruthy();
      expect(ui.queryByText(/Событие из ответа ИИ|Событие изменилось/)).toBeNull();
    } else {
      expect(await ui.findByText("Запись изменилась или больше недоступна.")).toBeTruthy();
      expect(ui.queryByTestId("note-edit-action")).toBeNull();
      expect(ui.queryByText(/Отпуск|Бронь/)).toBeNull();
    }
  } finally {delete mockParams.eventSource;}
});

test.each(["page","time","unknown","revision","different","short","failure"])(
  "a link into an extraction only opens its original representation (%s)",async mode=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  const segment={attachmentId:"a",extractionId:"r",segmentId:"s",sourceVersion:"d".repeat(64)};
  mockParams.eventSource={id:"n",version:1,segment,range:{startChar:1,endChar:4}};
  const location=mode==="time"?{kind:"time",startMs:1500,endMs:2600}:mode==="unknown"?{kind:"unknown"}:{kind:"page",page:5};
  mockSegment.mockReset();
  if(mode==="failure")mockSegment.mockRejectedValue(new Error("private filename"));
  else mockSegment.mockResolvedValue({
    recordId:"n",recordVersion:1,...segment,offset:1,content:mode==="short"?"Э":"ЭЮЯ",totalChars:4,hasMore:false,
    location,sourceCheck:"part_manifest_revision",locationConfidence:"producer_reported",
    ...(mode==="revision"?{sourceVersion:"b".repeat(64)}:mode==="different"?{extractionId:"new"}:{}),
  });
  try {
    const ui=render(<MemoryNoteScreen/>);
    if(["page","time","unknown"].includes(mode)) {
      expect(await ui.findByText(/Фрагмент из ответа · .*ЭЮЯ/)).toBeTruthy();
      if(mode==="page")expect(ui.getByText(/Страница 5 по данным обработки/)).toBeTruthy();
      if(mode==="time")expect(ui.getByText(/1\.5–2\.6 с по данным обработки/)).toBeTruthy();
      if(mode==="unknown")expect(ui.queryByText(/по данным обработки/)).toBeNull();
    } else {
      expect(await ui.findByText("Фрагмент изменился или больше недоступен.")).toBeTruthy();
      expect(ui.queryByTestId("note-edit-action")).toBeNull();
      expect(ui.queryByText(/ЭЮЯ|private filename|Бронь|Отпуск/)).toBeNull();
    }
    expect(mockSegment).toHaveBeenCalledWith("guest","n",1,"a","r","s",1,3);
    expect(ui.queryByText(/Фрагмент из ответа · тпу/)).toBeNull();
  } finally {delete mockParams.eventSource;}
});

test.each(["title","body"])("R1: manual %s edit does not normalize other fields or replace private metadata",async field=>{
  const original=mockNote.payload;
  const full={...original,body:"  Строка  \n",extracted_text:"  МАРКЕР  \n",type:"custom",extra:{v:1}};
  mockNote.payload=full;
  mockParams.edit=true;
  mockUnlocked.mockReturnValue(true);
  mockRevise.mockReset().mockResolvedValue({...mockNote,record_version:2});
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  const screen=render(<MemoryNoteScreen/>);
  try{
    fireEvent.changeText(await screen.findByTestId("note-"+field+"-input"),"Правка");
    fireEvent.press(screen.getByTestId("note-save-button"));
    await waitFor(()=>expect(mockRevise).toHaveBeenCalledTimes(1));
    const [id,version,payload,,collection,allow,files,metadata,guard]=mockRevise.mock.calls[0];
    expect([id,version,collection,allow,files,metadata]).toEqual(["n",1,"c",false,undefined,undefined]);
    expect(payload).toEqual({...full,[field]:"Правка"});
    expect(guard.active()).toBe(true);
    act(()=>mockSession(false));
    expect(guard.active()).toBe(false);
  }finally{screen.unmount();delete mockParams.edit;mockNote.payload=original;}
});

test("trash from a cited range offers undo without reopening the stale source",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,range:{startChar:1,endChar:4}};
  mockCurrent.mockReset().mockResolvedValueOnce(true).mockResolvedValue(false);
  mockChange.mockReset().mockResolvedValue("notes:trash:one");
  mockUndo.mockReset().mockResolvedValue(undefined);
  mockBack.mockClear();
  try {
    const screen=render(<MemoryNoteScreen/>);
    await screen.findByText("Фрагмент из ответа · тпу");
    fireEvent.press(screen.getByLabelText("Меню записи"));
    fireEvent.press(screen.getByLabelText("Убрать открытую запись в корзину"));
    expect(mockChange).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText("Переместить 1 запись в корзину"));
    const undo=await screen.findByLabelText("Восстановить запись из корзины");
    expect(mockChange).toHaveBeenCalledWith("trash",[{id:"n",record_version:1}]);
    expect(mockCurrent).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Фрагмент|Отпуск|Бронь|Не сохранено/)).toBeNull();
    expect(screen.queryByLabelText("Меню записи")).toBeNull();
    expect(screen.queryByTestId("note-edit-action")).toBeNull();
    fireEvent.press(undo);
    await waitFor(()=>expect(mockBack).toHaveBeenCalled());
    expect(mockUndo).toHaveBeenCalledWith("notes:trash:one");
    expect(mockChange).toHaveBeenCalledTimes(1);
  } finally {delete mockParams.eventSource;}
});

test("lock cancels the confirmation and a stale version never offers undo",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockChange.mockReset().mockRejectedValueOnce(new MemoryConflictError("stale_memory_version"));
  mockUndo.mockClear();
  const screen=render(<MemoryNoteScreen/>);
  const offer=async()=>{
    fireEvent.press(await screen.findByLabelText("Меню записи"));
    fireEvent.press(screen.getByLabelText("Убрать открытую запись в корзину"));
  };
  await offer();
  act(()=>{mockSession(false);mockSession(true);});
  expect(screen.queryByLabelText("Переместить 1 запись в корзину")).toBeNull();
  expect(mockChange).not.toHaveBeenCalled();
  await offer();
  fireEvent.press(screen.getByLabelText("Переместить 1 запись в корзину"));
  await screen.findByText(/Запись изменилась/);
  expect(screen.queryByLabelText("Восстановить запись из корзины")).toBeNull();
  expect(mockUndo).not.toHaveBeenCalled();
});

test("with prompts off a repeated reading starts at once, replacing the text still needs acceptance",async()=>{
  mockAsk=false;
  (applyRecognitionCandidate as jest.Mock).mockClear();
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  try {
    const screen=render(<MemoryNoteScreen/>);
    fireEvent.press(await screen.findByText("Повторить"));
    expect(await screen.findByText("Поезд 145")).toBeTruthy();
    expect(screen.queryByText("Распознать")).toBeNull();
    expect(applyRecognitionCandidate).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Применить новый текст")).toBeTruthy();
  } finally {mockAsk=true;}
});

test.each(["open","closed"])("a repeated photo reading asks before using the chosen model, %s note",async access=>{
  const note={...mockNote},file={...mockFile};
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  Object.assign(mockFile,{name:"чек.jpg",mime:"image/jpeg"});
  mockOnline=true;
  if(access==="open"){mockNote.sensitivity="standard";mockSection="standard";}
  try {
    const screen=render(<MemoryNoteScreen/>);
    fireEvent.press(await screen.findByText("Повторить"));
    const confirm=await screen.findByText("Распознать");
    expect(mockUpload).not.toHaveBeenCalled();
    if(access==="open")expect(screen.getByText(/будет передан провайдеру.*deepseek-flash/)).toBeTruthy();
    else expect(screen.getByText(/Файл останется на телефоне/)).toBeTruthy();
    fireEvent.press(confirm);
    expect(await screen.findByText(access==="open"?"Итого 1 240 ₽":"Поезд 145")).toBeTruthy();
    expect(mockUpload).toHaveBeenCalledTimes(access==="open"?1:0);
    if(access==="open")expect(mockUpload.mock.calls[0][8]).toBe("document-text");
  } finally {Object.assign(mockNote,note);Object.assign(mockFile,file);mockSection="sensitive";mockOnline=false;mockUpload.mockClear();}
});
