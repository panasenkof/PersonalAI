import { testModel } from "../../test-support/connection";
import React from "react";
import {fireEvent,render} from "@testing-library/react-native";
import {Modal} from "react-native";
import {ChatAttachmentPreview} from "../ChatAttachmentList";
import {ChatDraftFooter} from "../../components/chat/ChatListExtras";
import {ChatComposer} from "../../components/chat/ChatComposer";
import {ChatRowView} from "../../components/chat/ChatRowView";
import {themeFor} from "../../theme";

jest.mock("react-native-safe-area-context",()=>({
  SafeAreaProvider:({children}:any)=>children,
  useSafeAreaInsets:()=>({top:24,bottom:48,left:0,right:0}),
}));
jest.mock("../../design/nebula/NebulaHomeArtwork",()=>({NebulaHomeArtwork:()=>null}));
jest.mock("@expo/vector-icons/Feather",()=>() => null);
jest.mock("../../components/VoiceInput",()=>({VoiceInput:()=>null}));

const t=themeFor("dark");
const noop=()=>{};
const attachments=[{id:"file",kind:"text" as const,mime:"text/plain",name:"notes.txt",data:"Итого",size:15}];

test("X016: the composer identifies the recipient of an uncaptioned file before explicit Send",()=>{
  const send=jest.fn(), preview=jest.fn(), remove=jest.fn();
  const props:React.ComponentProps<typeof ChatComposer>={
    t,ready:true,canSend:true,busy:false,failedFiles:[],question:"",attachments,
    pickingAttachment:false,audioPreparing:false,draftPhotos:false,
    dictating:false,cameraBusy:false,voiceReset:0,showTinyASRImprove:false,
    normalizationBusy:false,normalizationNormalized:false,normalizationAlternate:false,
    onCancelAttachmentPreparation:noop,onPickAttachment:noop,onDismissFailure:noop,
    onPreview:preview,onRemoveAttachment:remove,onQuestionChange:noop,onClearQuestion:noop,
    onFocusChange:noop,onCaptureCamera:noop,onVoiceChange:noop,onVoiceError:noop,
    onVoiceSetup:noop,onDownloads:noop,onVoiceBegin:noop,onVoicePhaseChange:noop,onToggleNormalization:noop,
    settings:{...testModel,model:"test-model",apiKey:"",webSearchKey:""},onSendOrStop:send,
  };
  const ui=render(<ChatComposer {...props}/>);
  expect(ui.getByText(/Подпись необязательна.*test-model/)).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Открыть notes.txt"));
  expect(preview).toHaveBeenCalledWith("file");
  expect(send).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Отправить запрос"));
  expect(send).toHaveBeenCalledTimes(1);
  ui.rerender(<ChatComposer {...props} question="Прочти итог"/>);
  expect(ui.queryByText(/Подпись необязательна/)).toBeNull();
  ui.rerender(<ChatComposer {...props} draftPhotos
    attachments={[{id:"i",name:"img.jpg",kind:"image",mime:"image/jpeg",data:"/9j/2Q==",size:4}]}/>);
  expect(ui.getByText(/Фото останутся на телефоне/)).toBeTruthy();
  expect(ui.queryByText(/получит модель/)).toBeNull();
  fireEvent.press(ui.getByLabelText("Открыть img.jpg"));
  expect(preview).toHaveBeenLastCalledWith("i");
  expect(ui.queryByText("Сохранить заметку")).toBeNull();
  fireEvent.press(ui.getByLabelText("Убрать вложение img.jpg"));
  expect(remove).toHaveBeenCalledWith("i");
  expect(send).toHaveBeenCalledTimes(1);
  const dismiss=jest.fn();
  ui.rerender(<ChatComposer {...props} attachments={[]} onDismissPhotos={dismiss}/>);
  fireEvent.press(ui.getByText("Убрать фото из диалога"));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(ui.getByLabelText("Отправить запрос").props.accessibilityState.disabled).toBe(true);
});

