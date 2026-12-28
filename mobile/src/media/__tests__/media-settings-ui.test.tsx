import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { MediaSettings } from "../MediaSettings";
import { loadMediaPreferences, saveMediaPreferences } from "../preferences";

jest.mock("../preferences", () => ({
  DEFAULT_MEDIA_PREFERENCES: { mode: "device", connectionId: "" },
  loadMediaPreferences: jest.fn(),
  saveMediaPreferences: jest.fn(),
}));
jest.mock("../../theme", () => ({
  useTheme: () => ({
    text: "#ffffff", muted: "#aaaacc", secondary: "#55ddee", accent: "#4477cc",
    panel: "#191c39", line: "#343855", soft: "#24294d", err: "#ff8899", ok: "#88eeaa",
  }),
}));

const connections: any = { activeId: "deepseek", connections: [
  { id: "deepseek", name: "DeepSeek", model: "m", baseUrl: "https://a.example" },
  { id: "claude", name: "Claude", model: "m", baseUrl: "https://b.example" },
] };
const open = async () => {
  const screen = render(<MediaSettings profile="guest" connections={connections} />);
  await waitFor(() => expect(screen.getByLabelText("На телефоне, офлайн").props.accessibilityState.disabled).toBe(false));
  return screen;
};
const checked = (screen: any, label: string) => screen.getByLabelText(label).props.accessibilityState.checked;
beforeEach(() => {
  jest.clearAllMocks();
  (loadMediaPreferences as jest.Mock).mockResolvedValue({ mode: "device", connectionId: "" });
  (saveMediaPreferences as jest.Mock).mockResolvedValue(undefined);
});

test("the phone reads until the owner chooses the service, one press saves the choice", async () => {
  const screen = await open();
  expect(checked(screen, "На телефоне, офлайн")).toBe(true);
  expect(screen.queryByText("Кто читает")).toBeNull();
  fireEvent.press(screen.getByLabelText("Через ИИ в интернете"));
  await waitFor(() => expect(checked(screen, "Через ИИ в интернете")).toBe(true));
  expect(saveMediaPreferences).toHaveBeenCalledWith("guest", { mode: "online", connectionId: "" });
  expect(checked(screen, "Текущее подключение · DeepSeek")).toBe(true);
  fireEvent.press(screen.getByLabelText("Claude"));
  await waitFor(() => expect(checked(screen, "Claude")).toBe(true));
  expect(saveMediaPreferences).toHaveBeenLastCalledWith("guest", { mode: "online", connectionId: "claude" });
});

test("a failed write does not pretend the unsaved choice is in effect", async () => {
  (saveMediaPreferences as jest.Mock).mockRejectedValueOnce(new Error("disk full"));
  const screen = await open();
  fireEvent.press(screen.getByLabelText("Через ИИ в интернете"));
  await screen.findByText("Не удалось сохранить выбор. Действует прежний.");
  expect(checked(screen, "На телефоне, офлайн")).toBe(true);
});

test("a removed connection is flagged and can be replaced", async () => {
  (loadMediaPreferences as jest.Mock).mockResolvedValue({ mode: "online", connectionId: "removed" });
  const screen = await open();
  expect(screen.getByText("Подключение не найдено. Пока читает телефон.")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Текущее подключение · DeepSeek"));
  await waitFor(() => expect(Boolean(screen.queryByText(/Подключение не найдено/))).toBe(false));
  expect(saveMediaPreferences).toHaveBeenCalledWith("guest", { mode: "online", connectionId: "" });
});
