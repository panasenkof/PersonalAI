import * as SecureStore from "expo-secure-store";
import { DRAIN_TIMEOUT_MS, startTinyASRDictation } from "../tinyasr";

let mockAudio: ((event: any) => void) | undefined;
let mockClosed = false;
let mockWake: (() => void) | undefined;
let mockFinish: Promise<void> | null = null;
let mockParts: { committed: string; nonCommitted: string; end?: boolean }[] = [];
const mockModel = {
  stream: jest.fn(async function* () {
    while (!mockClosed) {
      if (!mockParts.length) await new Promise<void>(resolve => { mockWake = resolve; });
      while (mockParts.length) yield mockParts.shift()!;
    }
    if (mockFinish) await mockFinish;
    if (mockModel.streamInsert.mock.calls.length) yield { committed: "Последняя фраза", nonCommitted: "" };
  }),
  streamInsert: jest.fn(),
  streamStop: jest.fn(() => { mockClosed = true; mockWake?.(); }),
  transcribeStop: jest.fn(), dispose: jest.fn(),
};
const mockRecorder = {
  onAudioReady: jest.fn((_options: any, fn: any) => { mockAudio = fn; }),
  clearOnAudioReady: jest.fn(), start: jest.fn(async () => ({ status: "success" })), stop: jest.fn(async () => ({})),
};
jest.mock("../tinyasr-native", () => ({
  nativeSpeech: () => ({ installed: async () => true }),
  createTinyASRSpeechToText: jest.fn(async () => mockModel),
}));
jest.mock("react-native-audio-api", () => ({
  AudioManager: { checkRecordingPermissions: jest.fn(async () => "Granted"), requestRecordingPermissions: jest.fn(async () => "Granted"), setAudioSessionOptions: jest.fn() },
  AudioRecorder: jest.fn(() => mockRecorder),
}));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn() }));
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
// One full detector window per event; the batching test below sends 0.1 s buffers.
const audio = (samples = 4800) => mockAudio!({ buffer: { sampleRate: 16_000, getChannelData: () => new Float32Array(samples) } });
beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); mockClosed = false; mockWake = undefined; mockParts = []; mockFinish = null;
  (SecureStore.getItemAsync as jest.Mock).mockResolvedValue(JSON.stringify({ id: "en-ru-uk", resolved: { modelPath: "/model", vadModel: { modelPath: "/vad", defaultOptions: {} } } }));
});
afterEach(() => { jest.useRealTimers(); });

test("a neural speech end stops the microphone once and flushes the last phrase before ending", async () => {
  const text = jest.fn(), error = jest.fn(), end = jest.fn(), finishing = jest.fn();
  await startTinyASRDictation(text, error, end, { onFinishing: finishing });
  mockParts.push({ committed: "", nonCommitted: "Речь" }); mockWake?.(); audio(); await tick();
  // Brief pauses are left to the VAD margin; no result timeout cuts off speech.
  jest.advanceTimersByTime(9000); audio();
  expect(mockRecorder.stop).not.toHaveBeenCalled();
  mockParts.push({ committed: "Речь", nonCommitted: "", end: true }); mockWake?.(); audio();
  await tick();
  expect(finishing).toHaveBeenCalledTimes(1);
  expect(mockRecorder.stop).toHaveBeenCalledTimes(1);
  expect(text).toHaveBeenLastCalledWith("Последняя фраза");
  expect(end).toHaveBeenCalledTimes(1); expect(error).not.toHaveBeenCalled();
  jest.advanceTimersByTime(60_000); expect(mockRecorder.stop).toHaveBeenCalledTimes(1);
});

test("silence before the first word times out without inventing a transcript", async () => {
  const text = jest.fn(), error = jest.fn(), end = jest.fn();
  await startTinyASRDictation(text, error, end);
  jest.advanceTimersByTime(7999); expect(mockRecorder.stop).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1); await tick();
  expect(error).toHaveBeenCalledWith(expect.stringContaining("речь не обнаружена"));
  expect(text).not.toHaveBeenCalled(); expect(end).toHaveBeenCalledTimes(1);
});

test("a repeated manual stop and abort release recording once; cancelled results never refill the draft", async () => {
  const text = jest.fn(), error = jest.fn(), end = jest.fn(); const aborter = new AbortController();
  const session = await startTinyASRDictation(text, error, end, { signal: aborter.signal });
  audio();
  aborter.abort(); await Promise.all([session.stop(), session.stop()]); await tick();
  expect(mockRecorder.stop).toHaveBeenCalledTimes(1); expect(mockModel.transcribeStop).toHaveBeenCalledTimes(1);
  expect(text).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled(); expect(end).toHaveBeenCalledTimes(1);
});

