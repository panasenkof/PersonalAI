import React from "react";
import {fireEvent,render} from "@testing-library/react-native";
import {ChatComposer} from "../../components/chat/ChatComposer";
import {ChatRowView} from "../../components/chat/ChatRowView";
import {themeFor} from "../../theme";
import {defaultDirectPreferences} from "../../direct-agent/settings";

jest.mock("@expo/vector-icons/Feather",()=>() => null);
jest.mock("../../components/VoiceInput",()=>({VoiceInput:()=>null}));

const t=themeFor("dark");
const noop=()=>{};
const attachments=[{id:"file",kind:"text" as const,mime:"text/plain",name:"notes.txt",data:"Итого",size:15}];

test("X016: the composer identifies the recipient of an uncaptioned file before explicit Send",()=>{
  const send=jest.fn();
  const props:React.ComponentProps<typeof ChatComposer>={
    t,ready:true,canSend:true,busy:false,failedFiles:[],question:"",attachments,
    pickingAttachment:false,audioPreparing:false,draftImageSupport:"no-images",
    dictating:false,cameraBusy:false,voiceReset:0,showWhisperImprove:false,
    normalizationBusy:false,normalizationNormalized:false,normalizationAlternate:false,
    onCancelAttachmentPreparation:noop,onPickAttachment:noop,onDismissFailure:noop,
    onSelectImage:noop,onRemoveAttachment:noop,onCancelSelectedPhoto:noop,
    onFindSelectedOnline:noop,onSaveSelectedPhotoNote:noop,
    onPreviewSelectedPhoto:noop,onQuestionChange:noop,onClearQuestion:noop,
    onFocusChange:noop,onCaptureCamera:noop,onVoiceChange:noop,onVoiceError:noop,
    onVoiceSetup:noop,onVoiceBegin:noop,onVoicePhaseChange:noop,onToggleNormalization:noop,
    settings:{...defaultDirectPreferences,model:"test-model",apiKey:"",webSearchKey:""},onSendOrStop:send,
  };
  const ui=render(<ChatComposer {...props}/>);
  expect(ui.getByText(/Подпись необязательна.*test-model/)).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Отправить запрос"));
  expect(send).toHaveBeenCalledTimes(1);
  ui.rerender(<ChatComposer {...props} question="Прочти итог"/>);
  expect(ui.queryByText(/Подпись необязательна/)).toBeNull();
  ui.rerender(<ChatComposer {...props} draftImageSupport="supported"
    attachments={[{id:"i",name:"img.jpg",kind:"image",mime:"image/jpeg",data:"/9j/2Q==",size:4}]}/>);
  expect(ui.getByText(/Фото останутся на телефоне/)).toBeTruthy();
  expect(ui.queryByText(/получит модель/)).toBeNull();
  const dismiss=jest.fn();
  ui.rerender(<ChatComposer {...props} attachments={[]} onDismissPhotoReply={dismiss}/>);
  fireEvent.press(ui.getByText("Убрать фото из уточнения"));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(ui.getByLabelText("Отправить запрос").props.accessibilityState.disabled).toBe(true);
});

test("X016: the user bubble shows the attachment without an empty line or a substitute caption",()=>{
  const props:React.ComponentProps<typeof ChatRowView>={
    t,item:{id:"row",viewKey:"row",role:"user",text:"",attachments},
    profile:"guest",photoResultCount:1,ready:true,busy:false,canSend:true,settings:null,
    onSaveReply:noop,onOpenNote:noop,onRetryRequest:noop,onPhotoAction:noop,
    onConfirmProposal:noop,onDismissProposal:noop,onUndoProposal:noop,onContinueArticles:noop,onOpenSource:noop,
  };
  const ui=render(<ChatRowView {...props}/>);
  expect(ui.getByLabelText("Вложения сообщения")).toBeTruthy();
  expect(ui.getByTestId("chat-message-user").children).toHaveLength(1);
  ui.rerender(<ChatRowView {...props} item={{...props.item,text:"Сравни цены"}}/>);
  expect(ui.getByText("Сравни цены")).toBeTruthy();
  ui.rerender(<ChatRowView {...props} item={{...props.item,attachments:undefined,photoCount:1}}/>);
  expect(ui.getByText("Фото в сообщении: 1")).toBeTruthy();
  expect(ui.getByTestId("chat-message-user").children).toHaveLength(1);
});
