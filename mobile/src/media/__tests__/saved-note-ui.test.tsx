import React from "react";
import {act,fireEvent,render,waitFor} from "@testing-library/react-native";
import {MemoryConflictError} from "../../local-memory/types";
import {MemoryNoteScreen} from "../../screens/MemoryNoteScreen";
import {applyRecognitionCandidate,removeNoteAttachment} from "../attachments";
import {pendingAttachmentText} from "../saved-text";

const mockNote={id:"n",record_version:1,record_status:"active",collection_id:"c",domain:"notes",
  title:"Бронь",kind:"note",sensitivity:"sensitive",payload:{body:"Отпуск",source_file:"бронь.txt",source_unread_files:[0]}};
const mockRevise=jest.fn();
const mockChange=jest.fn(),mockUndo=jest.fn(),mockBack=jest.fn();
const mockParams:{entityId:string;eventSource?:import("../../local-memory/types").NoteSource}={entityId:"n"};
const mockCurrent=jest.fn();
let mockRevisions:unknown[]=[];
const mockSegment=jest.fn();
jest.mock("../../local-memory/source-retrieval",()=>({
  ...jest.requireActual("../../local-memory/source-retrieval"),
  readLocalApprovedSourceSegment:(...args:unknown[])=>mockSegment(...args),
}));
const mockUnlocked=jest.fn(()=>true);
let mockSession:(unlocked:boolean)=>void;
const mockFile={id:"a",entity_id:"n",name:"бронь.txt",mime:"text/plain"};
jest.mock("@react-navigation/native",()=>({useNavigation:()=>({goBack:mockBack}),useRoute:()=>({params:mockParams}),usePreventRemove:jest.fn()}));
jest.mock("@react-navigation/elements",()=>({useHeaderHeight:()=>56}));
jest.mock("react-native-safe-area-context",()=>({useSafeAreaInsets:()=>({bottom:16})}));
let mockSection="sensitive",mockAvailable=false,mockAiDraft:unknown;
// The stand-in asks permission exactly like the real reader does.
const mockRead=jest.fn(async(_profile:string,_file:unknown,_signal:AbortSignal,maySend:()=>Promise<boolean>)=>
  await maySend() ? {text:"Итого 1 240 ₽",producer:"service:api.deepseek.com"} : {text:"Поезд 145",producer:"android-tesseract-5-rus"});
jest.mock("../../profile/ProfileContext",()=>({useProfile:()=>"guest"}));
jest.mock("../../direct-agent/ChatContext",()=>{const store={}; return {useDirectChat:()=>({store})};});
jest.mock("../../local-memory/repository",()=>({localMemoryRepository:async()=>({
  changeNotes:mockChange,undoNotes:mockUndo,
  reviseEntity:mockRevise,noteSourcesCurrent:mockCurrent,revisions:async()=>mockRevisions,entity:async()=>mockNote,listCollections:async()=>[{id:"c",sensitivity:mockSection}],aliases:async()=>[],indexTerms:async()=>[]})}));
jest.mock("../../local-memory/storage",()=>({onLocalMemorySessionChange:(fn:(unlocked:boolean)=>void)=>{mockSession=fn;return ()=>{};},localMemorySessionUnlocked:()=>mockUnlocked()}));
jest.mock("../../local-memory/sections",()=>({...jest.requireActual("../../local-memory/sections"),ensureSections:async()=>[{id:"c",slug:"notes",name:"Заметки",sensitivity:mockSection}]}));
jest.mock("../../components/BottomSheet",()=>({BottomSheet:({visible,children}:any)=>visible?children:null}));
jest.mock("../../components/NoteAiEditor",()=>({NoteAiEditor:({draft,onApply,onClose}:any)=>{
  const {Text}=require("react-native");
  mockAiDraft=draft;
  return <Text onPress={()=>{onApply({title:"Новый заголовок",body:"Правка модели"});onClose();}}>Применить правку</Text>;
}}));
jest.mock("../../components/VoiceInput",()=>({VoiceInput:()=>null}));
jest.mock("../../direct-agent/enrich-runner",()=>({scheduleIndexTerms:jest.fn(),indexTermsAvailable:async()=>mockAvailable}));
jest.mock("../vector-runner",()=>({scheduleVectors:jest.fn()}));
jest.mock("../saved-text",()=>({pendingAttachmentText:jest.fn()}));
jest.mock("../AppendNoteAttachments",()=>({AppendNoteAttachments:()=>null}));
jest.mock("../AttachmentView",()=>({AttachmentView:({reading,onRecognize,onRemove,children}:any)=>{
  const {Text}=require("react-native");
  return <><Text onPress={()=>onRecognize(mockFile)}>{reading?"Читаю":"Повторить"}</Text>{onRemove?<Text onPress={()=>onRemove(mockFile,[mockFile])}>Удалить бронь</Text>:null}{children}</>;
}}));
jest.mock("../attachments",()=>({materializeAttachment:async()=>"file:///preview.txt",
  savedOriginalRevision:async()=>"fingerprint",applyRecognitionCandidate:jest.fn(),removeNoteAttachment:jest.fn()}));
