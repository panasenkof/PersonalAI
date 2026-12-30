import { testConnection } from "../../test-support/connection";
import * as SecureStore from "expo-secure-store";
import { resetSettings } from "../reset";
import { loadModelCallLimit, saveModelCallLimit } from "../../direct-agent/agent-preferences";
import { saveTransferPrompts, transferPrompts } from "../../direct-agent/transfer-prompts";
import { getDiagnosticSettings, setDiagnosticSettings } from "../../direct-agent/diagnostics";
import { calendarAccess, saveCalendarAccess } from "../../calendar/access";
import { DEFAULT_MODEL_CALL_LIMIT } from "../../direct-agent/limits";
import { loadDirectConnections, saveDirectConnections } from "../../direct-agent/settings";
import { loadMediaPreferences, saveMediaPreferences } from "../../media/preferences";
import { getVoiceEngine, grantOnlineSpeechConsent, hasOnlineSpeechConsent, setVoiceEngine } from "../../media/voice-engine";
import { inspectTelegramBot, saveVerifiedBot } from "../../telegram/bot-settings";
import { inspectTelegramApiCredentials, loadTelegramSyncMode, saveTelegramApiCredentials, saveTelegramSyncMode } from "../../telegram/settings";
import { setupFlags, updateFlags } from "../preferences";

const mockForget = jest.fn(async (_profile: string) => {});
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(), WHEN_UNLOCKED_THIS_DEVICE_ONLY: "device" }));
jest.mock("../../telegram/account", () => ({ forgetTelegramAccount: (p: string, _guard: () => void) => mockForget(p) }));
jest.mock("../../media/model-backup-recovery", () => ({ saveRecoveryModels: jest.fn(async () => {}) }));
jest.mock("../../local-memory/repository", () => ({ localMemoryRepository: jest.fn() }));
jest.mock("../../design/nebula/visualPreference", () => ({ readAppearance: async () => ({ mode: "static" }), writeAppearance: jest.fn(async () => {}) }));

let mockId = 0;
jest.mock("expo-crypto", () => ({ ...jest.requireActual("expo-crypto"), randomUUID: () => "generation-" + (++mockId) }));
const vault = new Map<string, string>();
// Keys that no reset may touch: the database key, the profile and downloaded models.
const kept = { "pia.local-memory.sqlcipher.app-session.v3.guest": "db", "pia.profile.v1": "guest", "pia.tinyasr.model.v1": "{}" };
beforeEach(async () => {
  jest.clearAllMocks(); vault.clear();
  for (const [key, value] of Object.entries(kept)) vault.set(key, value);
  (SecureStore.getItemAsync as jest.Mock).mockImplementation(async (key: string) => vault.get(key) ?? null);
  (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (key: string, value: string) => { vault.set(key, value); });
  (SecureStore.deleteItemAsync as jest.Mock).mockImplementation(async (key: string) => { vault.delete(key); });
  await saveDirectConnections("guest", { activeId: "one", connections: [{ ...testConnection("openai-compatible", "one"), apiKey: "model-secret" }] });
  await saveMediaPreferences("guest", { mode: "online", connectionId: "one" });
  await saveModelCallLimit("guest", DEFAULT_MODEL_CALL_LIMIT + 1);
  await saveTransferPrompts("guest", "none");
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["7"] });
  await setDiagnosticSettings("guest", { enabled: true, includeContent: true });
  await setVoiceEngine("tinyasr"); await grantOnlineSpeechConsent();
  await updateFlags("guest", () => ({ intro: "done", seen: ["photo"] }));
  await saveVerifiedBot("guest", "12345678:" + "a".repeat(35), { id: 12345678, username: "test_bot" });
  await saveTelegramSyncMode("guest", "on_open");
  await saveTelegramApiCredentials("guest", "12345", "a".repeat(32));
});

test("every owner returns to its first-launch value and nothing secret is left", async () => {
  expect(await resetSettings("guest", () => {})).toEqual([]);
  expect((await loadDirectConnections("guest")).connections.every(c => !c.apiKey)).toBe(true);
  expect(await loadMediaPreferences("guest")).toEqual({ mode: "device", connectionId: "" });
  expect(await loadModelCallLimit("guest")).toBe(DEFAULT_MODEL_CALL_LIMIT);
  expect(transferPrompts("guest")).toBe("all");
  expect(calendarAccess("guest")).toEqual({ enabled: false, closedCalendarIds: [] });
  expect(await getDiagnosticSettings("guest")).toEqual({ enabled: false, includeContent: false });
  expect(getVoiceEngine().preference).toBe("system");
  expect(await hasOnlineSpeechConsent()).toBe(false);
  expect(await setupFlags("guest")).toEqual({ intro: "done" });
  expect((await inspectTelegramBot("guest")).configured).toBe(false);
  expect(await loadTelegramSyncMode("guest")).toBe("manual");
  expect((await inspectTelegramApiCredentials("guest")).configured).toBe(false);
  expect(Object.fromEntries([...vault].filter(([key]) => key in kept))).toEqual(kept);
  expect([...vault.values()].join()).not.toMatch(/model-secret|12345678:/);
});
test("an unconfirmed logout is reported, the rest is reset and the logout can be repeated", async () => {
  mockForget.mockRejectedValueOnce(new Error("tdlib_request_timeout"));
  expect(await resetSettings("guest", () => {})).toEqual(["вход в Telegram"]);
  expect((await inspectTelegramBot("guest")).configured).toBe(false);
  expect((await inspectTelegramApiCredentials("guest")).configured).toBe(true);
  expect(await resetSettings("guest", () => {})).toEqual([]);
  expect((await inspectTelegramApiCredentials("guest")).configured).toBe(false);
});

test("a lock during Telegram logout preserves credentials and stops the reset", async () => {
  let active = true;
  mockForget.mockImplementationOnce(async () => { active = false; });
  await expect(resetSettings("guest", () => { if (!active) throw new Error("application_locked"); }))
    .rejects.toThrow("application_locked");
  expect((await inspectTelegramApiCredentials("guest")).configured).toBe(true);
});
