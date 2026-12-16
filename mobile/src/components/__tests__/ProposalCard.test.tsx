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