test("X016: the user bubble shows the attachment without an empty line or a substitute caption",()=>{
  const props:React.ComponentProps<typeof ChatRowView>={
    t,item:{id:"row",viewKey:"row",role:"user",text:"",attachments},
    profile:"guest",photoResultCount:1,ready:true,busy:false,canSend:true,settings:null,
    onSaveReply:noop,onOpenNote:noop,onRetryRequest:noop,onPhotoAction:noop,
    onConfirmProposal:noop,onDismissProposal:noop,onUndoProposal:noop,onOpenSource:noop,onOpenHistory:noop,
  };
  const ui=render(<ChatRowView {...props}/>);
  expect(ui.getByLabelText("Вложения сообщения")).toBeTruthy();
  expect(ui.getByTestId("chat-message-user").children).toHaveLength(1);
  ui.rerender(<ChatRowView {...props} item={{...props.item,text:"Сравни цены"}}/>);
  expect(ui.getByText("Сравни цены")).toBeTruthy();
  ui.rerender(<ChatRowView {...props} item={{...props.item,attachments:undefined,photoCount:1}}/>);
  expect(ui.getByText("Фото в сообщении: 1")).toBeTruthy();
  expect(ui.getByTestId("chat-message-user").children).toHaveLength(1);
  // The small picture replaces the words about it.
  ui.rerender(<ChatRowView {...props} item={{...props.item,photoCount:1,
    attachments:[{id:"p",kind:"image",name:"img.jpg",mime:"image/jpeg",data:"/9j/2Q==",size:4}]}}/>);
  expect(ui.getByLabelText("Изображение img.jpg")).toBeTruthy();
  expect(ui.queryByText("Фото в сообщении: 1")).toBeNull();
});

