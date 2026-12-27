import { requireOptionalNativeModule } from "expo-modules-core";
import { transcribeOnDevice } from "../device-speech";
import { cancelGoogleSpeechDownload, downloadGoogleSpeech, getGoogleSpeechStatus, refreshGoogleSpeech } from "../google-speech";
import { decodeSpeech, speechParts, wavBytes, withWavFile } from "../speech-wav";
import { getWhisperStatus, transcribeAudioFile } from "../whisper";

jest.mock("expo-modules-core", () => ({ ...jest.requireActual("expo-modules-core"), requireOptionalNativeModule: jest.fn() }));
jest.mock("expo-file-system", () => ({}));
jest.mock("expo-crypto", () => ({}));
jest.mock("../speech-wav", () => ({ ...jest.requireActual("../speech-wav"), decodeSpeech: jest.fn(), withWavFile: jest.fn() }));
jest.mock("../whisper", () => ({ initWhisper: jest.fn(), getWhisperStatus: jest.fn(), transcribeAudioFile: jest.fn() }));
const google = { status: jest.fn(), download: jest.fn(), transcribe: jest.fn(), cancel: jest.fn() };

beforeEach(() => {
  jest.resetAllMocks();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(google);
  google.status.mockResolvedValue("available");
  (decodeSpeech as jest.Mock).mockResolvedValue(new Float32Array(1600));
  (withWavFile as jest.Mock).mockImplementation((_samples, use) => use("file:///cache/temporary.wav"));
  (getWhisperStatus as jest.Mock).mockReturnValue({ state: "ready" });
  (transcribeAudioFile as jest.Mock).mockResolvedValue("От Whisper");
});

