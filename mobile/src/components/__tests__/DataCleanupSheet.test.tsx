import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { DataCleanupSheet } from "../DataCleanupSheet";

const mockSnapshots: Record<string, any> = {};
const mockCalls: string[] = [];
let mockUnlocked = true;
let mockSession: (active: boolean) => void = () => {};
const mockDb = {
  purgeSnapshot: jest.fn(async (scope: string) => mockSnapshots[scope]),
  purgeNotes: jest.fn(async (batch: unknown[], scope: string) => { mockCalls.push(`notes:${scope}:${batch.length}`); }),
  clearEmptyMemory: jest.fn(async () => { mockCalls.push("empty"); }),
};
const mockStore = {
  cleanupBlocked: jest.fn(() => false),
  removeAll: jest.fn(async () => { mockCalls.push("chats"); }),
};
const mockLogs = jest.fn(async (_profile: string) => { mockCalls.push("logs"); });
const mockReset = jest.fn(async (_profile: string): Promise<string[]> => { mockCalls.push("settings"); return []; });
const mockTarget = jest.fn(async (..._args: string[]) => {});
jest.mock("../../local-memory/repository", () => ({ localMemoryRepository: async () => mockDb }));
jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: () => mockUnlocked,
  onLocalMemorySessionChange: (listener: typeof mockSession) => {
    mockSession = listener;
    return () => { mockSession = () => {}; };
  } }));
jest.mock("../../direct-agent/ChatContext", () => ({ useDirectChat: () => ({ store: mockStore, conversations: [{ content: true }, { content: false }] }) }));
jest.mock("../../direct-agent/chat-store", () => ({ hasConversationContent: (c: any) => c.content }));
jest.mock("../../direct-agent/diagnostics", () => ({ deleteDiagnosticFiles: (p: string) => mockLogs(p) }));
jest.mock("../../setup/reset", () => ({ resetSettings: (p: string) => mockReset(p) }));
jest.mock("../../telegram/settings", () => ({ saveTelegramTargetId: (...args: string[]) => mockTarget(...args) }));
jest.mock("../../media/attachments", () => ({ clearAttachmentPreviews: jest.fn() }));
jest.mock("../../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("../../theme", () => ({ useTheme: () => ({}) }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../BottomSheet", () => ({ BottomSheet: ({ visible, title, children }: any) => {
  const { Text } = require("react-native"); return visible ? <><Text>{title}</Text>{children}</> : null; } }));
jest.mock("../../design/nebula/components", () => ({ NebulaAction: ({ label, onPress, disabled }: any) => {
  const { Pressable, Text } = require("react-native");
  return <Pressable accessibilityLabel={label} disabled={disabled} onPress={onPress}><Text>{label}</Text></Pressable>; } }));

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "n" + i, record_version: 1 }));
beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); mockCalls.length = 0; mockUnlocked = true;
  mockStore.cleanupBlocked.mockReturnValue(false);
  mockSnapshots.all = { items: items(101), originalCount: 7, affectedRelationCount: 4 };
  mockSnapshots.trash = { items: items(3), originalCount: 1, affectedRelationCount: 2 };
});
afterEach(() => jest.useRealTimers());

async function open(initial?: "trash") {
  const onChanged = jest.fn();
  const ui = render(<DataCleanupSheet visible initial={initial} onClose={jest.fn()} onChanged={onChanged} onBackup={jest.fn()} />);
  await waitFor(() => ui.getByText("Все заметки, включая архив и корзину · 101"));
  return { ui, onChanged };
}
const press = async (ui: any, label: string) => { await act(async () => { fireEvent.press(ui.getByLabelText(label)); }); };
async function confirm(ui: any) {
  await press(ui, "Продолжить");
  await press(ui, "Удалить через 5…");
  expect(mockCalls).toEqual([]);
  for (let i = 0; i < 5; i++) act(() => { jest.advanceTimersByTime(1000); });
  await press(ui, "Удалить");
}

