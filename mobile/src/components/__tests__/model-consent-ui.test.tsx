import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { OfflineModels } from "../OfflineModels";
import { cancelOffline, downloadOffline, removeOffline, useOfflineModels, useOfflineQueue } from "../../media/offline-models";

jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../BottomSheet", () => ({ BottomSheet: ({ visible, title, children }: any) => visible
  ? [require("react").createElement(require("react-native").Text, { key: "title" }, title), children] : null }));
jest.mock("../../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("../../media/offline-models", () => ({
  useOfflineModels: jest.fn(), useOfflineQueue: jest.fn(),
  downloadOffline: jest.fn(async () => {}), cancelOffline: jest.fn(), removeOffline: jest.fn(async () => {}),
}));
jest.mock("../../media/photo-index-runner", () => ({ usePhotoIndexState: () => ({ running: true, done: 1, left: 3, failed: 0 }) }));
jest.mock("../../media/vector-runner", () => ({
  useVectorState: () => ({ done: 0, total: 0, running: false, error: "" }), refreshVectorStatus: jest.fn(async () => {}),
}));

const model = (id: string, title: string, patch = {}) =>
  ({ id, title, purpose: "Зачем", approxMb: 10, removable: true, state: "absent", percent: 0, error: "", ...patch });
beforeEach(() => {
  jest.clearAllMocks();
  (useOfflineQueue as jest.Mock).mockReturnValue([]);
  (useOfflineModels as jest.Mock).mockReturnValue([
    model("text", "Текст на фото"), model("speech", "Речь, Google", { approxMb: undefined, removable: false }),
    model("photos", "Поиск по фото", { approxMb: 388 }),
  ]);
});

test("nothing is downloaded until the owner ticks models and presses the one button that names the size", () => {
  const ui = render(<OfflineModels />);
  expect(ui.queryByText(/^Скачать/)).toBeNull();
  expect(ui.getByText("Зачем · загрузит система Android")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Текст на фото"));
  fireEvent.press(ui.getByLabelText("Поиск по фото"));
  expect(downloadOffline).not.toHaveBeenCalled();
  expect(ui.getByText("Лучше скачивать по Wi-Fi.")).toBeTruthy();
  fireEvent.press(ui.getByText("Скачать · 398 МБ"));
  expect(downloadOffline).toHaveBeenCalledTimes(1);
  expect(downloadOffline).toHaveBeenCalledWith("guest", ["text", "photos"]);
});

test("a running download can be stopped and blocks new choices", () => {
  (useOfflineQueue as jest.Mock).mockReturnValue(["text", "photos"]);
  (useOfflineModels as jest.Mock).mockReturnValue([
    model("text", "Текст на фото", { state: "downloading", percent: 40 }), model("photos", "Поиск по фото")]);
  const ui = render(<OfflineModels />);
  expect(ui.getByText("Скачивается: 40%")).toBeTruthy();
  expect(ui.getByText("Ждёт очереди")).toBeTruthy();
  expect(ui.getByLabelText("Поиск по фото").props.accessibilityState.disabled).toBe(true);
  fireEvent.press(ui.getByText("Остановить загрузку"));
  expect(cancelOffline).toHaveBeenCalledTimes(1);
});

test("deleting is confirmed by name, a system model has no delete button", () => {
  (useOfflineModels as jest.Mock).mockReturnValue([
    model("speech", "Речь, Google", { state: "ready", removable: false }), model("photos", "Поиск по фото", { state: "ready" })]);
  const ui = render(<OfflineModels />);
  expect(ui.getByText("Скачано · готовлю фото, осталось 3")).toBeTruthy();
  expect(ui.getAllByText("Удалить")).toHaveLength(1);
  fireEvent.press(ui.getByText("Удалить"));
  expect(ui.getByText("Удалить «Поиск по фото»?")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Отмена"));
  expect(removeOffline).not.toHaveBeenCalled();
  fireEvent.press(ui.getByText("Удалить"));
  fireEvent.press(ui.getAllByText("Удалить").at(-1)!);
  expect(removeOffline).toHaveBeenCalledWith("photos");
});