jest.mock("../extract",()=>({readFile:(...args:Parameters<typeof mockRead>)=>mockRead(...args)}));

test("X013: the comparison names the reader and keeping the old text writes nothing",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  const original = {...mockFile};
  Object.assign(mockFile, {name:"recording.m4a", mime:"audio/mp4"});
  try {
    const reading = { text:"Новый вариант", producer:"local-tinyasr" };
    mockRead.mockResolvedValueOnce(reading);
    const screen=render(<MemoryNoteScreen/>);
    fireEvent.press(await screen.findByText("Повторить"));
    expect(await screen.findByText("Прочитано на телефоне, TinyASR")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Оставить текущий текст"));
    expect(screen.queryByText("Прочитано на телефоне, TinyASR")).toBeNull();
    expect(applyRecognitionCandidate).not.toHaveBeenCalled();
    expect(mockRevise).not.toHaveBeenCalled();
    mockRead.mockResolvedValueOnce({ text:"Повтор удался", producer:"mlkit-genai-speech" });
    fireEvent.press(screen.getByText("Повторить"));
    expect(await screen.findByText("Прочитано на телефоне, Google")).toBeTruthy();
    expect(screen.queryByText("Прочитано на телефоне, TinyASR")).toBeNull();
  } finally { Object.assign(mockFile, original); }
});

test("X013: reading finishes while the note is open, a private note is read by the phone and needs separate acceptance",async()=>{
  let finish!:(n:unknown)=>void;
  (pendingAttachmentText as jest.Mock).mockReturnValue({profile:"guest",id:"n",version:1,done:new Promise(resolve=>{finish=resolve;})});
  const screen=render(<MemoryNoteScreen/>);
  expect(await screen.findByText("Читаю")).toBeTruthy();
  await act(async()=>finish(undefined));
  fireEvent.press(await screen.findByText("Повторить"));
  expect(await screen.findByText("Поезд 145")).toBeTruthy();
  expect(applyRecognitionCandidate).not.toHaveBeenCalled();
  (applyRecognitionCandidate as jest.Mock).mockResolvedValue({...mockNote,record_version:2,payload:{...mockNote.payload,extracted_text:"Поезд 145"}});
  fireEvent.press(screen.getByLabelText("Применить новый текст"));
  expect(await screen.findByTestId("note-extracted-toggle")).toBeTruthy();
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
    expect(revoked.queryByTestId("note-text")).toBeNull();
    expect(revoked.queryByText(/Отпуск|Бронь/)).toBeNull();
  } finally {delete mockParams.eventSource;}
});

test.each(["permission","range","lock"])("D04: %s invalidates the source before rendering note actions",async failure=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,range:{startChar:1,endChar:failure==="range"?99:4}};
  mockCurrent.mockResolvedValue(failure!=="permission");
  mockUnlocked.mockReturnValue(failure!=="lock");
  try {
    const ui=render(<MemoryNoteScreen/>);
    expect(await ui.findByText("Фрагмент изменился или больше недоступен.")).toBeTruthy();
    expect(ui.queryByTestId("note-text")).toBeNull();
    expect(ui.queryByText(/Отпуск|Бронь/)).toBeNull();
  } finally {delete mockParams.eventSource;mockUnlocked.mockReturnValue(true);}
});

