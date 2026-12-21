import React from "react";
import { Alert, AppState, Platform, Text } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { ExpoSpeechRecognitionModule as Speech } from "expo-speech-recognition";
import { VoiceInput } from "../components/VoiceInput";
import { MAX_USER_PROMPT_CHARS } from "../direct-agent/limits";
import { hasOnlineSpeechConsent } from "../media/voice-engine";
import { launchAndroidVoiceActivity } from "../media/android-voice-activity";

const mockChoice: { current: "system" | "whisper" } = { current: "system" };
jest.mock("@react-navigation/native", () => ({ useFocusEffect: (cb: any) => require("react").useEffect(cb, [cb]) }));
jest.mock("../security/native-interaction", () => ({ withNativeInteraction: (fn: any) => fn(), nativeInteractionActive: () => false }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../media/voice-engine", () => ({
  useVoiceEngine: () => ({ loaded: true, preference: mockChoice.current, saving: false, error: "" }),
  resolveVoiceEngine: (preference: string) => preference === "whisper" ? "whisper" : "system",
  hasOnlineSpeechConsent: jest.fn(async () => true),
  grantOnlineSpeechConsent: jest.fn(async () => {}),
}));
jest.mock("../media/whisper", () => ({
  useWhisperStatus: () => ({ state: "absent" }),
  startWhisperDictation: jest.fn(),
}));
jest.mock("../media/android-voice-activity", () => ({
  launchAndroidVoiceActivity: jest.fn(),
}));
const mockEvents: Record<string, (v: any) => void> = {};
jest.mock("expo-speech-recognition", () => ({
  useSpeechRecognitionEvent: (name: string, fn: any) => { mockEvents[name] = fn; },
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn(), getSpeechRecognitionServices: jest.fn(),
    getDefaultRecognitionService: jest.fn(), getPermissionsAsync: jest.fn(),
    requestPermissionsAsync: jest.fn(), start: jest.fn(), stop: jest.fn(), abort: jest.fn(),
  },
}));
beforeEach(() => {
  jest.clearAllMocks();
  mockChoice.current = "system";
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  (hasOnlineSpeechConsent as jest.Mock).mockResolvedValue(true);
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValue({ status: "canceled" });
});
function Draft({ error }: { error: (s: string) => void }) {
  const [value, setValue] = React.useState("План");
  return <><Text>{value}</Text><VoiceInput value={value} onChange={setValue} onError={error} /></>;
}

test("Google microphone immediately opens Android recognition UI, no extra questions or direct SpeechRecognizer", async () => {
  const modal = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValue({ status: "recognized", transcript: "купить продукты" });
  const v = render(<Draft error={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(v.getByText("План купить продукты")).toBeTruthy());
  expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1);
  expect(Speech.start).not.toHaveBeenCalled();
  expect(Speech.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(modal).not.toHaveBeenCalled();
  v.unmount();
  modal.mockRestore();
});

test("Google opens the system window on every press, without learning or asking again", async () => {
  const v = render(<Draft error={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(2));
  expect(Speech.start).not.toHaveBeenCalled();
  v.unmount();
});

test("canceled system window preserves the draft and shows no error", async () => {
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  expect(v.getByText("План")).toBeTruthy();
  expect(error).not.toHaveBeenCalled();
  v.unmount();
});

test("unapproved Google online speech does not open Activity or ask for consent over chat", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  (hasOnlineSpeechConsent as jest.Mock).mockResolvedValue(false);
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("Настройки → Голосовой ввод")));
  expect(launchAndroidVoiceActivity).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  v.unmount(); alert.mockRestore();
});

test("empty system result shows a short error without replacing text", async () => {
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValue({ status: "empty" });
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("не вернула текст")));
  expect(v.getByText("План")).toBeTruthy();
  v.unmount();
});

test("missing Android recognition Activity reports an error and retains the draft", async () => {
  (launchAndroidVoiceActivity as jest.Mock).mockRejectedValue(new Error("ActivityNotFoundException"));
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("Системная диктовка недоступна")));
  expect(v.getByText("План")).toBeTruthy();
  v.unmount();
});

