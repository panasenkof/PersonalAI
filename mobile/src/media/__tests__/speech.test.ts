import { requireOptionalNativeModule } from "expo-modules-core";
import { transcribeOnDevice } from "../device-speech";
import { cancelGoogleSpeechDownload, downloadGoogleSpeech, getGoogleSpeechStatus, refreshGoogleSpeech } from "../google-speech";
import { speechParts, wavBytes } from "../speech-wav";
import { getWhisperStatus, transcribeAudioFile } from "../whisper";

jest.mock("expo-modules-core", () => ({ ...jest.requireActual("expo-modules-core"), requireOptionalNativeModule: jest.fn() }));
jest.mock("expo-file-system", () => ({}));
jest.mock("expo-crypto", () => ({}));
jest.mock("../whisper", () => ({ initWhisper: jest.fn(), getWhisperStatus: jest.fn(), transcribeAudioFile: jest.fn() }));
const google = { status: jest.fn(), download: jest.fn(), transcribe: jest.fn(), cancel: jest.fn() };

beforeEach(() => {
  jest.resetAllMocks();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(google);
  google.status.mockResolvedValue("available");
  (getWhisperStatus as jest.Mock).mockReturnValue({ state: "ready" });
  (transcribeAudioFile as jest.Mock).mockResolvedValue("От Whisper");
});

test("Google reads first and Whisper is not started", async () => {
  google.transcribe.mockResolvedValue(" Купить молоко ");
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "Купить молоко", producer: "mlkit-genai-speech" });
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test.each(["absent", "unsupported"])("with Google %s Whisper reads", async state => {
  google.status.mockResolvedValue(state);
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "От Whisper", producer: "local-whisper" });
  expect(google.transcribe).not.toHaveBeenCalled();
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
