import { testConnection } from "../test-support/connection";
import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { DirectAgentSettingsScreen } from "../screens/DirectAgentSettingsScreen";
import { loadDirectConnections, saveDirectConnections } from "../direct-agent/settings";
jest.mock("../setup/SetupOrb",()=>({SetupOrb:()=>null}));
jest.mock("../setup/status",()=>({configured:(c:any)=>!!c.apiKey,localSearch:()=>({text:"Поиск по словам"})}));
jest.mock("../local-memory/storage",()=>({localMemorySessionUnlocked:()=>true}));
const mockGuard: { enabled: boolean; callback: (() => void) | null } = { enabled: false, callback: null };
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: mockBack,dispatch:mockBack }),
  useRoute: () => ({ params: mockParams.current }),
  useFocusEffect: (cb: () => void | (() => void)) => require("react").useEffect(cb, [cb]),
  usePreventRemove: (enabled: boolean, cb: () => void) => { mockGuard.enabled = enabled; mockGuard.callback = cb; },
}));
jest.mock("../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("@react-navigation/elements", () => ({ useHeaderHeight: () => 64 }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));
jest.mock("../direct-agent/settings", () => ({ ...jest.requireActual("../direct-agent/settings"), loadDirectConnections: jest.fn(), saveDirectConnections: jest.fn() }));
const mockBack = jest.fn();
const mockParams: { current: { presetId?: string;web?:boolean } | undefined } = { current: undefined };
beforeEach(() => {
  jest.clearAllMocks();
  mockParams.current = undefined;
  mockGuard.enabled = false; mockGuard.callback = null;
  (loadDirectConnections as jest.Mock).mockResolvedValue({ activeId: "one", connections: [
    { ...testConnection("openai-compatible", "one"), name: "OpenAI", apiKey: "key-a", allowHistory:true },
    { ...testConnection("anthropic", "two"), name: "Anthropic", allowHistory:true, baseUrl: "https://my.example/v1", apiKey: "key-b", model: "my-claude" },
  ] });
  (saveDirectConnections as jest.Mock).mockResolvedValue(undefined);
});
test("edits survive switching profiles; save selects the current profile and leaves the settings screen", async () => {
  const v = render(<DirectAgentSettingsScreen />);
  await waitFor(() => v.getByLabelText("Адрес API LLM"));
  fireEvent.changeText(v.getByLabelText("Название модели"), "gpt-4.1");
  expect(v.queryByLabelText("Учитывать прошлые беседы")).toBeNull();
  fireEvent.press(v.getByLabelText("Подключение Anthropic"));
  expect(v.getByLabelText("Адрес API LLM").props.value).toBe("https://my.example/v1");
  expect(v.getByLabelText("API-ключ LLM").props.value).toBe("key-b");
  fireEvent.press(v.getByLabelText("Подключение OpenAI"));
  expect(v.getByLabelText("Название модели").props.value).toBe("gpt-4.1");
  fireEvent.press(v.getByText("Сохранить настройки"));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(saveDirectConnections).toHaveBeenCalledWith("guest", expect.objectContaining({ activeId: "one", connections: expect.arrayContaining([
    expect.objectContaining({ id: "one", model: "gpt-4.1", apiKey: "key-a", allowHistory:undefined }), expect.objectContaining({ id: "two", apiKey: "key-b",allowHistory:true }),
  ]) }), "owner");
});
test("editing an endpoint clears only that connection's key, and a failed save keeps the editor open", async () => {
  const v = render(<DirectAgentSettingsScreen />); await waitFor(() => v.getByLabelText("Адрес API LLM"));
  fireEvent.changeText(v.getByLabelText("Адрес API LLM"), "https://new.example/v1");
  expect(v.getByLabelText("API-ключ LLM").props.value).toBe("");
  fireEvent.press(v.getByLabelText("Подключение Anthropic"));
  expect(v.getByLabelText("API-ключ LLM").props.value).toBe("key-b");
  (saveDirectConnections as jest.Mock).mockRejectedValueOnce(new Error("Не удалось сохранить"));
  fireEvent.press(v.getByText("Сохранить настройки"));
  await waitFor(() => v.getByText("Не удалось сохранить")); expect(mockBack).not.toHaveBeenCalled();
});
test("a ready-made provider can be added and its connection checked before saving", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch" as any).mockResolvedValue({ ok: true, status: 200,
    json: async () => ({ choices: [{ message: { role: "assistant", content: "Готово" } }] }) } as any);
  const v = render(<DirectAgentSettingsScreen />); await waitFor(() => v.getByLabelText("Адрес API LLM"));
  fireEvent.press(v.getByLabelText("Добавить подключение"));
  expect(v.getByLabelText("Адрес API LLM").props.value).toBe("");
  fireEvent.press(v.getByLabelText("Шаблон DeepSeek"));
  expect(v.getByLabelText("Адрес API LLM").props.value).toBe("https://api.deepseek.com");
  expect(v.getByLabelText("Название подключения").props.value).toBe("DeepSeek");
  expect(v.getByText(/platform.deepseek.com/)).toBeTruthy();
  fireEvent.changeText(v.getByLabelText("API-ключ LLM"), "ds-key");
  fireEvent.press(v.getByLabelText("Проверить подключение"));
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.press(v.getByLabelText("Отправить тест"));
  await waitFor(() => v.getByText("Модель ответила"));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(saveDirectConnections).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls[0][0]).toBe("https://api.deepseek.com/chat/completions");
  fetchMock.mockRestore();
});
test("first-run setup opens straight on the chosen provider", async () => {
  mockParams.current = { presetId: "openrouter" };
  const v = render(<DirectAgentSettingsScreen />); await waitFor(() => v.getByLabelText("Адрес API LLM"));
  expect(v.getByLabelText("Адрес API LLM").props.value).toBe("https://openrouter.ai/api/v1");
  expect(v.getByLabelText("API-ключ LLM").props.value).toBe("");
  expect(v.getByLabelText("Подключение OpenRouter")).toBeTruthy();
});
test("each search service keeps its own key when switching", async () => {
  mockParams.current={web:true};
  const v=render(<DirectAgentSettingsScreen/>);await waitFor(()=>v.getByLabelText("Разрешить веб-поиск"));
  expect(v.queryByLabelText("Адрес API LLM")).toBeNull();
  fireEvent(v.getByLabelText("Разрешить веб-поиск"), "valueChange", true);
  fireEvent.press(v.getByLabelText("Поиск Tavily"));
  fireEvent.changeText(v.getByLabelText("Ключ Tavily"), "tvly-1");
  fireEvent.press(v.getByLabelText("Поиск Яндекс"));
  expect(v.getByLabelText("API-ключ Yandex Cloud для поиска").props.value).toBe("");
  fireEvent.changeText(v.getByLabelText("API-ключ Yandex Cloud для поиска"), "AQVN-1");
  fireEvent.changeText(v.getByLabelText("Идентификатор каталога Yandex Cloud"), "b1gfolder");
  fireEvent.press(v.getByLabelText("Поиск DeepSeek"));
  fireEvent.changeText(v.getByLabelText("Ключ DeepSeek для поиска"), "sk-ds-1");
  fireEvent.press(v.getByLabelText("Поиск Tavily"));
  expect(v.getByLabelText("Ключ Tavily").props.value).toBe("tvly-1");
  fireEvent.press(v.getByText("Сохранить настройки"));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(saveDirectConnections).toHaveBeenCalledWith("guest", expect.objectContaining({ connections: expect.arrayContaining([
    expect.objectContaining({ id: "one", searchProvider: "tavily", webSearchKey: "tvly-1", searchKeys: { tavily: "tvly-1", yandex: "AQVN-1", deepseek: "sk-ds-1" }, searchFolderId: "b1gfolder" }),
  ]) }), "owner");
});
test("two API types: switching to Anthropic sets its address and asks for a new key", async () => {
  const v = render(<DirectAgentSettingsScreen />); await waitFor(() => v.getByLabelText("Адрес API LLM"));
  fireEvent.press(v.getByLabelText("Тип API Anthropic"));
  expect(v.getByLabelText("Адрес API LLM").props.value).toBe("https://api.anthropic.com/v1");
  expect(v.getByLabelText("API-ключ LLM").props.value).toBe("");
  expect(v.getByLabelText("Шаблон Anthropic (Claude)")).toBeTruthy();
  expect(v.queryByLabelText("Шаблон DeepSeek")).toBeNull();
});


