import React from "react";
import { Linking } from "react-native";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { YandexDiskCard } from "../YandexDiskCard";
import { clearDisk, finishDiskSignIn, inspectDisk, startDiskSignIn } from "../account";
import { listDisk } from "../api";
import { DiskError } from "../errors";
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../account", () => ({ inspectDisk: jest.fn(), startDiskSignIn: jest.fn(), finishDiskSignIn: jest.fn(), clearDisk: jest.fn() }));
jest.mock("../api", () => ({ listDisk: jest.fn() }));
const off = { clientId: null, connected: false, waitingForCode: false, signInAgain: false }, id = "a".repeat(32);
const state = inspectDisk as jest.Mock;
beforeEach(() => { jest.clearAllMocks(); state.mockResolvedValue(off); jest.spyOn(Linking, "openURL").mockResolvedValue(true as never); });

test("sign-in opens Yandex, then takes the code and checks that the Disk answers", async () => {
  (startDiskSignIn as jest.Mock).mockImplementation(async () => { state.mockResolvedValue({ ...off, clientId: id, waitingForCode: true }); return "https://oauth.yandex.ru/authorize?x"; });
  (finishDiskSignIn as jest.Mock).mockImplementation(async () => { state.mockResolvedValue({ ...off, clientId: id, connected: true }); });
  (listDisk as jest.Mock).mockResolvedValue({ items: [], complete: true });
  const ui = render(<YandexDiskCard profile="guest" />);
  fireEvent.changeText(await ui.findByLabelText("ClientID приложения Яндекса"), id);
  fireEvent.press(ui.getByLabelText("Подключить"));
  fireEvent.changeText(await ui.findByLabelText("Код из Яндекса"), "1234567");
  expect(Linking.openURL).toHaveBeenCalledWith("https://oauth.yandex.ru/authorize?x");
  await waitFor(() => expect(ui.getByLabelText("Завершить вход").props.accessibilityState.disabled).toBe(false));
  fireEvent.press(ui.getByLabelText("Завершить вход"));
  await ui.findByText("Яндекс Диск подключён");
  expect(ui.getByText(/список файлов читается/)).toBeTruthy();
  expect(finishDiskSignIn).toHaveBeenCalledWith("guest", "1234567");
});
test("a Disk that refuses files after sign-in is not reported as working", async () => {
  state.mockResolvedValue({ ...off, clientId: id, waitingForCode: true });
  (listDisk as jest.Mock).mockRejectedValue(new DiskError("disk_unavailable"));
  const ui = render(<YandexDiskCard profile="guest" />);
  fireEvent.changeText(await ui.findByLabelText("Код из Яндекса"), "1234567");
  fireEvent.press(ui.getByLabelText("Завершить вход"));
  await ui.findByText(/файлы пока недоступны/);
});
test("disconnect needs a second tap", async () => {
  state.mockResolvedValue({ ...off, clientId: id, connected: true });
  const ui = render(<YandexDiskCard profile="guest" />);
  fireEvent.press(await ui.findByLabelText("Отключить Диск"));
  expect(clearDisk).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Отключить"));
  await waitFor(() => expect(clearDisk).toHaveBeenCalledWith("guest"));
});
