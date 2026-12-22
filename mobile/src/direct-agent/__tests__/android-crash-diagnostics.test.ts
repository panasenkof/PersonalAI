import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import { clearAndroidCrashHistory, readAndroidCrashHistory } from "../android-crash-diagnostics";

jest.mock("expo-modules-core", () => ({
  ...jest.requireActual("expo-modules-core"), requireOptionalNativeModule: jest.fn(),
}));
jest.mock("expo-file-system", () => ({}));
jest.mock("expo-sharing", () => ({}));

const row = { timestamp: 12345, reason: "java", status: 1, importance: 100, description: "private" };
const snapshot = { reports: [row], revision: "12345:8:4|", hasFiles: true };
const bridge = { crashHistory: jest.fn(), clearCrashHistory: jest.fn(), getCrashReport: jest.fn() };

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.clearAllMocks();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(bridge);
  bridge.crashHistory.mockReturnValue(snapshot);
  bridge.clearCrashHistory.mockResolvedValue(true);
});
afterEach(() => { jest.restoreAllMocks(); });

test("clears the confirmed native scope without loading or exporting report bodies", async () => {
  const history = readAndroidCrashHistory();
  expect(history).toEqual(snapshot);
  expect(requireOptionalNativeModule).toHaveBeenCalledWith("PersaiCrashDiagnostics");
  expect(bridge.clearCrashHistory).not.toHaveBeenCalled();
  await clearAndroidCrashHistory(history!.revision);
  expect(bridge.clearCrashHistory).toHaveBeenCalledWith(snapshot.revision);
  expect(bridge.getCrashReport).not.toHaveBeenCalled();
});

test("stale confirmation and missing acknowledgement cannot report success", async () => {
  bridge.clearCrashHistory.mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
  await expect(clearAndroidCrashHistory(snapshot.revision)).rejects.toThrow("ANDROID_CRASHES_CHANGED");
  await expect(clearAndroidCrashHistory(snapshot.revision)).rejects.toThrow("android_crash_clear_failed");
});

test("an invalid list cannot be presented for clearing", () => {
  bridge.crashHistory.mockReturnValueOnce({...snapshot, reports: [row, {...row, timestamp: -1}]});
  expect(readAndroidCrashHistory).toThrow("invalid_android_crash");
  bridge.crashHistory.mockReturnValueOnce({...snapshot, revision: ""});
  expect(readAndroidCrashHistory).toThrow("invalid_android_crash_list");
  expect(bridge.clearCrashHistory).not.toHaveBeenCalled();
});

test("missing native crash diagnostics cannot delete any other data", async () => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
  expect(readAndroidCrashHistory()).toBeNull();
  await expect(clearAndroidCrashHistory("any")).rejects.toThrow("system_crash_diagnostics_unavailable");
  expect(bridge.clearCrashHistory).not.toHaveBeenCalled();
});
