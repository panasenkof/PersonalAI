import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ChatAppearanceSettings } from "../../../components/ChatAppearanceSettings";
import { defaultAppearance } from "../visualMode";
import { readAppearance, writeAppearance } from "../visualPreference";
import { changeAppearance } from "../useChatAppearance";

jest.mock("../visualPreference", () => ({ readAppearance: jest.fn(), writeAppearance: jest.fn() }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("@react-native-community/slider", () => require("react-native").View);

test("retry loads the existing choice, controls hide when irrelevant and quick Back preserves ordered writes", async () => {
  (readAppearance as jest.Mock).mockRejectedValueOnce(new Error()).mockResolvedValue(defaultAppearance);
  const ui = render(<ChatAppearanceSettings />);
  fireEvent.press(await ui.findByText("Повторить"));
  const button = () => ui.getByLabelText("Анимация чата");
  await ui.findByLabelText("Движение фона");
  fireEvent.press(ui.getByLabelText("Движение фона"));
  fireEvent(ui.getByLabelText("Яркость подсветки"), "valueChange", 40);
  fireEvent.press(ui.getByLabelText("Волна"));
  expect(ui.queryByLabelText("Движение фона")).toBeNull();
  fireEvent.press(ui.getByLabelText("Только сверху"));
  expect(ui.queryByLabelText("Яркость подсветки")).toBeNull();
  fireEvent.press(ui.getByLabelText("Сфера"));
  fireEvent.press(button());
  expect(ui.queryByLabelText("Сфера")).toBeNull();
  await waitFor(() => expect(writeAppearance).toHaveBeenLastCalledWith({
    mode: "static", brightness: 40, moving: false, variant: "orb",
  }));
  fireEvent.press(button());
  expect(ui.getByLabelText("Движение фона").props.accessibilityState.checked).toBe(false);
  expect(ui.getByLabelText("Яркость подсветки").props.value).toBe(40);
  await act(async () => { await changeAppearance({ brightness: 60 }); });
  (writeAppearance as jest.Mock).mockRejectedValueOnce(new Error());
  fireEvent.press(button());
  await ui.findByText(/Не удалось сохранить/);
  expect(button().props.accessibilityState.checked).toBe(true);
  let reject!: () => void;
  (writeAppearance as jest.Mock).mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  fireEvent.press(ui.getByLabelText("Волна"));
  fireEvent.press(button());
  ui.unmount();
  reject();
  const back = render(<ChatAppearanceSettings />);
  await waitFor(() => expect(writeAppearance).toHaveBeenLastCalledWith({
    mode: "static", brightness: 60, moving: false, variant: "edge",
  }));
  expect(back.getByLabelText("Анимация чата").props.accessibilityState.checked).toBe(false);
  expect(readAppearance).toHaveBeenCalledTimes(2);
});
