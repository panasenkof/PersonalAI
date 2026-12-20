import React from "react";
import {fireEvent,render} from "@testing-library/react-native";
import {MarkdownText} from "../Markdown";
import {ApplicationVisibility} from "../../security/visibility";

jest.mock("@expo/vector-icons/Feather",()=>() => null);
jest.mock("react-native-safe-area-context",()=>{
  const {View}=require("react-native");
  return {SafeAreaProvider:View,SafeAreaView:View};
});
jest.mock("../../theme",()=>({useTheme:()=>({})}));

test("a completed table expands locally, copies all rows as text and stays behind AppLock",()=>{
  const answer="До\n| Вид | Цена |\n| --- | --- |\n| Билет | 35 € |\nПосле";
  const view=(visible:boolean,tables=true)=><ApplicationVisibility.Provider value={visible}>
    <MarkdownText text={answer} tables={tables}/>
  </ApplicationVisibility.Provider>;
  const ui=render(view(true,false));
  expect(ui.queryByText("Развернуть таблицу")).toBeNull();
  ui.rerender(view(true));
  expect(ui.getByText("До")).toBeTruthy();
  expect(ui.getByText("После")).toBeTruthy();
  fireEvent.press(ui.getByText("Развернуть таблицу"));
  fireEvent.press(ui.getByText("Текст для копирования"));
  expect(ui.getByText(/Вид\s+Цена\s+Билет\s+35 €/).props.selectable).toBe(true);
  ui.rerender(view(false));
  expect(ui.queryByText("Закрыть")).toBeNull();
});