test("Google reads first and Whisper is not started", async () => {
  google.transcribe.mockResolvedValue(" Купить молоко ");
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "Купить молоко", producer: "mlkit-genai-speech" });
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("basic Russian recognition is used while the advanced download is offered", async () => {
  google.status.mockResolvedValue("upgrade");
  google.transcribe.mockResolvedValue("Встреча");
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "Встреча", producer: "mlkit-genai-speech" });
  expect(getGoogleSpeechStatus()).toMatchObject({ state: "ready", upgradeAvailable: true });
  expect(google.download).not.toHaveBeenCalled();
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test.each(["absent", "unsupported"])("with Google %s Whisper reads", async state => {
  google.status.mockResolvedValue(state);
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "От Whisper", producer: "local-whisper",
    speechNotice: expect.stringContaining(state === "absent" ? "не скачана" : "недоступно") });
  expect(google.transcribe).not.toHaveBeenCalled();
});
test.each(["empty","input"])("an %s result gets one local WAV attempt, with no Whisper or upload", async reason => {
  if (reason === "empty") google.transcribe.mockResolvedValueOnce("  ");
  else google.transcribe.mockRejectedValueOnce({ code: "E_SPEECH_INPUT" });
  google.transcribe.mockResolvedValueOnce("Ровно девятьсот");
  const result = await transcribeOnDevice("file:///voice.m4a");
  expect(result).toMatchObject({ text: "Ровно девятьсот", producer: "mlkit-genai-speech", speechNotice: expect.stringContaining("WAV") });
  expect(google.transcribe.mock.calls).toEqual([["file:///voice.m4a"], ["file:///cache/temporary.wav"]]);
  expect(decodeSpeech).toHaveBeenCalledTimes(1);
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("empty responses never overwrite the fallback text or change its input", async () => {
  google.transcribe.mockResolvedValue("");
  const result = await transcribeOnDevice("file:///voice.m4a");
  expect(result).toMatchObject({ producer: "local-whisper", text: "От Whisper", speechNotice: expect.stringContaining("не вернул текст") });
  expect(google.transcribe).toHaveBeenCalledTimes(2);
  expect(transcribeAudioFile).toHaveBeenCalledWith("file:///voice.m4a", undefined);
});
test.each([["E_SPEECH_MLKIT_30","фонов"],["E_SPEECH_MLKIT_9","занят"],["E_SPEECH_MLKIT_333","333"],["E_SPEECH_BUSY","занят"]])(
  "Google failure %s is explained without retrying or disclosing native messages", async (code, expected) => {
    google.transcribe.mockRejectedValue({ code, message: "private file:///personal.m4a" });
    const result = await transcribeOnDevice("file:///personal.m4a");
    expect(result).toMatchObject({ text:"От Whisper", producer:"local-whisper", speechNotice:expect.stringContaining(expected) });
    expect(JSON.stringify(result)).not.toContain("personal");
    expect(decodeSpeech).not.toHaveBeenCalled();
  });
test("cancelling while decoding stops before creating a WAV or starting Whisper", async () => {
  const controller = new AbortController();
  google.transcribe.mockResolvedValue("");
  (decodeSpeech as jest.Mock).mockImplementationOnce(async () => { controller.abort(); return new Float32Array(4); });
  await expect(transcribeOnDevice("file:///a.m4a", controller.signal)).rejects.toThrow();
  expect(withWavFile).not.toHaveBeenCalled();
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("if a local copy cannot be made, the original is used and no path reaches the UI", async () => {
  google.transcribe.mockRejectedValue({ code: "E_SPEECH_INPUT" });
  (decodeSpeech as jest.Mock).mockRejectedValue(new Error("file:///private.m4a"));
  const result = await transcribeOnDevice("file:///private.m4a");
  expect(result.speechNotice).toContain("Не удалось подготовить копию");
  expect(result.speechNotice).not.toContain("private");
  expect(google.transcribe).toHaveBeenCalledTimes(1);
  expect(transcribeAudioFile).toHaveBeenCalledWith("file:///private.m4a", undefined);
});
test("a native cancellation during the second attempt never starts Whisper", async () => {
  google.transcribe.mockResolvedValueOnce("").mockRejectedValueOnce({ code:"E_SPEECH_MLKIT_7" });
  await expect(transcribeOnDevice("file:///a.m4a")).rejects.toThrow("остановлен");
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("a recording Google could not read goes to Whisper; without Whisper the reason is named", async () => {
  google.transcribe.mockRejectedValue(new Error("E_SPEECH_FILE"));
  expect((await transcribeOnDevice("file:///a.m4a")).producer).toBe("local-whisper");
  (getWhisperStatus as jest.Mock).mockReturnValue({ state: "absent" });
  await expect(transcribeOnDevice("file:///a.m4a")).rejects.toThrow("Google на телефоне не смог");
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
  await expect(transcribeOnDevice("file:///a.m4a")).rejects.toThrow("Для работы офлайн");
});
test("a stop reaches the native reader and never falls through to Whisper", async () => {
  const stopped = new AbortController();
  google.transcribe.mockImplementation(async () => { stopped.abort(); throw new Error("cancelled"); });
  await expect(transcribeOnDevice("file:///a.m4a", stopped.signal)).rejects.toThrow();
  expect(google.cancel).toHaveBeenCalled();
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("a failed download is explained, a cancelled one is not an error", async () => {
  google.status.mockResolvedValue("absent");
  google.download.mockRejectedValue(new Error("offline"));
  await downloadGoogleSpeech();
  expect(getGoogleSpeechStatus()).toEqual({ state: "absent", error: expect.stringContaining("интернет") });
  google.download.mockImplementation(async () => { cancelGoogleSpeechDownload(); throw new Error("cancelled"); });
  await downloadGoogleSpeech();
  expect(google.cancel).toHaveBeenCalled();
  expect(getGoogleSpeechStatus()).toEqual({ state: "absent", error: "" });
  google.status.mockResolvedValue("available");
  expect((await refreshGoogleSpeech()).state).toBe("ready");
});
test("long speech is cut in a pause and nothing is lost", () => {
  const samples = new Float32Array(16_000 * 25).fill(0.5);
  samples.fill(0, 16_000 * 7, 16_000 * 7 + 3200);
  const parts = speechParts(samples, 10);
  expect(parts.reduce((sum, p) => sum + p.length, 0)).toBe(samples.length);
  expect(parts.every(p => p.length <= 160_000)).toBe(true);
  expect(parts[0].length).toBeGreaterThanOrEqual(16_000 * 7);
  expect(parts[0].length).toBeLessThanOrEqual(16_000 * 7 + 3200);
});
test("WAV is mono 16-bit PCM with correct sizes and clipping", () => {
  const view = new DataView(wavBytes(new Float32Array([2, -2])).buffer);
  expect(view.byteLength).toBe(48); expect(view.getUint32(40, true)).toBe(4);
  expect(view.getInt16(44, true)).toBe(32767); expect(view.getInt16(46, true)).toBe(-32768);
});
