import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { DiagnosticLogsScreen } from "../screens/DiagnosticLogsScreen";
import { deleteDiagnosticFiles, getDiagnosticSettings, listDiagnosticFiles, setDiagnosticSettings } from "../direct-agent/diagnostics";
import { clearAndroidCrashHistory, readAndroidCrashHistory, shareAndroidCrashReport } from "../direct-agent/android-crash-diagnostics";

let mockProfile = "guest";
let mockFiles: Array<{ name: string; size: number }> = [];
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
  useFocusEffect: (cb: () => void | (() => void)) => require("react").useEffect(cb, [cb]),
}));
jest.mock("react-native-safe-area-context", () => {
  const React = require("react");
  const context = React.createContext({ top: 24, bottom: 24, left: 0, right: 0 });
  return {
    useSafeAreaInsets: () => React.useContext(context),
    SafeAreaProvider: ({ children }: any) => React.createElement(context.Provider, { value: { top: 24, bottom: 48, left: 0, right: 0 } }, children),
  };
});
jest.mock("../profile/ProfileContext", () => ({ useProfile: () => mockProfile }));
jest.mock("../direct-agent/diagnostics", () => ({
  DEFAULT_DIAGNOSTICS: { enabled: false, includeContent: false },
  deleteDiagnosticFiles: jest.fn(),
  getDiagnosticSettings: jest.fn(),
  listDiagnosticFiles: jest.fn(),
  setDiagnosticSettings: jest.fn(),
  shareDiagnosticFile: jest.fn(),
}));
jest.mock("../direct-agent/android-crash-diagnostics", () => ({
  readAndroidCrashHistory: jest.fn(),
  clearAndroidCrashHistory: jest.fn(),
  shareAndroidCrashReport: jest.fn(async () => {}),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockProfile = "guest";
  mockFiles = [
    { name: "diagnostic-1.jsonl", size: 1024 },
    { name: "diagnostic-2.jsonl", size: 2048 },
  ];
  (getDiagnosticSettings as jest.Mock).mockResolvedValue({ enabled: false, includeContent: false });
  (setDiagnosticSettings as jest.Mock).mockImplementation(async (_profile, next) => {
    (getDiagnosticSettings as jest.Mock).mockResolvedValue(next);
  });
  (readAndroidCrashHistory as jest.Mock).mockReturnValue({reports:[],revision:"empty",hasFiles:false});
  (clearAndroidCrashHistory as jest.Mock).mockImplementation(async () => {
    (readAndroidCrashHistory as jest.Mock).mockReturnValue({reports:[],revision:"cleared",hasFiles:false});
  });
  (listDiagnosticFiles as jest.Mock).mockImplementation(async () => mockFiles);
  (deleteDiagnosticFiles as jest.Mock).mockImplementation(async () => { mockFiles = []; });
});

const recording = "Записывать диагностику";
const warning = "Записывать вопросы и ответы?";
// Android's native Switch exposes "on", iOS exposes "value".
function recordingEnabled(view: ReturnType<typeof render>) {
  const { on, value } = view.getByLabelText(recording).props;
  return on ?? value;
}

test("full logging needs confirmation on each activation and stops without deleting existing files", async () => {
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  const toggle = () => view.getByLabelText(recording);
  fireEvent(toggle(), "valueChange", true);
  expect(view.getByText(/памяти, прошлых чатов и входящих/)).toBeTruthy();
  fireEvent.press(view.getByLabelText("Отмена"));
  expect(setDiagnosticSettings).not.toHaveBeenCalled();
  expect(recordingEnabled(view)).toBe(false);
  fireEvent(toggle(), "valueChange", true);
  fireEvent.press(view.getByLabelText("Включить запись"));
  await waitFor(() => expect(recordingEnabled(view)).toBe(true));
  expect(view.queryByText(/Запись полных вопросов и ответов включена/)).toBeNull();
  expect(view.queryByText(/Действует прежний режим/)).toBeNull();
  expect(setDiagnosticSettings).toHaveBeenCalledWith("guest", {enabled:true, includeContent:true, answerConsent:true});
  fireEvent(toggle(), "valueChange", false);
  await waitFor(() => expect(recordingEnabled(view)).toBe(false));
  expect(setDiagnosticSettings).toHaveBeenLastCalledWith("guest", {enabled:false, includeContent:false});
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
  fireEvent(toggle(), "valueChange", true);
  expect(view.getByText(warning)).toBeTruthy();
  expect(setDiagnosticSettings).toHaveBeenCalledTimes(2);
});

test.each([true,false])("existing diagnostics ask before expanding collection (content %s)", async includeContent => {
  (getDiagnosticSettings as jest.Mock).mockResolvedValue({enabled:true,includeContent});
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText(warning));
  fireEvent.press(view.getByLabelText("Оставить как было"));
  expect(setDiagnosticSettings).not.toHaveBeenCalled();
  expect(view.getByText(/Действует прежний режим/)).toBeTruthy();
  expect(recordingEnabled(view)).toBe(true);
});