test("nothing is chosen at first, and chats alone leave the notes untouched", async () => {
  const { ui, onChanged } = await open();
  await press(ui, "Продолжить");
  expect(ui.queryByText("Удалить навсегда?")).toBeNull();
  await press(ui, "Диалоги");
  await confirm(ui);
  expect(mockCalls).toEqual(["chats", "logs"]);
  expect(ui.getByText("Диалоги удалены.")).toBeTruthy();
  expect(onChanged).toHaveBeenCalledTimes(1);
});
test("the trash alone keeps chats, sections and import targets", async () => {
  const { ui } = await open("trash");
  await press(ui, "Продолжить");
  expect(ui.getByText(/Корзина: 3 записи. Вложений: 1, связей: 2/)).toBeTruthy();
  await press(ui, "Отмена");
  await confirm(ui);
  expect(mockCalls).toEqual(["notes:trash:3"]);
  expect(mockTarget).not.toHaveBeenCalled();
});
test("choosing all notes includes the trash; everything selected runs in order", async () => {
  const { ui } = await open();
  await press(ui, "Выбрать всё");
  expect(ui.getByLabelText("Только корзина").props.accessibilityState).toEqual({ checked: true, disabled: true });
  await confirm(ui);
  expect(mockCalls).toEqual(["chats", "logs", "notes:all:100", "notes:all:1", "empty", "settings"]);
  expect(mockTarget.mock.calls).toEqual([["guest", "saved", ""], ["guest", "bot", ""]]);
});
test("a running answer blocks the cleanup before the warning and again at the last moment", async () => {
  const { ui } = await open();
  await press(ui, "Диалоги");
  mockStore.cleanupBlocked.mockReturnValue(true);
  await press(ui, "Продолжить");
  expect(ui.getByText(/Дождитесь ответа помощника/)).toBeTruthy();
  mockStore.cleanupBlocked.mockReturnValueOnce(false);
  await confirm(ui);
  expect(mockCalls).toEqual([]);
  expect(ui.getByText(/Дождитесь ответа помощника/)).toBeTruthy();
});
test("a failure or a lock in the middle stops at once and reports what was deleted", async () => {
  mockDb.purgeNotes.mockImplementationOnce(async () => { mockCalls.push("first"); mockUnlocked = false; });
  const { ui } = await open();
  await press(ui, "Все заметки, включая архив и корзину");
  await confirm(ui);
  expect(mockCalls).toEqual(["first"]);
  expect(ui.getByText("Заметки: удалено 100 из 101.")).toBeTruthy();
  expect(ui.getByText(/Заметки: очистка не завершена/)).toBeTruthy();
  expect(mockDb.clearEmptyMemory).not.toHaveBeenCalled();
});
test("settings alone keep the data and name what was not reset", async () => {
  mockReset.mockImplementationOnce(async () => { mockCalls.push("settings"); return ["вход в Telegram"]; });
  const { ui } = await open();
  await press(ui, "Настройки");
  await press(ui, "Продолжить");
  expect(ui.getByText("Сбросить настройки?")).toBeTruthy();
  expect(ui.getByText(/Блокировка приложения и загруженные модели останутся/)).toBeTruthy();
  for (let i = 0; i < 5; i++) act(() => { jest.advanceTimersByTime(1000); });
  await press(ui, "Сбросить");
  expect(mockCalls).toEqual(["settings"]);
  expect(ui.getByText(/не полностью. Осталось: вход в Telegram/)).toBeTruthy();
});
test("settings stay when deleting the notes failed, so nothing is lost silently", async () => {
  mockDb.purgeNotes.mockRejectedValueOnce(new Error("disk"));
  const { ui } = await open();
  await press(ui, "Выбрать всё");
  await confirm(ui);
  expect(mockReset).not.toHaveBeenCalled();
});

test("locking after chat deletion preserves logs and reports the committed deletion", async () => {
  mockStore.removeAll.mockImplementationOnce(async () => { mockCalls.push("chats"); mockUnlocked = false; });
  const { ui } = await open();
  await press(ui, "Выбрать всё");
  await confirm(ui);
  expect(mockCalls).toEqual(["chats"]);
  expect(ui.getByText("Диалоги удалены.")).toBeTruthy();
  expect(ui.getByText(/Журналы диагностики: очистка не завершена/)).toBeTruthy();
});

test("a lock during the final batch prevents deleting sections even after unlock", async () => {
  const { ui } = await open();
  mockSnapshots.all.items = items(1);
  mockDb.purgeNotes.mockImplementationOnce(async () => {
    mockCalls.push("last"); mockSession(false); mockSession(true);
  });
  await press(ui, "Выбрать всё");
  await confirm(ui);
  expect(mockCalls).toEqual(["chats", "logs", "last"]);
  expect(ui.getByText("Заметки: удалено 1 из 1.")).toBeTruthy();
  expect(ui.getByText(/Заметки: очистка не завершена/)).toBeTruthy();
  expect(mockTarget).not.toHaveBeenCalled();
});
