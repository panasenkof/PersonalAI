import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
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
let mockVoice: Record<string, any> = {};
let mockAi: any;
jest.mock("../VoiceInput", () => ({ VoiceInput: (props: any) => { mockVoice[props.value] = props; return null; } }));
jest.mock("../NoteAiEditor", () => ({ NoteAiEditor: (props: any) => { mockAi = props; return null; } }));
jest.mock("../NebulaConfirmSheet", () => ({ NebulaConfirmSheet: () => null }));
jest.mock("../../local-memory/profile-texts", () => ({
  cleanProfileText: (text: string) => text.trim(), loadProfileTexts: jest.fn(), saveProfileText: jest.fn(),
}));
const texts = (patch = {}) => [{ key: "about", id: "profile-about", title: "Обо мне", version: 2, text: "Анна", state: "open", ...patch },
  { key: "instructions", id: "profile-instructions", title: "Как мне помогать", version: 0, text: "", state: "empty" }];
beforeEach(() => { jest.clearAllMocks(); mockVoice = {}; mockAi = undefined; (loadProfileTexts as jest.Mock).mockResolvedValue(texts()); });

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

test("dictation fills the field, holds saving and the other field, and saves nothing by itself", async () => {
  const ui = render(<ProfileTextsSettings />);
  await waitFor(() => ui.getByLabelText("Обо мне"));
  expect(mockVoice["Анна"]).toMatchObject({ maxLength: 2000, disabled: false });
  act(() => { mockVoice["Анна"].onActiveChange(true); });
  act(() => { mockVoice["Анна"].onChange("Анна живу в Твери"); });
  expect(ui.getByLabelText("Обо мне").props.value).toBe("Анна живу в Твери");
  expect(mockVoice[""].disabled).toBe(true);
  expect(ui.getByLabelText("Сохранить «Обо мне»").props.accessibilityState.disabled).toBe(true);
  act(() => { mockVoice["Анна живу в Твери"].onActiveChange(false); });
  expect(ui.getByLabelText("Сохранить «Обо мне»").props.accessibilityState.disabled).toBe(false);
  expect(mockVoice[""].disabled).toBe(false);
  act(() => { mockVoice["Анна живу в Твери"].onError("Нет микрофона"); });
  expect(ui.getByText("Нет микрофона")).toBeTruthy();
  expect(saveProfileText).not.toHaveBeenCalled();
});

test("an improved text only fills the field and can be taken back before saving", async () => {
  const ui = render(<ProfileTextsSettings />);
  await waitFor(() => ui.getByLabelText("Обо мне"));
  expect(ui.getByLabelText("Улучшить «Как мне помогать» с ИИ").props.accessibilityState.disabled).toBe(true);
  fireEvent.changeText(ui.getByLabelText("Обо мне"), "анна анна из твери");
  fireEvent.press(ui.getByLabelText("Улучшить «Обо мне» с ИИ"));
  expect(mockAi).toMatchObject({ profile: "p", allowed: true, draft: { title: "", body: "анна анна из твери" } });
  expect(mockAi.initialInstruction).toContain("Все факты и указания сохрани");
  act(() => { mockAi.onApply({ title: "", body: "Анна из Твери." }); mockAi.onClose(); });
  expect(ui.getByLabelText("Обо мне").props.value).toBe("Анна из Твери.");
  expect(saveProfileText).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Вернуть «Обо мне» до правки ИИ"));
  expect(ui.getByLabelText("Обо мне").props.value).toBe("анна анна из твери");
  expect(ui.queryByLabelText("Вернуть «Обо мне» до правки ИИ")).toBeNull();
});
