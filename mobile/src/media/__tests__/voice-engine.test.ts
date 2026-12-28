const mockRead = jest.fn();
const mockWrite = jest.fn();
const mockDelete = jest.fn();
jest.mock("expo-secure-store", () => ({ getItemAsync: mockRead, setItemAsync: mockWrite, deleteItemAsync: mockDelete }));
let engine: typeof import("../voice-engine");
beforeEach(() => {
  jest.resetModules(); jest.clearAllMocks();
  mockRead.mockResolvedValue(null); mockWrite.mockResolvedValue(undefined);
  engine = require("../voice-engine");
});
test("automatic selection defaults to system even if TinyASR is downloaded", async () => {
  await engine.initVoiceEngine();
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, true)).toBe("system");
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, false)).toBe("system");
  await engine.setVoiceEngine("system");
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, true)).toBe("system");
  expect(mockWrite).toHaveBeenCalledWith("pia.voice.engine.v1", "system");
});
test("online Google consent is stored once and persists through a new engine instance", async () => {
  await engine.initVoiceEngine();
  expect(await engine.hasOnlineSpeechConsent()).toBe(false);
  await engine.grantOnlineSpeechConsent();
  expect(mockWrite).toHaveBeenCalledWith("pia.voice.system-online-consent.v1", "true");
  expect(await engine.hasOnlineSpeechConsent()).toBe(true);
  jest.resetModules();
  mockRead.mockResolvedValue("true");
  const fresh: typeof import("../voice-engine") = require("../voice-engine");
  expect(await fresh.hasOnlineSpeechConsent()).toBe(true);
});
test("online consent is not granted when SecureStore refuses to persist it", async () => {
  mockWrite.mockRejectedValueOnce(new Error("secure storage failed"));
  await expect(engine.grantOnlineSpeechConsent()).rejects.toThrow("secure storage failed");
  expect(await engine.hasOnlineSpeechConsent()).toBe(false);
});
test.each(["system", "tinyasr"] as const)("%s is restored after an app restart, independently of model availability", async value => {
  mockRead.mockResolvedValue(value);
  await engine.initVoiceEngine();
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, true)).toBe(value);
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, false)).toBe(value);
});
test("rapid selections are saved in order and the last choice wins", async () => {
  let complete!: () => void;
  mockWrite.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
  const first = engine.setVoiceEngine("system");
  const second = engine.setVoiceEngine("tinyasr");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(mockWrite).toHaveBeenCalledTimes(1);
  complete(); await Promise.all([first, second]);
  expect(mockWrite.mock.calls.map(c => c[1])).toEqual(["system", "tinyasr"]);
  expect(engine.getVoiceEngine()).toMatchObject({ preference: "tinyasr", saving: false });
});
test("a failed save preserves the previous engine and can be retried", async () => {
  mockRead.mockResolvedValue("tinyasr"); await engine.initVoiceEngine();
  mockWrite.mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(engine.setVoiceEngine("system")).rejects.toThrow("сохранить");
  expect(engine.getVoiceEngine()).toMatchObject({ preference: "tinyasr", saving: false });
  expect(engine.getVoiceEngine().error).toContain("сохранить");
  await engine.setVoiceEngine("system");
  expect(engine.getVoiceEngine()).toMatchObject({ preference: "system", saving: false, error: "" });
});
test("an unreadable preference is reported and an explicit choice repairs it", async () => {
  mockRead.mockRejectedValueOnce(new Error("cannot read")); await engine.initVoiceEngine();
  expect(engine.getVoiceEngine().error).toContain("прочитать");
  await engine.setVoiceEngine("tinyasr");
  expect(engine.getVoiceEngine()).toMatchObject({ preference: "tinyasr", loaded: true, error: "" });
});

test("if the last queued selection fails, the previous successful write remains the active engine", async () => {
  mockRead.mockResolvedValue("tinyasr");
  mockWrite.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("failed second write"));
  const first = engine.setVoiceEngine("system");
  const second = engine.setVoiceEngine("tinyasr");
  await first; await expect(second).rejects.toThrow("сохранить");
  expect(engine.getVoiceEngine()).toMatchObject({ preference: "system", saving: false });
});

test("improve button is available for TinyASR only, not Google or automatic system recognition", () => {
  expect(engine.showDraftImprove("tinyasr")).toBe(true);
  expect(engine.showDraftImprove("system")).toBe(false);
  expect(engine.showDraftImprove("auto")).toBe(false);
});

test("a revoked online consent is asked for again at once", async () => {
  await engine.grantOnlineSpeechConsent();
  await engine.revokeOnlineSpeechConsent();
  expect(await engine.hasOnlineSpeechConsent()).toBe(false);
  expect(mockDelete).toHaveBeenCalledWith("pia.voice.system-online-consent.v1");
});

test("upgrading a local preference cannot silently enable online dictation", async () => {
  mockRead.mockResolvedValue("whisper");
  await engine.initVoiceEngine();
  expect(engine.getVoiceEngine().preference).toBe("tinyasr");
  expect(engine.resolveVoiceEngine(engine.getVoiceEngine().preference, false)).toBe("tinyasr");
});