test.each([true,false])("D04: source access must remain uninterrupted up to rendering (%s)",async interrupted=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,range:{startChar:1,endChar:4}};
  let allow!:(v:boolean)=>void;
  const gate=new Promise<boolean>(resolve=>{allow=resolve;});
  mockCurrent.mockClear().mockReturnValueOnce(gate);
  try {
    const ui=render(<MemoryNoteScreen/>);
    await waitFor(()=>expect(mockCurrent).toHaveBeenCalledWith([mockParams.eventSource]));
    expect(ui.queryByTestId("note-text")).toBeNull();
    if (interrupted) act(()=>{mockSession(false);mockSession(true);});
    await act(async()=>allow(true));
    if(interrupted){
      expect(await ui.findByText("Фрагмент изменился или больше недоступен.")).toBeTruthy();
      expect(ui.queryByTestId("note-text")).toBeNull();
      expect(ui.queryByText(/Бронь|Отпуск/)).toBeNull();
      return;
    }
    expect(await ui.findByText("Фрагмент из ответа · тпу")).toBeTruthy();
    expect(ui.getByTestId("note-text")).toBeTruthy();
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
      expect(await ui.findByTestId("note-text")).toBeTruthy();
      expect(ui.queryByText(/Событие из ответа ИИ|Событие изменилось/)).toBeNull();
    } else {
      expect(await ui.findByText("Запись изменилась или больше недоступна.")).toBeTruthy();
      expect(ui.queryByTestId("note-text")).toBeNull();
      expect(ui.queryByText(/Отпуск|Бронь/)).toBeNull();
    }
  } finally {delete mockParams.eventSource;}
});

const CHANGED="Запись изменилась после этого ответа. Показан её текущий текст.";
test.each([
  {name:"whole note",range:undefined,before:"Поездка",notice:true},
  {name:"passage",range:{startChar:1,endChar:4},before:"Поездка",notice:true},
  {name:"passage, only the search hints changed",range:{startChar:1,endChar:4},before:"Отпуск",notice:false},
])("a link to a note edited after the answer opens the current note: $name",async({range,before,notice})=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,...(range?{range}:{})};
  mockNote.record_version=3;
  mockRevisions=[{version:2,before_state:{...mockNote,record_version:1,payload:{...mockNote.payload,body:before}}},{version:3}];
  mockCurrent.mockReset().mockResolvedValue(true);
  try {
    const ui=render(<MemoryNoteScreen/>);
    expect(await ui.findByTestId("note-text")).toBeTruthy();
    expect(Boolean(ui.queryByText(CHANGED))).toBe(notice);
    // The old coordinates never point into another text.
    expect(Boolean(ui.queryByText("Фрагмент из ответа · тпу"))).toBe(!notice);
    expect(ui.queryByText(/изменил.. или больше недоступ/)).toBeNull();
    ui.unmount();
    // Access is still checked, now at the version being opened.
    mockCurrent.mockReset().mockResolvedValue(false);
    const denied=render(<MemoryNoteScreen/>);
    expect(await denied.findByText(/больше недоступ/)).toBeTruthy();
    expect(denied.queryByTestId("note-text")).toBeNull();
    expect(mockCurrent).toHaveBeenLastCalledWith([expect.objectContaining({id:"n",version:3})]);
  } finally {delete mockParams.eventSource;mockNote.record_version=1;mockRevisions=[];}
});

