import React from "react";
import { AppState, Platform } from "react-native";
import { launchAndroidVoiceActivity } from "../media/android-voice-activity";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ExpoSpeechRecognitionModule as Speech } from "expo-speech-recognition";
import * as SecureStore from "expo-secure-store";
import { VoiceInput } from "../components/VoiceInput";
import { VoiceModelCard } from "../components/VoiceModelCard";
import { grantOnlineSpeechConsent, setVoiceEngine } from "../media/voice-engine";
import { deleteTinyASR, downloadTinyASR, startTinyASRDictation } from "../media/tinyasr";
jest.mock("@react-navigation/native", () => ({ useFocusEffect: (cb: any) => require("react").useEffect(cb, [cb]) }));
jest.mock("../security/native-interaction", () => ({ withNativeInteraction: (fn: any) => fn(), nativeInteractionActive: () => false }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../media/android-voice-activity", () => ({ launchAndroidVoiceActivity: jest.fn(async () => ({ status: "canceled" })) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}) }));
const mockStatus: { current: any } = { current: { state: "ready", id: "en-ru-uk" } };
const mockSession = { stop: jest.fn(async () => {}) };
const mockCallbacks: { text?: (t: string) => void; end?: () => void } = {};
const mockEvents: Record<string, (event: any) => void> = {};
jest.mock("../media/tinyasr", () => ({
  useTinyASRStatus: () => mockStatus.current,
  startTinyASRDictation: jest.fn(async (text: any, _error: any, end: any) => { mockCallbacks.text = text; mockCallbacks.end = end; return mockSession; }),
  downloadTinyASR: jest.fn(), deleteTinyASR: jest.fn(), cancelTinyASRDownload: jest.fn(),
}));
jest.mock("expo-speech-recognition", () => ({
  useSpeechRecognitionEvent: (event: string, fn: any) => { mockEvents[event] = fn; },
  ExpoSpeechRecognitionModule: { isRecognitionAvailable: jest.fn(() => true), supportsOnDeviceRecognition: jest.fn(() => true), requestPermissionsAsync: jest.fn(async () => ({ granted: true })), start: jest.fn(), stop: jest.fn(), abort: jest.fn() },
}));
beforeEach(async () => {
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  await setVoiceEngine("tinyasr"); await grantOnlineSpeechConsent(); jest.clearAllMocks(); mockStatus.current = { state: "ready", id: "en-ru-uk" };
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValue({ status: "canceled" });
});
function Inputs({ onChange = jest.fn(), error = jest.fn() }) {
  return <><VoiceModelCard /><VoiceInput value="План" onChange={onChange} onError={error} /></>;
}
test("Google settings opens the Android system speech UI directly, then returns to TinyASR without changing its model", async () => {
  const v = render(<Inputs />);
  fireEvent.press(v.getByLabelText("Google — системное окно"));
  await waitFor(() => expect(v.getByLabelText("Google — системное окно").props.accessibilityState.checked).toBe(true));
  expect(SecureStore.setItemAsync).toHaveBeenLastCalledWith("pia.voice.engine.v1", "system");
  expect(v.queryByLabelText("Удалить модель распознавания")).toBeNull();
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  expect(Speech.start).not.toHaveBeenCalled();
  expect(startTinyASRDictation).not.toHaveBeenCalled();

  fireEvent.press(v.getByLabelText("TinyASR на телефоне"));
  await waitFor(() => expect(v.getByLabelText("TinyASR на телефоне").props.accessibilityState.checked).toBe(true));
  expect(v.getByText("Без интернета. Модель уже на телефоне.")).toBeTruthy();
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(startTinyASRDictation).toHaveBeenCalledTimes(1));
  expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1);
  expect(downloadTinyASR).not.toHaveBeenCalled(); expect(deleteTinyASR).not.toHaveBeenCalled();
  act(() => mockCallbacks.end!());
});
test("switching during dictation cancels the old engine and ignores its late result", async () => {
  const changed = jest.fn(); const v = render(<Inputs onChange={changed} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(startTinyASRDictation).toHaveBeenCalled());
  fireEvent.press(v.getByLabelText("Google — системное окно"));
  await waitFor(() => expect(mockSession.stop).toHaveBeenCalledTimes(1));
  act(() => mockCallbacks.text!("Запоздалый текст"));
  expect(changed).not.toHaveBeenCalled();
  expect(v.getByLabelText("Голосовой ввод")).toBeTruthy();
  expect(deleteTinyASR).not.toHaveBeenCalled();
});
test("an explicitly selected missing TinyASR asks for its model without silently starting the system service", async () => {
  mockStatus.current = { state: "absent" };
  const error = jest.fn(); const v = render(<Inputs error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Скачайте «Речь, TinyASR»"));
  expect(Speech.start).not.toHaveBeenCalled(); expect(startTinyASRDictation).not.toHaveBeenCalled();
  expect(v.getByText("Скачайте «Речь, TinyASR» в разделе «Для работы офлайн».")).toBeTruthy();
});
test("switching away while Android speech dialog is pending drops its late result", async () => {
  await setVoiceEngine("system");
  let complete!: (result: any) => void;
  (launchAndroidVoiceActivity as jest.Mock).mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const changed = jest.fn(), v = render(<Inputs onChange={changed} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalled());
  fireEvent.press(v.getByLabelText("TinyASR на телефоне"));
  await waitFor(() => expect(v.getByLabelText("TinyASR на телефоне").props.accessibilityState.checked).toBe(true));
  await act(async () => complete({ status: "recognized", transcript: "запоздалый" }));
  expect(changed).not.toHaveBeenCalled();
  expect(Speech.start).not.toHaveBeenCalled();
});

test("unsupported TinyASR explains how to choose the system engine", () => {
  mockStatus.current = { state: "unsupported" };
  const error = jest.fn(); const v = render(<Inputs error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  expect(error).toHaveBeenCalledWith(expect.stringContaining("недоступен на этом телефоне"));
  expect(Speech.start).not.toHaveBeenCalled();
});

test("the new choice shows at once while it is being saved, without flicker back to the old engine", async () => {
  let finish!: () => void;
  (SecureStore.setItemAsync as jest.Mock).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const v = render(<Inputs />);
  fireEvent.press(v.getByLabelText("Google — системное окно"));
  await waitFor(() => expect(v.getByLabelText("Google — системное окно").props.accessibilityState.checked).toBe(true));
  expect(v.queryByText("Голос без интернета")).toBeNull();
  expect(v.queryByText("Сохраняю выбор…")).toBeNull();
  await act(async () => finish());
  expect(v.getByLabelText("Google — системное окно").props.accessibilityState.checked).toBe(true);
  expect(v.queryByText("Голос без интернета")).toBeNull();
});
