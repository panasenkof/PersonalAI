import React from "react";
import {act,fireEvent,render} from "@testing-library/react-native";
import {MemoryNoteScreen} from "../../screens/MemoryNoteScreen";
import {applyRecognitionCandidate} from "../attachments";
import {pendingAttachmentText} from "../saved-text";

const mockNote={id:"n",record_version:1,record_status:"active",collection_id:"c",domain:"notes",
  title:"Бронь",kind:"note",sensitivity:"sensitive",payload:{body:"Отпуск",source_file:"бронь.txt",source_unread_files:[0]}};
const mockParams:{entityId:string;eventSource?:import("../../local-memory/types").NoteSource}={entityId:"n"};
const mockCurrent=jest.fn();
const mockFile={id:"a",entity_id:"n",name:"бронь.txt",mime:"text/plain"};
jest.mock("@react-navigation/native",()=>({useNavigation:()=>({}),useRoute:()=>({params:mockParams}),usePreventRemove:jest.fn()}));
jest.mock("@react-navigation/elements",()=>({useHeaderHeight:()=>56}));
jest.mock("react-native-safe-area-context",()=>({useSafeAreaInsets:()=>({bottom:16})}));
jest.mock("../../profile/ProfileContext",()=>({useProfile:()=>"guest"}));
jest.mock("../../direct-agent/ChatContext",()=>{const store={}; return {useDirectChat:()=>({store})};});
jest.mock("../../local-memory/repository",()=>({localMemoryRepository:async()=>({
  noteSourcesCurrent:mockCurrent,entity:async()=>mockNote,listCollections:async()=>[{id:"c",sensitivity:"sensitive"}],aliases:async()=>[],indexTerms:async()=>[]})}));
jest.mock("../../local-memory/storage",()=>({onLocalMemorySessionChange:()=>()=>{},localMemorySessionUnlocked:()=>true}));
jest.mock("../../local-memory/sections",()=>({SECTIONS:[],collectionTree:()=>[],ensureSections:async()=>[{id:"c",slug:"notes",name:"Заметки",sensitivity:"sensitive"}]}));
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
jest.mock("../preferences",()=>({mediaConnections:()=>{throw new Error("Offline");}}));
jest.mock("../extract",()=>({savedReadingMode:async()=>"text",readSavedMedia:async()=>({text:"Поезд 145"})}));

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
  } finally {delete mockParams.eventSource;}
});