test("pending consent cannot follow a profile change", async () => {
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent(view.getByLabelText(recording), "valueChange", true);
  expect(view.getByText(warning)).toBeTruthy();
  mockProfile = "second";
  view.rerender(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  expect(view.queryByText(warning)).toBeNull();
  expect(setDiagnosticSettings).not.toHaveBeenCalled();
});

test("failed consent write leaves the switch off and reports the error", async () => {
  (setDiagnosticSettings as jest.Mock).mockRejectedValueOnce(new Error("storage unavailable"));
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent(view.getByLabelText(recording), "valueChange", true);
  fireEvent.press(view.getByLabelText("Включить запись"));
  await waitFor(() => view.getByText(/Операция с журналом не выполнена/));
  expect(recordingEnabled(view)).toBe(false);
});

test("deletion has a contextual Nebula button, file count, safe cancel and separate irreversible action", async () => {
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText("Удалить все журналы"));
  expect(view.getByText("Удалить журналы?")).toBeTruthy();
  expect(view.getByText(/Файлов диагностики для удаления: 2/)).toBeTruthy();
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
  fireEvent.press(view.getByLabelText("Оставить журналы"));
  expect(view.queryByText("Удалить журналы?")).toBeNull();
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();

  fireEvent.press(view.getByLabelText("Удалить все журналы"));
  fireEvent.press(view.getByLabelText("Удалить журналы"));
  await waitFor(() => expect(deleteDiagnosticFiles).toHaveBeenCalledTimes(1));
  expect(deleteDiagnosticFiles).toHaveBeenCalledWith("guest");
  await waitFor(() => view.getByText("Журналы (0)"));
});

test("a new diagnostic file requires a fresh confirmation instead of deleting an outdated scope", async () => {
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText("Удалить все журналы"));
  mockFiles = [...mockFiles, { name: "diagnostic-3.jsonl", size: 1024 }];
  fireEvent.press(view.getByLabelText("Удалить журналы"));
  await waitFor(() => view.getByText("Журналы (3)"));
  expect(view.getByText(/Список журналов изменился/)).toBeTruthy();
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
});

test("switching profile closes a pending destructive confirmation without deleting files", async () => {
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText("Удалить все журналы"));
  mockProfile = "second";
  view.rerender(<DiagnosticLogsScreen />);
  await waitFor(() => expect(view.queryByText("Удалить журналы?")).toBeNull());
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
});

test("native crash appears locally but export starts only after explicit sharing", async () => {
  const crash = { timestamp: 1794751200000, reason: "native", status: 6, importance: 100, description: "SIGABRT" };
  (readAndroidCrashHistory as jest.Mock).mockReturnValue({reports:[crash],revision:"native",hasFiles:false});
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Сбои Android (1)"));
  expect(shareAndroidCrashReport).not.toHaveBeenCalled();
  fireEvent.press(view.getByLabelText("Поделиться отчётом Android " + crash.timestamp));
  await waitFor(() => expect(shareAndroidCrashReport).toHaveBeenCalledTimes(1));
  expect((shareAndroidCrashReport as jest.Mock).mock.calls[0][0]).toEqual(crash);
});

test("Java crashes remain visible and export only upon explicit tap", async () => {
  const crash = { timestamp: 1794805594441, reason: "java", status: 0, importance: 100, description: "crash" };
  (readAndroidCrashHistory as jest.Mock).mockReturnValue({reports:[crash],revision:"java",hasFiles:true});
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Сбои Android (1)"));
  expect(view.getByText(/Ошибка Java/)).toBeTruthy();
  expect(shareAndroidCrashReport).not.toHaveBeenCalled();
  fireEvent.press(view.getByLabelText("Поделиться отчётом Android " + crash.timestamp));
  await waitFor(() => expect(shareAndroidCrashReport).toHaveBeenCalledTimes(1));
  expect((shareAndroidCrashReport as jest.Mock).mock.calls[0][0]).toEqual(crash);
});

