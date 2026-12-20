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

test("expanded headers keep their own horizontal row inside the sticky slot and reflow on resize",()=>{
  const answer="| Материал | Длина | Основание |\n| --- | --- | --- |\n| Длинный материал | 350 м | Оригинал |\n| Резерв | 200 м | Накладная |";
  const ui=render(<ApplicationVisibility.Provider value>
    <MarkdownText text={answer} tables style={{fontSize:15}}/>
  </ApplicationVisibility.Provider>);
  fireEvent.press(ui.getByText("Развернуть таблицу"));
  const grid=ui.getByTestId("table-expanded");
  const layout=(width:number,height:number)=>({nativeEvent:{layout:{width,height}}});
  fireEvent(grid,"layout",layout(360,620));
  const slot=ui.getByTestId("table-header-slot");
  const row=ui.getAllByTestId("table-row-0").at(-1)!;
  // Simulate mounting, then React Native's sticky wrapper taking the direct child style.
  fireEvent(row,"layout",layout(360,48));
  expect(slot.props.style?.flexDirection).toBeUndefined();
  const header=ui.getAllByTestId("table-row-0").at(-1)!;
  // RN's default Jest window has 200% font scaling.
  expect(header.props.style).toMatchObject({flexDirection:"row"});
  expect(header.props.style.width).toBeGreaterThan(360);
  const data=ui.getAllByTestId("table-row-1").at(-1)!;
  expect(data.props.style.width).toBe(header.props.style.width);
  expect(header.children).toHaveLength(3);
  fireEvent(grid,"layout",layout(215,330));
  expect(ui.getByText(/Прокрутите по горизонтали/)).toBeTruthy();
  fireEvent(grid,"layout",layout(720,320));
  expect(ui.queryByText(/Прокрутите по горизонтали/)).toBeNull();
  expect(ui.getAllByTestId("table-row-0").at(-1)?.props.style.width).toBe(720);
  fireEvent.press(ui.getByText("Текст для копирования"));
  const copy=ui.getByText(/Материал\s+Длина\s+Основание/);
  expect(copy.props.selectable).toBe(true);
  expect(copy.props.children).toContain("Накладная");
  fireEvent.press(ui.getByText("Таблица"));
  fireEvent.press(ui.getByText("Закрыть"));
  expect(ui.queryByTestId("table-expanded")).toBeNull();
});
