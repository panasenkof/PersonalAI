import React from "react";
import { AppState, Platform } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import * as LocalAuthentication from "expo-local-authentication";
import { AppLock } from "../../security/AppLock";
import { NoteAiEditor } from "../NoteAiEditor";
import { editNote } from "../../direct-agent/edit-note";
import { launchAndroidVoiceActivity } from "../../media/android-voice-activity";
import type { AndroidVoiceActivityResult } from "../../media/android-voice-activity";

// Real AppLock, BottomSheet, VoiceInput and native-interaction: the defect was between them.
jest.mock("expo-local-authentication", () => ({ getEnrolledLevelAsync: jest.fn(async () => 3), authenticateAsync: jest.fn(async () => ({ success: true })),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 } }));
jest.mock("../../security/active-profile", () => ({ savedMemoryProfile: async () => "guest" }));
const mockSession: ((unlocked: boolean) => void)[] = [];
jest.mock("../../local-memory/storage", () => ({ authenticateExistingMemory: jest.fn(async () => false), authorizeLocalMemorySession: jest.fn(),
  revokeLocalMemorySession: jest.fn(() => mockSession.forEach(cb => cb(false))), closeLocalMemory: jest.fn(async () => {}),
  onLocalMemorySessionChange: (cb: any) => { mockSession.push(cb); return () => { mockSession.splice(mockSession.indexOf(cb), 1); }; } }));
jest.mock("../FloatingBrand", () => ({ FloatingBrand: () => null }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children }));
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => true, useFocusEffect: (cb: any) => require("react").useEffect(cb, [cb]) }));
jest.mock("../../direct-agent/edit-note", () => ({ editNote: jest.fn() }));
jest.mock("../../direct-agent/settings", () => ({ loadDirectSettings: jest.fn(async () => ({})) }));
jest.mock("../../media/voice-engine", () => ({ useVoiceEngine: () => ({ loaded: true, preference: "system", saving: false, error: "" }),
  resolveVoiceEngine: () => "system", hasOnlineSpeechConsent: async () => true }));
jest.mock("../../media/tinyasr", () => ({ useTinyASRStatus: () => ({ state: "absent" }), startTinyASRDictation: jest.fn() }));
jest.mock("../../media/android-voice-activity", () => ({ launchAndroidVoiceActivity: jest.fn() }));
jest.mock("expo-speech-recognition", () => ({ useSpeechRecognitionEvent: () => {}, ExpoSpeechRecognitionModule: { abort: jest.fn() } }));

const COMMAND = "Команда для редактирования заметки";
let state = "active";
const listeners = new Map<string, Set<(v: any) => void>>();
let finish!: (result: AndroidVoiceActivityResult) => void;
beforeEach(() => {
  jest.clearAllMocks(); state = "active"; listeners.clear(); mockSession.length = 0;
  Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
  Object.defineProperty(AppState, "currentState", { get: () => state, configurable: true });
  jest.spyOn(AppState, "addEventListener").mockImplementation((event: any, cb: any) => {
    const set = listeners.get(event) || new Set(); listeners.set(event, set.add(cb));
    return { remove: () => { set.delete(cb); } } as any;
  });
  (launchAndroidVoiceActivity as jest.Mock).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
});
const change = (next: string) => act(async () => { state = next; [...listeners.get("change")!].forEach(cb => cb(next)); });
function open() {
  const onClose = jest.fn();
  function Screen() {
    const [shown, setShown] = React.useState(true);
    const close = React.useCallback(() => { onClose(); setShown(false); }, []);
    return shown ? <NoteAiEditor profile="p" draft={{ title: "Чай", body: "Зелёный" }} allowed onApply={jest.fn()} onClose={close} /> : null;
  }
  return { onClose, view: render(<AppLock><Screen /></AppLock>) };
}
async function dictate(view: ReturnType<typeof render>) {
  await waitFor(() => view.getByLabelText(COMMAND));
  fireEvent.changeText(view.getByLabelText(COMMAND), "Сделай");
  fireEvent.press(view.getByLabelText("Голосовой ввод"));
  await waitFor(() => expect(launchAndroidVoiceActivity).toHaveBeenCalled());
  await change("background");
  expect(view.queryByLabelText(COMMAND)).toBeNull(); // still covered while the system window is on top
}

test("the system speech window returns its text to the open AI sheet and the edit runs", async () => {
  (editNote as jest.Mock).mockResolvedValue({ title: "Чай", body: "Короче" });
  const { view, onClose } = open();
  await dictate(view);
  await change("active");
  await act(async () => finish({ status: "recognized", transcript: "короче" }));
  await waitFor(() => expect(view.getByLabelText(COMMAND).props.value).toBe("Сделай короче"));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.press(view.getByLabelText("Запросить правку ИИ"));
  await waitFor(() => expect(view.getByTestId("note-ai-preview").props.children).toBe("Короче"));
  expect((editNote as jest.Mock).mock.calls[0][2]).toBe("Сделай короче");
});

test("a result delivered before Android reports the app active is kept as well", async () => {
  const { view } = open();
  await dictate(view);
  await act(async () => finish({ status: "recognized", transcript: "короче" }));
  await change("active");
  await waitFor(() => expect(view.getByLabelText(COMMAND).props.value).toBe("Сделай короче"));
});

test("canceled speech keeps the sheet and the typed command", async () => {
  const { view, onClose } = open();
  await dictate(view);
  await change("active");
  await act(async () => finish({ status: "canceled" }));
  await waitFor(() => expect(view.getByLabelText(COMMAND).props.value).toBe("Сделай"));
  expect(onClose).not.toHaveBeenCalled();
});

test("locking the app during dictation closes the sheet and drops the late result", async () => {
  const { view, onClose } = open();
  await dictate(view);
  await act(async () => mockSession.slice().forEach(cb => cb(false)));
  expect(onClose).toHaveBeenCalled();
  await change("active");
  await act(async () => finish({ status: "recognized", transcript: "короче" }));
  expect(view.queryByLabelText(COMMAND)).toBeNull();
});
