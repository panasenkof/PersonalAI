import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { Dimensions } from "react-native";
import { ChatAttachmentList, chatAttachmentRailHeight } from "../ChatAttachmentList";
jest.mock("../../theme",()=>({useTheme:()=>({
  text:"#fff",secondary:"#52dfef",accent:"#a49bff",soft:"#252a4f",panel:"#151b36",
})}));
const testFontScale = Dimensions.get("window").fontScale ?? 1;
const file:any={id:"photo",name:"red-bike-standing-near-tree-park-sunset-time-red-bike-test-long.jpg",
  mime:"image/jpeg",kind:"image",data:"/9j/2Q==",size:4};
test("sent image is a bounded card without a giant empty Android ScrollView",()=>{
  const screen=render(<ChatAttachmentList files={[file]}/>);
  const scroller=screen.getByLabelText("Вложения сообщения");
  expect(scroller.props.style).toEqual(expect.objectContaining({height:chatAttachmentRailHeight([file],false,testFontScale),flexGrow:0,flexShrink:0}));
  expect(screen.getByText("Фотография 1")).toBeTruthy();
  expect(screen.queryByText(file.name)).toBeNull();
  expect(screen.getByLabelText("Изображение "+file.name).props.style.height).toBe(110);
});
test("draft image actions stay accessible and do not stretch the message",()=>{
  const onRemove=jest.fn(),onPreview=jest.fn();
  const screen=render(<ChatAttachmentList files={[file]} onRemove={onRemove}
    onPreview={onPreview}/>);
  expect(screen.getByLabelText("Вложения сообщения").props.style.height).toBe(chatAttachmentRailHeight([file],true,testFontScale));
  fireEvent.press(screen.getByLabelText("Открыть "+file.name));
  expect(onPreview).toHaveBeenCalledWith("photo");
  fireEvent.press(screen.getByLabelText("Убрать вложение "+file.name));
  expect(onRemove).toHaveBeenCalledWith("photo");
});

test("H1: PDF attachment is visibly labeled as extracted text, not an original PDF upload",()=>{
  const pdf:any={id:"pdf",name:"Текст PDF: report.pdf",kind:"text",mime:"text/plain",
    data:"Извлечённые страницы",size:55};
  const screen=render(<ChatAttachmentList files={[pdf]} onRemove={jest.fn()}/>);
  expect(screen.getByText("Текст PDF: report.pdf")).toBeTruthy();
  expect(screen.getByText(/Только текст PDF/)).toBeTruthy();
  expect(screen.getByLabelText("Убрать вложение Текст PDF: report.pdf")).toBeTruthy();
});

test("H3b: a transcript card explains that only text, not original audio, is sent",()=>{
  const audio:any={id:'a1',name:'Транскрипт аудио: lecture.mp3',kind:'text',
    mime:'text/plain',data:'Расшифровка речи из аудиофайла. Текст записи',size:300};
  const screen=render(<ChatAttachmentList files={[audio]} onRemove={jest.fn()}/>);
  expect(screen.getByText(/Текст речи/)).toBeTruthy();
  expect(screen.getByText(/само аудио модель не получит/)).toBeTruthy();
  expect(screen.getByLabelText('Убрать вложение Транскрипт аудио: lecture.mp3')).toBeTruthy();
});

test("draft text attachment has a half-height visual remove button with a large touch area", () => {
  const note:any={id:"text-1",name:"note.txt",kind:"text",mime:"text/plain",data:"hello",size:5};
  const remove=jest.fn();
  const screen=render(<ChatAttachmentList files={[note]} onRemove={remove}/>);
  expect(screen.getByLabelText("Вложения сообщения").props.style.height).toBe(chatAttachmentRailHeight([note],true,testFontScale));
  const action=screen.getByLabelText("Убрать вложение note.txt");
  const style=typeof action.props.style==="function" ? action.props.style({pressed:false}) : action.props.style;
  expect(style.minHeight).toBe(24);
  expect(action.props.hitSlop).toBe(12);
  expect(style.borderWidth).toBe(1);
  expect(style.backgroundColor).toBeTruthy();
  fireEvent.press(action);
  expect(remove).toHaveBeenCalledWith("text-1");
});

test("a mixed message removes only the chosen attachment", () => {
  const remove=jest.fn();
  const note:any={id:"text-1",name:"note.txt",kind:"text",mime:"text/plain",data:"hello",size:5};
  const screen=render(<ChatAttachmentList files={[file,note]} onRemove={remove}/>);
  expect(screen.getByLabelText("Вложения сообщения").props.style.height).toBe(chatAttachmentRailHeight([file,note],true,testFontScale));
  expect(screen.queryByText("Найти похожие")).toBeNull();
  fireEvent.press(screen.getByLabelText("Убрать вложение "+note.name));
  expect(remove).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith("text-1");
});

test("large Android font reserves space for photo removal without unbounded scroll",()=>{
  const normal=chatAttachmentRailHeight([file],true,1);
  const large=chatAttachmentRailHeight([file],true,1.5);
  const extraLarge=chatAttachmentRailHeight([file],true,2);
  expect(chatAttachmentRailHeight([file],false,1)).toBe(160);
  expect(normal).toBe(192);
  expect(large).toBeGreaterThan(normal);
  expect(extraLarge).toBeGreaterThan(large);
  expect(Number.isFinite(extraLarge)).toBe(true);
  expect(chatAttachmentRailHeight([],true,2)).toBe(0);
});
test("PDF transcript and mixed cards reserve the tallest actual content height",()=>{
  const transcript:any={id:"asr",name:"Транскрипт аудио: lecture.mp3",kind:"text",
    mime:"text/plain",data:"Расшифровка",size:12};
  const textHeight=chatAttachmentRailHeight([transcript],true,1);
  const photoHeight=chatAttachmentRailHeight([file],true,1);
  expect(textHeight).toBe(146); // 48dp preview target, two lines of explanation and removal
  expect(chatAttachmentRailHeight([transcript],true,2)).toBeGreaterThan(textHeight);
  expect(chatAttachmentRailHeight([transcript,file],true,1)).toBe(photoHeight);
  expect(chatAttachmentRailHeight([transcript],true,1.5)).toBeGreaterThan(textHeight);
});
test("two same-named files have distinct visible names, content and actions in the same order",()=>{
  const files=["Первый","Второй"].map((data,i)=>({...file,id:String(i),kind:"text",mime:"text/plain",name:"08.txt",data,size:12}));
  const open=jest.fn();
  const ui=render(<ChatAttachmentList files={files} onPreview={open}/>);
  const content=require("../../direct-agent/chat-attachments").chatContent("",files,"chat");
  files.forEach((f,i)=>{
    const label=(i+1)+" · 08.txt";
    expect(ui.getByText(label)).toBeTruthy();
    fireEvent.press(ui.getByLabelText("Открыть "+label));
    expect(open).toHaveBeenLastCalledWith(f.id);
    expect(content[2*i+1].text).toContain(JSON.stringify({name:label,content:f.data}));
  });
});
