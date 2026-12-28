import { transcribeOnDevice } from "../device-speech";
import { speechParts, wavBytes } from "../speech-wav";
import { getTinyASRStatus, transcribeAudioFile } from "../tinyasr";

jest.mock("expo-file-system", () => ({}));
jest.mock("expo-crypto", () => ({}));
jest.mock("../tinyasr", () => ({ initTinyASR: jest.fn(), getTinyASRStatus: jest.fn(), transcribeAudioFile: jest.fn() }));
beforeEach(() => {
  jest.resetAllMocks();
  (getTinyASRStatus as jest.Mock).mockReturnValue({ state: "ready" });
  (transcribeAudioFile as jest.Mock).mockResolvedValue("Купить молоко");
});

test("TinyASR reads a file on the phone and is named as its reader", async () => {
  expect(await transcribeOnDevice("file:///a.m4a")).toEqual({ text: "Купить молоко", producer: "local-tinyasr" });
});
test("without the model the download is named and nothing is read", async () => {
  (getTinyASRStatus as jest.Mock).mockReturnValue({ state: "absent" });
  await expect(transcribeOnDevice("file:///a.m4a")).rejects.toThrow("Для работы офлайн");
  expect(transcribeAudioFile).not.toHaveBeenCalled();
});
test("a stopped reading never starts the model", async () => {
  const stopped = new AbortController(); stopped.abort();
  await expect(transcribeOnDevice("file:///a.m4a", stopped.signal)).rejects.toThrow("остановлен");
  expect(transcribeAudioFile).not.toHaveBeenCalled();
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