test("late Google activity result is ignored when input unmounts", async () => {
  let complete!: (result: any) => void;
  (launchAndroidVoiceActivity as jest.Mock).mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const changed = jest.fn(), v = render(<VoiceInput value="План" onChange={changed} onError={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  v.unmount();
  await act(async () => { complete({ status: "recognized", transcript: "старый результат" }); });
  expect(changed).not.toHaveBeenCalled();
});

test("changing the engine while OS dictation is open discards its late result", async () => {
  let complete!: (result: any) => void;
  (launchAndroidVoiceActivity as jest.Mock).mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const changed = jest.fn();
  const props = { value: "План", onChange: changed, onError: jest.fn() };
  const v = render(<VoiceInput {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  mockChoice.current = "whisper";
  v.rerender(<VoiceInput {...props} />);
  await act(async () => { complete({ status: "recognized", transcript: "старый результат" }); });
  expect(changed).not.toHaveBeenCalled();
  v.unmount();
});

test("non-Android system recognition keeps its native SpeechRecognizer path without chat approval", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  (Speech.isRecognitionAvailable as jest.Mock).mockReturnValue(true);
  (Speech.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const v = render(<Draft error={jest.fn()} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(Speech.start).toHaveBeenCalledWith(expect.objectContaining({
    lang: "ru-RU", requiresOnDeviceRecognition: false,
  })));
  expect(launchAndroidVoiceActivity).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  act(() => mockEvents.end({}));
  v.unmount(); alert.mockRestore();
});

test("max-length guard does not launch system window or mutate an existing draft", () => {
  const error = jest.fn(), changed = jest.fn();
  const v = render(<VoiceInput value="полный" maxLength={6} onChange={changed} onError={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Текст слишком длинный"));
  expect(launchAndroidVoiceActivity).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  v.unmount();
});

test("editing during Android recognition invalidates the activity result", async () => {
  let complete!: (result: any) => void;
  (launchAndroidVoiceActivity as jest.Mock).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const props = { onChange: jest.fn(), onError: jest.fn() };
  const v = render(<VoiceInput value="940" {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalledTimes(1));
  v.rerender(<VoiceInput value="840" {...props} />);
  await act(async () => { complete({ status: "recognized", transcript: "рублей" }); });
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onError).not.toHaveBeenCalled();
  expect(v.getByLabelText("Голосовой ввод")).toBeTruthy();
});

test.each([true, false])("editing while consent is being read cancels pending startup (%s)", async allowed => {
  let complete!: (result: boolean) => void;
  (hasOnlineSpeechConsent as jest.Mock).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const props = { onChange: jest.fn(), onError: jest.fn(), onSetupRequired: jest.fn() };
  const v = render(<VoiceInput value="" {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  expect(hasOnlineSpeechConsent).toHaveBeenCalledTimes(1);
  v.rerender(<VoiceInput value="Новый текст" {...props} />);
  await act(async () => { complete(allowed); });
  expect(launchAndroidVoiceActivity).not.toHaveBeenCalled();
  expect(props.onSetupRequired).not.toHaveBeenCalled();
  expect(props.onError).not.toHaveBeenCalled();
});

test("dictation uses the chat limit and never silently clips a price", async () => {
  const props = { onChange: jest.fn(), onError: jest.fn() };
  const start = "А".repeat(4000);
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValue({ status: "recognized", transcript: "840" });
  const v = render(<VoiceInput value={start} {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(props.onChange).toHaveBeenCalledWith(start + " 840"));
  v.rerender(<VoiceInput value={"А".repeat(MAX_USER_PROMPT_CHARS - 3)} {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(props.onError).toHaveBeenCalledWith(expect.stringContaining("не поместилась")));
  expect(props.onChange).toHaveBeenCalledTimes(1);
});

test("a manual correction wins during system finalization", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  (Speech.isRecognitionAvailable as jest.Mock).mockReturnValue(true);
  (Speech.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  const props = { onChange: jest.fn(), onError: jest.fn() };
  const v = render(<VoiceInput value="Цена" {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(Speech.start).toHaveBeenCalled());
  act(() => mockEvents.result({ results: [{ transcript: "940" }], isFinal: false }));
  v.rerender(<VoiceInput value="Цена 940" {...props} />);
  expect(Speech.abort).not.toHaveBeenCalled();
  act(() => mockEvents.speechend({}));
  v.rerender(<VoiceInput value="Цена 840" {...props} />);
  expect(Speech.abort).toHaveBeenCalledTimes(1);
  act(() => mockEvents.result({ results: [{ transcript: "940 рублей" }], isFinal: true }));
  expect(props.onChange).toHaveBeenCalledTimes(1);
  expect(props.onChange).toHaveBeenCalledWith("Цена 940");
  expect(props.onError).not.toHaveBeenCalled();
});

test("if a final price does not fit, restore the original draft, not the interim digits", async () => {
  Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
  (Speech.isRecognitionAvailable as jest.Mock).mockReturnValue(true);
  (Speech.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  const props = { onChange: jest.fn(), onError: jest.fn(), maxLength: 7 };
  const v = render(<VoiceInput value="Цена" {...props} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(Speech.start).toHaveBeenCalled());
  act(() => mockEvents.result({ results: [{ transcript: "84" }], isFinal: false }));
  v.rerender(<VoiceInput value="Цена 84" {...props} />);
  act(() => mockEvents.result({ results: [{ transcript: "840" }], isFinal: true }));
  expect(props.onChange.mock.calls).toEqual([["Цена 84"], ["Цена"]]);
  expect(props.onError).toHaveBeenCalledWith(expect.stringContaining("не поместилась"));
  expect(Speech.abort).toHaveBeenCalledTimes(1);
});

test("oversized Android activity results preserve the existing text", async () => {
  (launchAndroidVoiceActivity as jest.Mock).mockResolvedValueOnce({ status: "too_long" });
  const error = jest.fn(), v = render(<Draft error={error} />);
  fireEvent.press(v.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("не поместилась")));
  expect(v.getByText("План")).toBeTruthy();
});