test("a link into a file read again opens the note without the old passage",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  mockParams.eventSource={id:"n",version:1,range:{startChar:1,endChar:4},
    segment:{attachmentId:"a",extractionId:"r",segmentId:"s",sourceVersion:"d".repeat(64)}};
  mockNote.record_version=2;
  mockCurrent.mockReset().mockResolvedValue(true);
  mockSegment.mockReset().mockRejectedValue(new Error("gone"));
  try {
    const ui=render(<MemoryNoteScreen/>);
    expect(await ui.findByText(CHANGED)).toBeTruthy();
    expect(mockSegment).toHaveBeenCalledWith("guest","n",2,"a","r","s",1,3);
  } finally {delete mockParams.eventSource;mockNote.record_version=1;}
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
      expect(ui.queryByTestId("note-text")).toBeNull();
      expect(ui.queryByText(/ЭЮЯ|private filename|Бронь|Отпуск/)).toBeNull();
    }
    expect(mockSegment).toHaveBeenCalledWith("guest","n",1,"a","r","s",1,3);
    expect(ui.queryByText(/Фрагмент из ответа · тпу/)).toBeNull();
  } finally {delete mockParams.eventSource;}
});

const openNote=async(note:object,section="standard")=>{
  const original={...mockNote};
  Object.assign(mockNote,{sensitivity:"inherit"},note); mockSection=section;
  mockUnlocked.mockReturnValue(true);
  mockRevise.mockReset().mockResolvedValue({...mockNote,record_version:2});
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  const screen=render(<MemoryNoteScreen/>);
  await screen.findByTestId("note-text");
  return {screen,save:async()=>{
    fireEvent.press(screen.getByTestId("note-save-button"));
    await waitFor(()=>expect(mockRevise).toHaveBeenCalledTimes(1));
    return mockRevise.mock.calls[0];
  },close:()=>{screen.unmount();Object.assign(mockNote,original);mockSection="sensitive";mockAvailable=false;}};
};

test("one card: a tap on the text edits it, nothing about the memory structure is shown, saving appears with a change",async()=>{
  const {screen,close}=await openNote({});
  try{
    expect(screen.queryByTestId("note-body-input")).toBeNull();
    expect(screen.queryByTestId("note-save-button")).toBeNull();
    expect(screen.queryByLabelText(/заголов|названи|раздел|тип записи|связ|истори|меню/i)).toBeNull();
    expect(screen.queryByText(/Раздел|Тип|Связ|История|Имена|Слова для поиска|Дата события/)).toBeNull();
    fireEvent.press(screen.getByTestId("note-text"));
    const input=screen.getByTestId("note-body-input");
    expect(screen.queryByTestId("note-save-button")).toBeNull();
    fireEvent.changeText(input,"Правка");
    expect(screen.getByTestId("note-save-button")).toBeTruthy();
    fireEvent.changeText(input,"Бронь\nОтпуск");
    expect(screen.queryByTestId("note-save-button")).toBeNull();
  }finally{close();}
});

test("R1: a manual edit changes only the text and never replaces private metadata",async()=>{
  const full={...mockNote.payload,body:"  Строка  \n",extracted_text:"  МАРКЕР  \n",type:"custom",extra:{v:1}};
  const {screen,save,close}=await openNote({sensitivity:"sensitive",payload:full},"sensitive");
  try{
    fireEvent.press(screen.getByTestId("note-text"));
    // Nothing keeps the old title of a private note up to date, so it is the first line.
    expect(screen.getByTestId("note-body-input").props.value).toBe("Бронь\n  Строка  \n");
    fireEvent.changeText(screen.getByTestId("note-body-input"),"Бронь\nПравка");
    const [id,version,payload,,collection,allow,files,guard]=await save();
    expect([id,version,collection,allow,files]).toEqual(["n",1,"c",undefined,undefined]);
    expect(payload).toEqual({...full,body:"Бронь\nПравка"});
    expect(guard.active()).toBe(true);
    act(()=>mockSession(false));
    expect(guard.active()).toBe(false);
  }finally{close();}
});

test("where the model runs the old title stays hidden and is only marked for a check",async()=>{
  mockAvailable=true;
  const {screen,save,close}=await openNote({});
  try{
    expect(screen.queryByText(/Бронь/)).toBeNull();
    fireEvent.press(screen.getByTestId("note-text"));
    fireEvent.changeText(screen.getByTestId("note-body-input"),"Отпуск в июне");
    expect((await save())[2]).toEqual({...mockNote.payload,body:"Отпуск в июне",title_check:true});
  }finally{close();}
});

