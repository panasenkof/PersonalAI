import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { ProfileTextsSettings } from "../ProfileTextsSettings";
import { loadProfileTexts, saveProfileText } from "../../local-memory/profile-texts";

const mockNavigate = jest.fn();
let mockPrevent = false;
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
  usePreventRemove: (prevent: boolean) => { mockPrevent = prevent; },
  useFocusEffect: (cb: () => void) => require("react").useEffect(cb, [cb]),
}));
jest.mock("../../profile/ProfileContext", () => ({ useProfile: () => "p" }));
jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: () => true }));
jest.mock("../NebulaConfirmSheet", () => ({ NebulaConfirmSheet: () => null }));
jest.mock("../../local-memory/profile-texts", () => ({
  cleanProfileText: (text: string) => text.trim(), loadProfileTexts: jest.fn(), saveProfileText: jest.fn(),
}));
const texts = (patch = {}) => [{ key: "about", id: "profile-about", title: "Обо мне", version: 2, text: "Анна", state: "open", ...patch },
  { key: "instructions", id: "profile-instructions", title: "Как мне помогать", version: 0, text: "", state: "empty" }];
beforeEach(() => { jest.clearAllMocks(); (loadProfileTexts as jest.Mock).mockResolvedValue(texts()); });

test("the owner sees the size, saves the shown version and keeps the wording after a conflict", async () => {
  const ui = render(<ProfileTextsSettings />);
  const field = await waitFor(() => ui.getByLabelText("Обо мне"));
  expect(ui.getByText("4 из 2000 знаков")).toBeTruthy();
  expect(ui.queryByLabelText("Сохранить «Обо мне»")).toBeNull();
  fireEvent.changeText(field, "я".repeat(2001));
  expect(ui.getByText(/Сократите текст/)).toBeTruthy();
  expect(ui.getByLabelText("Сохранить «Обо мне»").props.accessibilityState.disabled).toBe(true);
  fireEvent.changeText(field, "Анна, Тверь");
  expect(mockPrevent).toBe(true);
  (saveProfileText as jest.Mock).mockRejectedValueOnce(new Error("stale_memory_version"));
  fireEvent.press(ui.getByLabelText("Сохранить «Обо мне»"));
  await waitFor(() => ui.getByText(/уже изменился в другом месте/));
  expect(saveProfileText).toHaveBeenCalledWith("p", "profile-about", 2, "Анна, Тверь");
  (loadProfileTexts as jest.Mock).mockResolvedValue(texts({ version: 3, text: "Анна, Тверь" }));
  fireEvent.press(await waitFor(() => ui.getByLabelText("Сохранить «Обо мне»")));
  await waitFor(() => ui.getByText(/Сохранено/));
  expect(mockPrevent).toBe(false);
});

test("a closed text is named closed and opens as a note", async () => {
  (loadProfileTexts as jest.Mock).mockResolvedValue(texts({ state: "closed" }));
  const ui = render(<ProfileTextsSettings />);
  await waitFor(() => ui.getByText(/Помощник её не получает/));
  expect(ui.queryByLabelText("Обо мне")).toBeNull();
  fireEvent.press(ui.getByText("Открыть запись"));
  expect(mockNavigate).toHaveBeenCalledWith("MemoryNote", { entityId: "profile-about" });
});