const clearCrashes = "Очистить сбои Android";
const recent = {reports:[{timestamp:12345,reason:"anr",status:0,importance:100,description:"fixture"}],
  revision:"one",hasFiles:true};

test("clearing Android crashes requires confirmation and leaves chat logs and recording alone", async () => {
  (readAndroidCrashHistory as jest.Mock).mockReturnValue(recent);
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText(clearCrashes));
  expect(view.getByText(/Системная история Android, журналы диалогов и заметки сохранятся/)).toBeTruthy();
  fireEvent.press(view.getByLabelText("Оставить сбои"));
  expect(clearAndroidCrashHistory).not.toHaveBeenCalled();
  fireEvent.press(view.getByLabelText(clearCrashes));
  fireEvent.press(view.getByLabelText("Очистить список"));
  await waitFor(() => view.getByText("Сбои Android (0)"));
  expect(clearAndroidCrashHistory).toHaveBeenCalledTimes(1);
  expect(clearAndroidCrashHistory).toHaveBeenCalledWith("one");
  expect(view.queryByLabelText(clearCrashes)).toBeNull();
  expect(view.getByText("Журналы (2)")).toBeTruthy();
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
  expect(setDiagnosticSettings).not.toHaveBeenCalled();
  expect(shareAndroidCrashReport).not.toHaveBeenCalled();
});

test("a stale crash confirmation refreshes the list without removing the new report", async () => {
  (readAndroidCrashHistory as jest.Mock).mockReturnValue(recent);
  (clearAndroidCrashHistory as jest.Mock).mockRejectedValueOnce(new Error("ANDROID_CRASHES_CHANGED"));
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText(clearCrashes));
  (readAndroidCrashHistory as jest.Mock).mockReturnValue({revision:"two",hasFiles:true,
    reports:[...recent.reports,{...recent.reports[0],timestamp:67890}]});
  fireEvent.press(view.getByLabelText("Очистить список"));
  await waitFor(() => view.getByText(/Список сбоев изменился/));
  expect(view.getByText("Сбои Android (2)")).toBeTruthy();
  expect(clearAndroidCrashHistory).toHaveBeenCalledWith("one");
  expect(view.queryByText("Список сбоев в PersAI очищен.")).toBeNull();
});

test("private files can be cleared without Android system rows, with retry on storage error", async () => {
  (readAndroidCrashHistory as jest.Mock).mockReturnValue({...recent,reports:[]});
  (clearAndroidCrashHistory as jest.Mock).mockRejectedValueOnce(new Error("storage"));
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText(clearCrashes));
  fireEvent.press(view.getByLabelText("Очистить список"));
  await waitFor(() => view.getByText(/Не удалось очистить все сбои Android/));
  fireEvent.press(view.getByLabelText(clearCrashes));
  fireEvent.press(view.getByLabelText("Очистить список"));
  await waitFor(() => view.getByText("Список сбоев пуст."));
  expect(deleteDiagnosticFiles).not.toHaveBeenCalled();
});

test("a crash confirmation expires when the profile changes and cannot clear another profile", async () => {
  (readAndroidCrashHistory as jest.Mock).mockReturnValue(recent);
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  fireEvent.press(view.getByLabelText(clearCrashes));
  mockProfile = "second";
  view.rerender(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  expect(view.queryByText("Очистить сбои Android?")).toBeNull();
  expect(clearAndroidCrashHistory).not.toHaveBeenCalled();
});

test("unavailable Android history does not prevent clearing the separate diagnostic logs", async () => {
  (readAndroidCrashHistory as jest.Mock).mockReturnValue(null);
  const view = render(<DiagnosticLogsScreen />);
  await waitFor(() => view.getByText("Журналы (2)"));
  expect(view.queryByLabelText(clearCrashes)).toBeNull();
  fireEvent.press(view.getByLabelText("Удалить все журналы"));
  fireEvent.press(view.getByLabelText("Удалить журналы"));
  await waitFor(() => view.getByText("Журналы (0)"));
  expect(clearAndroidCrashHistory).not.toHaveBeenCalled();
});