test("an AI edit brings its own title, so no check is asked; undo returns the old text",async()=>{
  mockAvailable=true;
  const {screen,save,close}=await openNote({});
  const improve=()=>{
    fireEvent.press(screen.getByTestId("note-ai-edit-action"));
    fireEvent.press(screen.getByText("Применить правку"));
  };
  try{
    improve();
    expect(mockAiDraft).toEqual({title:"Бронь",body:"Отпуск"});
    fireEvent.press(screen.getByLabelText("Вернуть текст до правки ИИ"));
    expect(screen.queryByTestId("note-save-button")).toBeNull();
    improve();
    expect((await save())[2]).toEqual({...mockNote.payload,title:"Новый заголовок",body:"Правка модели"});
  }finally{close();}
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
    fireEvent.press(screen.getByLabelText("Убрать открытую запись в корзину"));
    expect(mockChange).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText("Переместить 1 запись в корзину"));
    const undo=await screen.findByLabelText("Восстановить запись из корзины");
    expect(mockChange).toHaveBeenCalledWith("trash",[{id:"n",record_version:1}]);
    expect(mockCurrent).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Фрагмент|Отпуск|Бронь|Не сохранено/)).toBeNull();
    expect(screen.queryByTestId("note-text")).toBeNull();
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
    fireEvent.press(await screen.findByLabelText("Убрать открытую запись в корзину"));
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

test.each(["open","private note","private section"])("a repeated reading follows the one setting and the note's access: %s",async access=>{
  const note={...mockNote};
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  (applyRecognitionCandidate as jest.Mock).mockClear();
  mockNote.sensitivity=access==="private note"?"sensitive":"standard";
  mockSection=access==="private section"?"sensitive":"standard";
  try {
    const screen=render(<MemoryNoteScreen/>);
    fireEvent.press(await screen.findByText("Повторить"));
    expect(await screen.findByText(access==="open"?"Итого 1 240 ₽":"Поезд 145")).toBeTruthy();
    expect(applyRecognitionCandidate).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Применить новый текст")).toBeTruthy();
  } finally {Object.assign(mockNote,note);mockSection="sensitive";}
});

test("a file is deleted only after the confirmation, the card shows the note without it",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  (removeNoteAttachment as jest.Mock).mockReset().mockResolvedValue({...mockNote,record_version:2,payload:{body:"Отпуск"}});
  mockChange.mockReset();
  const screen=render(<MemoryNoteScreen/>);
  fireEvent.press(await screen.findByText("Удалить бронь"));
  fireEvent.press(screen.getByLabelText("Отмена"));
  expect(removeNoteAttachment).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText("Удалить бронь"));
  fireEvent.press(screen.getByLabelText("Удалить файл"));
  await waitFor(()=>expect(removeNoteAttachment).toHaveBeenCalledWith("guest","n",1,"a"));
  expect(await screen.findByText(/Отпуск/)).toBeTruthy();
  expect(screen.queryByText("Не сохранено")).toBeNull();
  expect(mockChange).not.toHaveBeenCalled();
});

test("deleting the only content of a note offers the trash for the whole note",async()=>{
  (pendingAttachmentText as jest.Mock).mockReturnValue(undefined);
  (removeNoteAttachment as jest.Mock).mockReset();
  mockChange.mockReset().mockResolvedValue("notes:trash:one");
  const {title,payload}=mockNote;
  Object.assign(mockNote,{title:"бронь.txt",payload:{body:"",source_file:"бронь.txt"}});
  try {
    const screen=render(<MemoryNoteScreen/>);
    fireEvent.press(await screen.findByText("Удалить бронь"));
    fireEvent.press(screen.getByLabelText("Убрать в корзину"));
    expect(await screen.findByLabelText("Восстановить запись из корзины")).toBeTruthy();
    expect(mockChange).toHaveBeenCalledWith("trash",[{id:"n",record_version:1}]);
    expect(removeNoteAttachment).not.toHaveBeenCalled();
  } finally {Object.assign(mockNote,{title,payload});}
});
