import React from "react";
import {fireEvent,render} from "@testing-library/react-native";
import {ChatProposalCards} from "../ProposalCard";

jest.mock("../../design/nebula/components", () => {
  const React = require("react");
  const { Pressable, Text } = require("react-native");
  return { NebulaAction: ({ label, onPress, disabled }: any) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}>
      <Text>{label}</Text>
    </Pressable> };
});
jest.mock("../../theme", () => ({ useTheme: () => ({ text: "#fff" }) }));

test("mixed Inbox and move buttons send only the exact rendered object",()=>{
  const move={noteId:"n",expectedVersion:2,title:"Рассада",fromCollectionId:"c",fromName:"Заметки",
    toCollectionId:"g",toName:"Сад",reason:"Наблюдения за растениями",attachmentCount:0,hasSource:false};
  const inbox={conversationId:"chat",label:"Три записи",limit:3};
  const onConfirm=jest.fn(),onDismiss=jest.fn(),onUndo=jest.fn();
  const ui=render(<ChatProposalCards row={{id:"a",role:"assistant",text:"",moveProposal:move,inboxApproval:inbox}}
    onConfirm={onConfirm} onDismiss={onDismiss} onUndo={onUndo} onOpenNote={jest.fn()} busy={false} working={false}/>);
  fireEvent.press(ui.getByText("Подтвердить перенос"));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onConfirm.mock.calls[0][0]).toBe(move);
  fireEvent.press(ui.getAllByText("Отмена")[0]);
  expect(onDismiss.mock.calls[0][0]).toBe(inbox);
  fireEvent.press(ui.getByText("Разрешить разбор"));
  expect(onConfirm.mock.calls[1][0]).toBe(inbox);
  expect(onUndo).not.toHaveBeenCalled();
});

test("R1: show the exact change and source, dismiss, check and undo without move labels",()=>{
  const proposal={title:"Доставка",sources:[{id:"n",version:1}],change:{id:"n",version:1,collectionId:"c",
    original:"юг",replacement:"запад",left:"Склад Б — ",right:".",startChar:10,endChar:12}};
  const receipt={id:"n",version:2,collectionId:"c",undoRevision:"r"};
  const callbacks={onConfirm:jest.fn(),onDismiss:jest.fn(),onOpenNote:jest.fn(),onUndo:jest.fn()};
  const row={id:"a",role:"assistant" as const,text:"",correctionProposals:[proposal]};
  const ui=render(<ChatProposalCards row={row} {...callbacks} busy={false} working={false}/>);
  expect(ui.getByText("Было — Склад Б — «юг».")).toBeTruthy();
  expect(ui.getByText("Станет — Склад Б — «запад».")).toBeTruthy();
  fireEvent.press(ui.getByRole("link",{name:"Открыть запись Доставка"}));
  expect(callbacks.onOpenNote).toHaveBeenCalledWith("n");
  fireEvent.press(ui.getByText("Отмена"));
  expect(callbacks.onDismiss.mock.calls[0][0]).toBe(proposal);
  fireEvent.press(ui.getByText("Исправить"));
  expect(callbacks.onConfirm.mock.calls[0][0]).toBe(proposal);
  ui.rerender(<ChatProposalCards row={row} {...callbacks} busy working/>);
  expect(ui.getByText("Проверяю…")).toBeTruthy();
  ui.rerender(<ChatProposalCards row={{...row,correctionProposals:undefined,correctionReceipts:[receipt]}}
    {...callbacks} busy={false} working={false}/>);
  fireEvent.press(ui.getByText("Отменить правку"));
  expect(callbacks.onUndo.mock.calls[0][0]).toBe(receipt);
});