test("X016: Android Back and Close only dismiss the attachment preview",()=>{
  const close=jest.fn();
  const ui=render(<ChatAttachmentPreview file={attachments[0]} onClose={close}/>);
  expect(ui.getByText("Итого")).toBeTruthy();
  fireEvent(ui.UNSAFE_getByType(Modal),"requestClose");
  ui.rerender(<ChatAttachmentPreview file={{id:"p",kind:"image",name:"img.jpg",mime:"image/jpeg",data:"/9j/2Q==",size:4}} onClose={close}/>);
  expect(ui.getByLabelText("Просмотр фотографии")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Закрыть панель Вложение"));
  expect(close).toHaveBeenCalledTimes(2);
  ui.rerender(<ChatAttachmentPreview onClose={close}/>);
  expect(ui.queryByLabelText("Закрыть панель Вложение")).toBeNull();
});

test("X016: review prepared copy and extracted text, opt in and block a lost photo without silently saving text",()=>{
  const draft={id:"d",title:"Цена",body:"70 ₽",photos:{count:1,originals:0},textSource:true as const};
  const onApprove=jest.fn(),onDismiss=jest.fn();
  const actions={t,onApprove,onDismiss,onPrivate:noop,onDropPerson:noop,onChange:noop,onEdit:noop};
  const ui=render(<ChatDraftFooter {...actions} drafts={[draft]} photosFor={()=>[
    {id:"p",name:"img.jpg",kind:"image",mime:"image/jpeg",data:"/9j/2Q==",size:4}
  ]}/>);
  expect(ui.getByText(/Копий из чата/)).toBeTruthy();
  expect(ui.getByText(/Сохранится только текст/)).toBeTruthy();
  const savePhoto=()=>ui.getByRole("button",{name:"Сохранить с фото"});
  const saveText=()=>ui.getByRole("button",{name:"Сохранить только текст без файлов"});
  expect(ui.getByText("Новая запись")).toBeTruthy();
  fireEvent.press(savePhoto());
  expect(onApprove).toHaveBeenCalledWith(draft,true,[]);
  ui.rerender(<ChatDraftFooter {...actions} drafts={[draft]} photosFor={()=>[]}/>);
  expect(ui.getByText(/Фото недоступно/)).toBeTruthy();
  fireEvent.press(savePhoto());
  expect(onApprove).toHaveBeenCalledTimes(1);
  fireEvent.press(saveText());
  expect(onApprove).toHaveBeenLastCalledWith(draft,false);
  fireEvent.press(ui.getByLabelText("Отменить сохранение"));
  expect(onDismiss).toHaveBeenCalledWith(draft);
});

test("the owner sees the Disk folder and chooses the right original even with matching names",()=>{
  const draft={id:"d",title:"Отчёт",body:"Новая версия",textSource:true as const};
  const onApprove=jest.fn();
  const ui=render(<ChatDraftFooter t={t} drafts={[draft]} originals={()=>["Архив","Работа"].map(id=>({
    id,name:"Отчёт.pdf",folder:"Яндекс Диск · /"+id+"/"}))}
    photosFor={()=>[]} onApprove={onApprove} onPrivate={noop} onDropPerson={noop} onDismiss={noop} onChange={noop} onEdit={noop}/>);
  expect(ui.getByText("Яндекс Диск · /Работа/")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Сохранить файл Отчёт.pdf, Яндекс Диск · /Архив/"));
  expect(onApprove).not.toHaveBeenCalled();
  fireEvent.press(ui.getByText("Сохранить с файлом"));
  expect(onApprove).toHaveBeenCalledWith(draft,true,["Работа"]);
});

test("the attached files are saved with the text unless the owner unticks them",()=>{
  const draft={id:"d",title:"Отчёт",body:"Новая версия",textSource:true as const};
  const onApprove=jest.fn();
  const card=(ids:string[])=><ChatDraftFooter t={t} drafts={[draft]} originals={()=>ids.map(id=>({id,name:id+".pdf"}))}
    photosFor={()=>[]} onApprove={onApprove} onPrivate={noop} onDropPerson={noop} onDismiss={noop} onChange={noop} onEdit={noop}/>;
  const ui=render(card(["a","b"]));
  fireEvent.press(ui.getByText("Сохранить с файлами"));
  expect(onApprove).toHaveBeenLastCalledWith(draft,true,["a","b"]);
  fireEvent.press(ui.getByLabelText("Сохранить файл a.pdf"));
  fireEvent.press(ui.getByText("Сохранить с файлом"));
  expect(onApprove).toHaveBeenLastCalledWith(draft,true,["b"]);
  fireEvent.press(ui.getByLabelText("Сохранить только текст без файлов"));
  expect(onApprove).toHaveBeenLastCalledWith(draft,false);
  ui.rerender(card([]));
  fireEvent.press(ui.getByText("Сохранить текст"));
  expect(onApprove).toHaveBeenLastCalledWith(draft);
});

test("the model's private mark is shown before saving and the owner has the last word",()=>{
  const draft={id:"d",title:"Анализы",body:"Гемоглобин 140",private:true as const};
  const onPrivate=jest.fn();
  const ui=render(<ChatDraftFooter t={t} drafts={[draft]} photosFor={()=>[]} onApprove={noop} onPrivate={onPrivate} onDropPerson={noop}
    onDismiss={noop} onChange={noop} onEdit={noop}/>);
  const mark=ui.getByRole("switch");
  expect(mark.props.value).toBe(true);
  fireEvent(mark,"valueChange",false);
  expect(onPrivate).toHaveBeenCalledWith("d",false);
});

test("D04: a parent report keeps the passage link and every checked version on navigation",()=>{
  const open=jest.fn();
  const range={startChar:0,endChar:13};
  const props:React.ComponentProps<typeof ChatRowView>={
    t,item:{id:"row",viewKey:"row",role:"assistant",text:"Два основания",
      memory:[{id:"a",title:"Окно",version:3,range,via:"assistant"},
        {id:"b",title:"Полив",version:5,via:"assistant"},
        {id:"c",title:"Капельница",version:7,range:{startChar:1,endChar:4},via:"assistant"}],
      articleReadReport:{kind:"selected_saved_note_reads",selectedCount:1,
        entries:[{id:"n",selectedIndex:0,title:"Рассада",version:3,status:"complete_saved_note_text",verifiedChars:6}]}},
    profile:"guest",photoResultCount:1,ready:true,busy:false,canSend:true,settings:null,
    onSaveReply:noop,onOpenNote:open,onRetryRequest:noop,onPhotoAction:noop,
    onConfirmProposal:noop,onDismissProposal:noop,onUndoProposal:noop,onOpenSource:noop,onOpenHistory:noop,
  };
  const ui=render(<ChatRowView {...props}/>);
  fireEvent.press(ui.getByLabelText("Открыть запись Окно"));
  expect(open).toHaveBeenLastCalledWith("a",undefined,{id:"a",version:3,range});
  fireEvent.press(ui.getByLabelText("Открыть запись Полив"));
  expect(open).toHaveBeenLastCalledWith("b",undefined,{id:"b",version:5});
  fireEvent.press(ui.getByText("Ещё источники (1)"));
  fireEvent.press(ui.getByLabelText("Открыть запись Капельница"));
  expect(open).toHaveBeenLastCalledWith("c",undefined,{id:"c",version:7,range:{startChar:1,endChar:4}});
  fireEvent.press(ui.getByLabelText("Показать проверку прочитанных материалов"));
  fireEvent.press(ui.getByLabelText("Открыть исходную запись 1: Рассада"));
  expect(open).toHaveBeenLastCalledWith("n",undefined,{id:"n",version:3});
});

test("opened attachment ranges keep distinct locators when they share the same parent",()=>{
  const open=jest.fn();
  const links=[0,5].map(startChar=>({id:"n",version:3,via:"assistant" as const,title:"Фрагмент вложения",
    segment:{attachmentId:"a",extractionId:"r",segmentId:"s",sourceVersion:"d".repeat(64)},
    range:{startChar,endChar:startChar+2}}));
  const props:React.ComponentProps<typeof ChatRowView>={
    t,item:{id:"row",viewKey:"row",role:"assistant",text:"Два фрагмента",memory:links},
    profile:"guest",photoResultCount:1,ready:true,busy:false,canSend:true,settings:null,
    onSaveReply:noop,onOpenNote:open,onRetryRequest:noop,onPhotoAction:noop,
    onConfirmProposal:noop,onDismissProposal:noop,onUndoProposal:noop,onOpenSource:noop,onOpenHistory:noop,
  };
  const ui=render(<ChatRowView {...props}/>);
  links.forEach(({id,version,segment,range},index)=>{
    fireEvent.press(ui.getByLabelText("Открыть фрагмент вложения "+(index+1)));
    expect(open).toHaveBeenLastCalledWith(id,undefined,{id,version,segment,range});
  });
});

test("X017: only cited messages open their own originals. Suppress empty groups and duplicate note links",()=>{
  const open=jest.fn();
  const links=["user","assistant"].map((role,i)=>({role:role as "user"|"assistant",conversationId:"chat",
    rowId:"r"+i,version:String(i).repeat(64)}));
  const props:React.ComponentProps<typeof ChatRowView>={
    t,item:{id:"row",viewKey:"row",role:"assistant",text:"Проверено",historySources:links,historyCitations:[2],
      memory:[{id:"n",title:"Окно",version:3,via:"assistant"}],
      articleReadReport:{kind:"cited_note_reads",selectedCount:1,
        entries:[{id:"n",selectedIndex:0,title:"Окно",version:3,status:"complete_saved_note_text",verifiedChars:6}]}},
    profile:"guest",photoResultCount:1,ready:true,busy:false,canSend:true,settings:null,
    onSaveReply:noop,onOpenNote:noop,onRetryRequest:noop,onPhotoAction:noop,
    onConfirmProposal:noop,onDismissProposal:noop,onUndoProposal:noop,onOpenSource:noop,onOpenHistory:open,
  };
  const ui=render(<ChatRowView {...props}/>);
  expect(ui.queryByText("Из памяти")).toBeNull();
  expect(ui.getByText("Источники ответа")).toBeTruthy();
  expect(ui.queryByText("Ваше сообщение · 1")).toBeNull();
  fireEvent.press(ui.getByRole("link",{name:"Открыть источник. Ответ помощника · 2"}));
  expect(open.mock.calls[0][0]).toBe(links[1]);
  ui.rerender(<ChatRowView {...props} item={{...props.item,historyCitations:[]}}/>);
  expect(ui.queryByText("Из прошлых бесед")).toBeNull();
  ui.rerender(<ChatRowView {...props} item={{...props.item,historyCitations:undefined}}/>);
  expect(ui.getByText("Ваше сообщение · 1")).toBeTruthy();
});

test("a guessed name is shown on the draft and can be removed; the title is only the first line of the text",()=>{
  const draft={id:"d",title:"Увлечение",body:"Санёк любит рыбалку",person:"Александр",personAlias:"Санёк"};
  const onDropPerson=jest.fn();
  const card=(changes:object)=><ChatDraftFooter t={t} drafts={[{...draft,...changes}]} photosFor={()=>[]} onApprove={noop}
    onPrivate={noop} onDropPerson={onDropPerson} onDismiss={noop} onChange={noop} onEdit={noop}/>;
  const ui=render(card({}));
  expect(ui.getByText("Санёк любит рыбалку")).toBeTruthy();
  expect(ui.queryByText(/Увлечение/)).toBeNull();
  expect(ui.getByText("Санёк — это Александр")).toBeTruthy();
  fireEvent.press(ui.getByText("Убрать"));
  expect(onDropPerson).toHaveBeenCalledWith("d");
  // A private note gets no link, so it promises none. Nothing keeps its title up to date.
  ui.rerender(card({private:true}));
  expect(ui.queryByText(/это Александр/)).toBeNull();
  expect(ui.getByText("Увлечение\nСанёк любит рыбалку")).toBeTruthy();
});
