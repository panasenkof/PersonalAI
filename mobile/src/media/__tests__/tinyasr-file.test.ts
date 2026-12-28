import * as SecureStore from "expo-secure-store";
import { decodeAudioData } from "react-native-audio-api";
import { transcribeAudioFile } from "../tinyasr";
import { MAX_TINYASR_FILE_SECONDS, TINYASR_RATE } from "../tinyasr-core";

const mockTranscribe = jest.fn<Promise<string>, [Float32Array, { language: string }]>();
const mockStop = jest.fn();
const mockModel = { transcribe: mockTranscribe, transcribeStop: mockStop, dispose: jest.fn() };

jest.mock("expo-file-system", () => ({}));
jest.mock("expo-crypto", () => ({}));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn() }));
jest.mock("../tinyasr-native", () => ({
  nativeSpeech: () => ({ installed: async () => true }),
  createTinyASRSpeechToText: jest.fn(async () => mockModel),
  setTelemetryEnabled: jest.fn(),
}));
jest.mock("react-native-audio-api", () => ({ decodeAudioData: jest.fn() }));

const audio = (seconds: number) => {
  const samples = new Float32Array(seconds * TINYASR_RATE);
  (decodeAudioData as jest.Mock).mockResolvedValue({
    sampleRate: TINYASR_RATE, length: samples.length, numberOfChannels: 1,
    getChannelData: (_channel: number) => samples,
  });
};
beforeEach(() => {
  jest.clearAllMocks();
  (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(JSON.stringify({
    id: "en-ru-uk", resolved: { modelPath: "/existing-model", tokenizerPath: "/tokenizer" },
  }));
  audio(52);
  mockTranscribe.mockResolvedValue("Речь");
});

test("F2a: a 52-second local recording reaches the model in parts of at most 25 seconds, whole and in order", async () => {
  mockTranscribe.mockResolvedValueOnce("Начало").mockResolvedValueOnce("Середина").mockResolvedValueOnce("Конец");
  const text = await transcribeAudioFile("file:///private/long.m4a");
  expect(text).toBe("Начало\n\nСередина\n\nКонец");
  expect(mockTranscribe).toHaveBeenCalledTimes(3);
  const lengths = mockTranscribe.mock.calls.map(call => call[0].length);
  expect(Math.max(...lengths)).toBeLessThanOrEqual(25 * TINYASR_RATE);
  expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(52 * TINYASR_RATE);
  expect(mockTranscribe.mock.calls.every(call => call[1].language === "ru")).toBe(true);
});

test("a long recording is cut in a pause, and every sample is read once", async () => {
  const samples = new Float32Array(40 * TINYASR_RATE).fill(0.5);
  samples.fill(0, 20 * TINYASR_RATE, 20.3 * TINYASR_RATE);
  (decodeAudioData as jest.Mock).mockResolvedValue({
    sampleRate: TINYASR_RATE, length: samples.length, numberOfChannels: 1, getChannelData: () => samples });
  await transcribeAudioFile("file:///private/long.m4a");
  const [first, second] = mockTranscribe.mock.calls.map(call => call[0].length);
  expect(first).toBeGreaterThan(20 * TINYASR_RATE);
  expect(first).toBeLessThan(20.3 * TINYASR_RATE);
  expect(first + second).toBe(samples.length);
});

test("F2a: a silent part is not filled with invented words", async () => {
  mockTranscribe.mockResolvedValueOnce("Первое").mockResolvedValueOnce("").mockResolvedValueOnce("Последнее");
  expect(await transcribeAudioFile("file:///private/long.m4a")).toBe("Первое\n\nПоследнее");
});

test("F2a: mid-recording inference failure rejects the entire result, never saves partial as complete", async () => {
  mockTranscribe.mockResolvedValueOnce("Успешно").mockRejectedValueOnce(new Error("decoder failed"));
  await expect(transcribeAudioFile("file:///private/long.m4a")).rejects.toThrow("часть 2 из 3");
  expect(mockTranscribe).toHaveBeenCalledTimes(2);
});

test("F2a: cancellation between windows stops native work and does not return a partial transcript", async () => {
  const controller = new AbortController();
  mockTranscribe.mockImplementationOnce(async () => { controller.abort(); return "Начало"; });
  await expect(transcribeAudioFile("file:///private/long.m4a", controller.signal)).rejects.toThrow("остановлен");
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockTranscribe).toHaveBeenCalledTimes(1);
});

test("F2a: unsupported duration is rejected before allocating or transcribing a full buffer", async () => {
  const getChannelData = jest.fn();
  (decodeAudioData as jest.Mock).mockResolvedValue({
    sampleRate: TINYASR_RATE,
    length: (MAX_TINYASR_FILE_SECONDS + 1) * TINYASR_RATE,
    numberOfChannels: 1, getChannelData,
  });
  await expect(transcribeAudioFile("file:///private/too-long.mp3")).rejects.toThrow("20 минут");
  expect(mockTranscribe).not.toHaveBeenCalled();
  expect(getChannelData).not.toHaveBeenCalled();
});