test("a card shows the photos and names the files that will join the note",()=>{
  const ref={id:"n",version:1,collectionId:"c"},callbacks={onConfirm:jest.fn(),onDismiss:jest.fn(),onOpenNote:jest.fn(),onUndo:jest.fn()};
  const photo={id:"p",name:"браслет.jpg",kind:"image" as const,mime:"image/jpeg",data:"/9j/2Q==",size:4};
  const proposal={title:"Браслет",sources:[],change:{...ref,attach:2},attach:{photos:[1],documents:[1]},
    files:{key:"k",photos:[photo],documents:["чек.pdf"]}};
  const ui=render(<ChatProposalCards row={{id:"a",role:"assistant",text:"",correctionProposals:[proposal]}} {...callbacks} busy={false} working={false}/>);
  expect(ui.getByText("Дополнить запись?")).toBeTruthy();
  expect(ui.getByLabelText("Изображение браслет.jpg")).toBeTruthy();
  expect(ui.getByText("Добавятся файлы: чек.pdf")).toBeTruthy();
  ui.rerender(<ChatProposalCards row={{id:"a",role:"assistant",text:"",correctionReceipts:[{...ref,version:2,undoRevision:"r",files:["x","y"]}]}}
    {...callbacks} busy={false} working={false}/>);
  expect(ui.getByText("Добавлено файлов: 2")).toBeTruthy();
});

test("a correction card shows the old and the new title separately, also when only the title changes",()=>{
  const title={before:"ТО — 12 400 ₽",after:"ТО — 14 200 ₽"};
  const ref={id:"n",version:1,collectionId:"c"};
  const callbacks={onConfirm:jest.fn(),onDismiss:jest.fn(),onOpenNote:jest.fn(),onUndo:jest.fn()};
  const row=(change:object)=>({id:"a",role:"assistant" as const,text:"",
    correctionProposals:[{title:title.before,sources:[{id:"n",version:1}],change:{...ref,title,...change}}]});
  const ui=render(<ChatProposalCards row={row({original:"12 400",replacement:"14 200",left:"",right:" ₽",startChar:0,endChar:6}) as never}
    {...callbacks} busy={false} working={false}/>);
  for(const line of ["Было — «12 400» ₽","Станет — «14 200» ₽","Название было — «ТО — 12 400 ₽»","Название станет — «ТО — 14 200 ₽»"])
    expect(ui.getByText(line)).toBeTruthy();
  ui.rerender(<ChatProposalCards row={row({}) as never} {...callbacks} busy={false} working={false}/>);
  expect(ui.queryByText(/^Было/)).toBeNull();
  expect(ui.getByText("Название станет — «ТО — 14 200 ₽»")).toBeTruthy();
});

test("another name of a person needs one confirmation and shows both names",()=>{
  const onConfirm=jest.fn();
  const row={id:"a",role:"assistant" as const,text:"",correctionProposals:[{title:"Александр",sources:[{id:"p",version:1}],
    change:{id:"p",version:1,collectionId:"c",alias:"Санёк"}}]};
  const ui=render(<ChatProposalCards row={row as never} onConfirm={onConfirm} onDismiss={jest.fn()} onOpenNote={jest.fn()}
    onUndo={jest.fn()} busy={false} working={false}/>);
  expect(ui.getByText("Запомнить имя?")).toBeTruthy();
  expect(ui.getByText("Санёк — это Александр")).toBeTruthy();
  fireEvent.press(ui.getByText("Запомнить"));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test("cards of two notes in one answer are confirmed separately",()=>{
  const onConfirm=jest.fn();
  const card=(id:string,title:string)=>({title,sources:[{id,version:1}],change:{id,version:1,collectionId:"c",
    startChar:0,endChar:3,original:"700",replacement:"900",left:"",right:""}});
  const proposals=[card("a","Склад"),card("b","Расходы")];
  const row={id:"r",role:"assistant" as const,text:"",correctionProposals:proposals};
  const ui=render(<ChatProposalCards row={row} onConfirm={onConfirm} onDismiss={jest.fn()} onOpenNote={jest.fn()}
    onUndo={jest.fn()} busy={false} working={false}/>);
  expect(ui.getByText("Склад")).toBeTruthy();
  fireEvent.press(ui.getAllByText("Исправить")[1]);
  expect(onConfirm).toHaveBeenCalledWith(proposals[1]);
});
