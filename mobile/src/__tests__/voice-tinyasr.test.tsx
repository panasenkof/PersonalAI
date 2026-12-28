import React from "react";
import { AppState, Platform, Text } from "react-native";
import { launchAndroidVoiceActivity } from "../media/android-voice-activity";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ExpoSpeechRecognitionModule as Speech } from "expo-speech-recognition";
import { VoiceInput } from "../components/VoiceInput";
import { startTinyASRDictation } from "../media/tinyasr";
const mockVoiceChoice: { current: "system" | "tinyasr" } = { current: "tinyasr" };
jest.mock("@react-navigation/native", () => ({ useFocusEffect: (cb: any) => require("react").useEffect(cb, [cb]) }));
jest.mock("../security/native-interaction", () => ({ withNativeInteraction: (fn: any) => fn(), nativeInteractionActive: () => false }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../media/android-voice-activity", () => ({ launchAndroidVoiceActivity: jest.fn(async () => ({ status: "canceled" })) }));
jest.mock("../media/voice-engine", () => ({
  useVoiceEngine: () => ({ loaded: true, preference: mockVoiceChoice.current, saving: false, error: "" }),
  resolveVoiceEngine: (preference: string) => preference === "tinyasr" ? "tinyasr" : "system",
  hasOnlineSpeechConsent: jest.fn(async () => true),
  grantOnlineSpeechConsent: jest.fn(async () => {}),
}));
jest.mock("expo-speech-recognition", () => ({
  useSpeechRecognitionEvent: () => {},
  ExpoSpeechRecognitionModule: { isRecognitionAvailable: jest.fn(() => true), supportsOnDeviceRecognition: jest.fn(() => true), requestPermissionsAsync: jest.fn(), start: jest.fn(), stop: jest.fn(), abort: jest.fn() },
}));
const mockStatus: { current: any } = { current: { state: "ready", id: "en-ru-uk" } };
const mockSession = { stop: jest.fn(async () => {}) };
const mockCallbacks: { text?: (t: string) => void; end?: () => void; finishing?: () => void } = {};
jest.mock("../media/tinyasr", () => ({
  useTinyASRStatus: () => mockStatus.current,
  startTinyASRDictation: jest.fn(async (onText: any, _onError: any, onEnd: any, options: any) => { mockCallbacks.finishing = options.onFinishing; mockCallbacks.text = onText; mockCallbacks.end = onEnd; return mockSession; }),
}));
beforeEach(() => { Object.defineProperty(AppState, "currentState", { value: "active", configurable: true }); Object.defineProperty(Platform, "OS", { value: "android", configurable: true }); jest.clearAllMocks(); mockStatus.current = { state: "ready", id: "en-ru-uk" }; mockVoiceChoice.current = "tinyasr"; });
function Draft({ error }: { error: (s: string) => void }) {
  const [value, setValue] = React.useState("План");
  return <><Text>{value}</Text><VoiceInput value={value} onChange={setValue} onError={error} /></>;
}
test("with the model downloaded, dictation goes through TinyASR on the phone and never the system service", async () => {
  const v = render(<Draft error={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(startTinyASRDictation).toHaveBeenCalled());
  act(() => mockCallbacks.text!("купить молоко"));
  act(() => mockCallbacks.text!("купить молоко и хлеб"));
  expect(v.getByText("План купить молоко и хлеб")).toBeTruthy();
  expect(Speech.start).not.toHaveBeenCalled();
  fireEvent.press(v.getByLabelText("Остановить диктовку"));
  expect(mockSession.stop).toHaveBeenCalledTimes(1);
  act(() => mockCallbacks.end!());
  expect(v.getByLabelText("Голосовой ввод")).toBeTruthy();
});
test("when Google system dialog is unavailable, it never silently switches to TinyASR", async () => {
  mockVoiceChoice.current = "system";
  (launchAndroidVoiceActivity as jest.Mock).mockRejectedValueOnce(new Error("ActivityNotFoundException"));
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("Системная диктовка недоступна")));
  expect(startTinyASRDictation).not.toHaveBeenCalled();
  expect(Speech.start).not.toHaveBeenCalled();
  v.unmount();
});

test("TinyASR automatically finalizes after silence; clearing the input ignores late transcripts", async () => {
  const changed = jest.fn();
  const v = render(<VoiceInput value="План" onChange={changed} onError={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(startTinyASRDictation).toHaveBeenCalled());
  act(() => mockCallbacks.finishing!());
  expect(v.getByLabelText("Прервать распознавание последней фразы")).toBeTruthy();
  act(() => mockCallbacks.text!("купить хлеб"));
  expect(changed).toHaveBeenLastCalledWith("План купить хлеб");
  v.unmount();
  act(() => mockCallbacks.text!("старый результат"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect((startTinyASRDictation as jest.Mock).mock.calls[0][3].signal.aborted).toBe(true);
});

test("editing an interim TinyASR result aborts decoding and protects a new session", async () => {
  const props = { onChange: jest.fn(), onError: jest.fn() };
  const v = render(<VoiceInput value="У пруда" {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(v.getByLabelText("Остановить диктовку")).toBeTruthy());
  const late = mockCallbacks.text!;
  act(() => late("утки"));
  v.rerender(<VoiceInput value="У пруда утки" {...props} />);
  expect(mockSession.stop).not.toHaveBeenCalled();
  v.rerender(<VoiceInput value="У пруда цапли" {...props} />);
  expect(mockSession.stop).toHaveBeenCalledTimes(1);
  expect((startTinyASRDictation as jest.Mock).mock.calls[0][3].signal.aborted).toBe(true);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(v.getByLabelText("Остановить диктовку")).toBeTruthy());
  act(() => late("утки и гуси"));
  act(() => mockCallbacks.text!("на рассвете"));
  expect(props.onChange.mock.calls).toEqual([["У пруда утки"], ["У пруда цапли на рассвете"]]);
  expect(props.onError).not.toHaveBeenCalled();
});