test("clearing during model loading cancels before the microphone starts", async () => {
  const aborter = new AbortController(); aborter.abort();
  await expect(startTinyASRDictation(jest.fn(), jest.fn(), jest.fn(), { signal: aborter.signal })).rejects.toThrow("отменена");
  expect(mockRecorder.start).not.toHaveBeenCalled();
});

test("a decoder error also releases the microphone and detector", async () => {
  const error = jest.fn(), end = jest.fn();
  mockModel.stream.mockImplementationOnce(async function* () { throw new Error("decoder failed"); });
  await startTinyASRDictation(jest.fn(), error, end); await tick();
  expect(error).toHaveBeenCalledWith(expect.stringContaining("decoder failed"));
  expect(mockRecorder.stop).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledTimes(1);
});

test("a new dictation waits for the cancelled decoder to release its stream state", async () => {
  const aborter = new AbortController(); const firstEnd = jest.fn();
  await startTinyASRDictation(jest.fn(), jest.fn(), firstEnd, { signal: aborter.signal });
  let finishDecoder!: () => void;
  mockFinish = new Promise<void>(resolve => { finishDecoder = resolve; });
  aborter.abort(); await tick();
  const next = startTinyASRDictation(jest.fn(), jest.fn(), jest.fn());
  await tick();
  expect(mockRecorder.start).toHaveBeenCalledTimes(1);
  mockClosed = false; mockFinish = null; finishDecoder();
  const nextSession = await next;
  expect(firstEnd).toHaveBeenCalledTimes(1);
  expect(mockRecorder.start).toHaveBeenCalledTimes(2);
  await nextSession.stop(); await tick();
});

test("every microphone buffer reaches the integrated detector", async () => {
  const session = await startTinyASRDictation(jest.fn(), jest.fn(), jest.fn());
  for (let i = 0; i < 6; i++) audio(1600);
  expect(mockModel.streamInsert).toHaveBeenCalledTimes(6);
  await session.stop(); await tick();
});


test("a live dictation is never released by the drain timeout", async () => {
  const session = await startTinyASRDictation(jest.fn(), jest.fn(), jest.fn());
  jest.advanceTimersByTime(DRAIN_TIMEOUT_MS * 3);
  expect(mockModel.dispose).not.toHaveBeenCalled();
  await session.stop(); await tick();
});

test("TinyASR reuses the granted recording permission without reopening a native dialog", async () => {
 const session = await startTinyASRDictation(jest.fn(), jest.fn(), jest.fn());
 const { AudioManager } = require("react-native-audio-api");
 expect(AudioManager.checkRecordingPermissions).toHaveBeenCalled();
 expect(AudioManager.requestRecordingPermissions).not.toHaveBeenCalled();
 await session.stop(); await tick(); // drain the native async generator before the next test
});

test("a hung native decoder is never disposed while stream() is still running", async () => {
  const { createTinyASRSpeechToText } = require("../tinyasr-native");
  const aborter = new AbortController();
  await startTinyASRDictation(jest.fn(), jest.fn(), jest.fn(), { signal: aborter.signal });
  const loads = createTinyASRSpeechToText.mock.calls.length;
  let finishDecoder!: () => void;
  mockFinish = new Promise<void>(resolve => { finishDecoder = resolve; });
  aborter.abort(); await tick();
  const next = startTinyASRDictation(jest.fn(), jest.fn(), jest.fn());
  await tick();
  expect(mockRecorder.start).toHaveBeenCalledTimes(1);
  const nextRejection = expect(next).rejects.toThrow("Предыдущая локальная диктовка");
  // Advance timers asynchronously: the drain's Promise.race schedules its
  // timeout only after the previous stop signal settles in a microtask.
  await jest.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS + 1);
  await nextRejection;
  expect(mockModel.dispose).not.toHaveBeenCalled();
  expect(createTinyASRSpeechToText.mock.calls.length).toBe(loads);
  expect(mockRecorder.start).toHaveBeenCalledTimes(1);
  // Repeated attempts must fail safely instead of racing a still-running JSI stream.
  await expect(startTinyASRDictation(jest.fn(), jest.fn(), jest.fn())).rejects.toThrow("Предыдущая локальная диктовка");
  expect(mockModel.dispose).not.toHaveBeenCalled();
  // Resolve the fake native generator for clean teardown. Do not create a
  // second model while the first one may still be awaiting an async frame.
  finishDecoder(); await tick();
  expect(mockModel.dispose).not.toHaveBeenCalled();
});