test("removing a connection uses Nebula confirmation and persists only after saving", async () => {
  const v = render(<DirectAgentSettingsScreen />);
  await waitFor(() => v.getByLabelText("Удалить подключение"));
  fireEvent.press(v.getByLabelText("Удалить подключение"));
  expect(v.getByText("Убрать подключение?")).toBeTruthy();
  expect(v.getByText(/OpenAI.*Сохранить настройки/)).toBeTruthy();
  fireEvent.press(v.getByLabelText("Оставить подключение"));
  expect(v.getByLabelText("Подключение OpenAI")).toBeTruthy();
  expect(saveDirectConnections).not.toHaveBeenCalled();
  fireEvent.press(v.getByLabelText("Удалить подключение"));
  fireEvent.press(v.getByLabelText("Убрать из списка"));
  expect(v.queryByLabelText("Подключение OpenAI")).toBeNull();
  expect(v.getByLabelText("Подключение Anthropic")).toBeTruthy();
  expect(saveDirectConnections).not.toHaveBeenCalled();
  fireEvent.press(v.getByText("Сохранить настройки"));
  await waitFor(() => expect(saveDirectConnections).toHaveBeenCalledWith("guest",
    expect.objectContaining({ activeId: "two", connections: [expect.objectContaining({ id: "two" })] }), "owner"));
});

test("unsaved connection edits trigger a Nebula leave dialog with safe cancel", async () => {
  const v = render(<DirectAgentSettingsScreen />);
  await waitFor(() => v.getByLabelText("Название модели"));
  fireEvent.changeText(v.getByLabelText("Название модели"), "updated-model");
  expect(mockGuard.enabled).toBe(true);
  act(() => (mockGuard.callback as any)?.({data:{action:{type:"GO_BACK"}}}));
  expect(v.getByText("Изменения не сохранены")).toBeTruthy();
  fireEvent.press(v.getByLabelText("Продолжить редактирование"));
  expect(mockBack).not.toHaveBeenCalled();
  expect(v.getByLabelText("Название модели").props.value).toBe("updated-model");
  act(() => (mockGuard.callback as any)?.({data:{action:{type:"GO_BACK"}}}));
  fireEvent.press(v.getByLabelText("Выйти без сохранения"));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(saveDirectConnections).not.toHaveBeenCalled();
});
