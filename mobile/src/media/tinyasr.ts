import { withNativeInteraction } from "../security/native-interaction";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { useSyncExternalStore } from "react";
import { nativeSpeech, createTinyASRSpeechToText } from "./tinyasr-native";
import { TINYASR_RATE, TINYASR_FILE_CHUNK_SECONDS, MAX_TINYASR_FILE_SECONDS, isTinyASRId, joinTranscript, resampleTo16k, tinyasrErrorMessage, tinyasrSupported } from "./tinyasr-core";
import type { TinyASRId } from "./tinyasr-core";
import { speechParts } from "./speech-wav";

/** On-device dictation: the model is downloaded once, only when the user asks,
 * and speech never leaves the phone. */
export type TinyASRStatus =
  | { state: "unsupported" }
  | { state: "absent" }
  | { state: "downloading"; id: TinyASRId; progress: number }
  | { state: "ready"; id: TinyASRId }
  | { state: "error"; id?: TinyASRId; message: string };

const KEY = "pia.voice.tinyasr.v1";
let status: TinyASRStatus = { state: tinyasrSupported(Platform.OS, Platform.Version) ? "absent" : "unsupported" };
let initialized: Promise<void> | null = null;
let installing: Promise<void> | null = null;
let cancelled = false;
const listeners = new Set<() => void>();
const set = (next: TinyASRStatus) => { status = next; listeners.forEach(l => l()); };

async function retireOldPack() {
  const key = "pia.voice.whisper.v1";
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return;
  const old = JSON.parse(raw)?.resolved;
  const { fs } = (require("react-native-blob-util") as typeof import("react-native-blob-util")).default;
  for (const uri of [old?.modelPath, old?.tokenizerPath, old?.vadModel?.modelPath]) {
    if (typeof uri !== "string") continue;
    const path = uri.replace(/^file:\/\//, "");
    if (path.includes("..") || ![fs.dirs.DocumentDir, fs.dirs.SDCardDir].some(dir =>
      dir && path.startsWith(dir + "/react-native-executorch/"))) continue;
    if (await fs.exists(path)) await fs.unlink(path);
  }
  await SecureStore.deleteItemAsync(key);
}

export function initTinyASR(): Promise<void> {
  if (status.state === "unsupported") return Promise.resolve();
  return initialized ??= (async () => {
    await retireOldPack().catch(() => undefined);
    try {
      if (await nativeSpeech().installed() && status.state === "absent") set({ state: "ready", id: "en-ru-uk" });
    } catch (e) { set({ state: "error", message: tinyasrErrorMessage(e, "load") }); }
  })();
}
export const getTinyASRStatus = () => status;
export function useTinyASRStatus(): TinyASRStatus {
  return useSyncExternalStore(l => { listeners.add(l); void initTinyASR(); return () => { listeners.delete(l); }; }, getTinyASRStatus, getTinyASRStatus);
}

export async function downloadTinyASR(id: TinyASRId): Promise<void> {
  await initTinyASR();
  if (status.state === "unsupported" || installing || !isTinyASRId(id)) return;
  cancelled = false;
  set({ state: "downloading", id, progress: 0 });
  installing = (async () => {
    const api = nativeSpeech();
    const subscription = api.addListener("progress", ({ percent }) => {
      if (!cancelled) set({ state: "downloading", id, progress: percent });
    });
    try {
      const paths = await api.install();
      if (cancelled) throw new Error("cancelled");
      const resolved = { modelPath: paths.modelPath, vadModel: { modelPath: paths.vadPath } };
      await SecureStore.setItemAsync(KEY, JSON.stringify({ id, resolved }));
      set({ state: "ready", id });
    } finally { subscription.remove(); }
  })();
  try { await installing; }
  catch (e) {
    if (cancelled) set(await nativeSpeech().installed() ? { state: "ready", id } : { state: "absent" });
    else set({ state: "error", id, message: tinyasrErrorMessage(e, "download") });
  } finally { installing = null; }
}
export function cancelTinyASRDownload() {
  if (installing) { cancelled = true; nativeSpeech().cancel(); }
}
export async function deleteTinyASR(): Promise<void> {
  if (status.state === "unsupported") return;
  await initTinyASR();
  cancelTinyASRDownload();
  await installing?.catch(() => undefined);
  await nativeSpeech().remove();
  await SecureStore.deleteItemAsync(KEY);
  set({ state: "absent" });
}
async function loadEngine() {
  if (!await nativeSpeech().installed()) throw new Error("Скачайте «Речь, TinyASR» для распознавания на телефоне.");
  return createTinyASRSpeechToText();
}

export type DictationSession = { stop: () => Promise<void> };

export const NO_SPEECH_TIMEOUT_MS = 8000;
const MAX_DICTATION_MS = 60_000;
/** How long a new dictation waits for the previous decoder to finish. */
export const DRAIN_TIMEOUT_MS = 5000;
type DictationOptions = { signal?: AbortSignal; onFinishing?: () => void; onStopping?: () => void };
let dictationDrain: Promise<void> = Promise.resolve();
/** Resolves once the current dictation has been asked to stop. */
let dictationStopping: Promise<void> = Promise.resolve();
/** A new dictation may reuse the TinyASR model only after the previous
 * native generator has finished. Disposing a model while stream() is still
 * running can free JSI/native resources in use and terminate Android itself.
 * A stuck decoder must fail the next attempt safely, not be force-disposed. */
let unsafeNativeStream: Promise<void> | null = null;
const nativeStreamBusyMessage =
  "Предыдущая локальная диктовка ещё завершает работу. Повторите через несколько секунд; если проблема сохраняется, перезапустите PersAI.";

async function drainPrevious(previous: Promise<void>, stopping: Promise<void>): Promise<void> {
  if (unsafeNativeStream) throw new Error(nativeStreamBusyMessage);
  // A live dictation is not stuck: the timeout starts when it is asked to stop.
  await Promise.race([previous, stopping]);
  // A concurrent attempt may have discovered the stalled decoder while waiting.
  if (unsafeNativeStream) throw new Error(nativeStreamBusyMessage);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    previous.then(() => false),
    new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), DRAIN_TIMEOUT_MS); }),
  ]);
  clearTimeout(timer);
  if (timedOut) {
    // Keep the existing native stream and model alive until their actual end.
    // In particular, do not call dispose() on an active async generator.
    unsafeNativeStream = previous;
    void previous.then(() => {
      if (unsafeNativeStream === previous) unsafeNativeStream = null;
    });
    throw new Error(nativeStreamBusyMessage);
  }
}
export async function startTinyASRDictation(onText: (text: string) => void, onError: (message: string) => void,
  onEnd: () => void, options: DictationOptions = {}): Promise<DictationSession> {
  const previous = dictationDrain, previousStopping = dictationStopping;
  let release!: () => void, stopping!: () => void;
  dictationDrain = new Promise<void>(resolve => { release = resolve; });
  dictationStopping = new Promise<void>(resolve => { stopping = resolve; });
  try {
    await drainPrevious(previous, previousStopping);
    return await beginTinyASRDictation(onText, onError, () => { stopping(); release(); onEnd(); }, { ...options, onStopping: stopping });
  }
  catch (e) { stopping(); release(); throw e; }
}
/** Silero runs inside the native streaming session and measures the closing pause. */
async function beginTinyASRDictation(onText: (text: string) => void, onError: (message: string) => void,
  onEnd: () => void, { signal, onFinishing, onStopping }: DictationOptions = {}): Promise<DictationSession> {
  const checkCancelled = () => { if (signal?.aborted) throw new Error("Диктовка отменена."); };
  checkCancelled();
  const model = await loadEngine();
  checkCancelled();
  const { AudioManager, AudioRecorder } = require("react-native-audio-api") as typeof import("react-native-audio-api");
  const currentPermission = await AudioManager.checkRecordingPermissions?.();
  checkCancelled();
  const permission = currentPermission === "Granted" ? currentPermission :
    await withNativeInteraction(() => AudioManager.requestRecordingPermissions(), { permissionPrompt: true });
  checkCancelled();
  if (permission !== "Granted") throw new Error("Голос на телефоне: нет разрешения на микрофон. Разрешите микрофон для PersAI в настройках телефона.");
  let recorder: InstanceType<typeof AudioRecorder>;
  try { recorder = new AudioRecorder(); }
  catch (e) { throw new Error(tinyasrErrorMessage(e, "record")); }
  let ended = false;
  let speechDetected = false;
  let stopping: Promise<void> | null = null;
  let recordingStart: ReturnType<typeof recorder.start> | undefined;
  let noSpeechTimer: ReturnType<typeof setTimeout> | undefined;
  let limitTimer: ReturnType<typeof setTimeout> | undefined;
  const heardSpeech = () => { clearTimeout(noSpeechTimer); noSpeechTimer = undefined; };
  const stop = (): Promise<void> => stopping ??= (async () => {
    onStopping?.();
    heardSpeech(); clearTimeout(limitTimer);
    recorder.clearOnAudioReady();
    // A cancellation may arrive while the native recorder is still starting.
    await recordingStart?.catch(() => undefined);
    try { await recorder.stop(); } catch { /* already stopped */ }
    finally {
      model.streamStop();
    }
  })();
  const finish = () => { if (!stopping && !ended) { onFinishing?.(); void stop(); } };
  const cancel = () => { model.transcribeStop(); void stop(); };
  signal?.addEventListener("abort", cancel, { once: true });
  const stream = (async () => {
    try {
      for await (const part of model.stream()) {
        const text = joinTranscript(part.committed, part.nonCommitted);
        if (!signal?.aborted && text) { speechDetected = true; heardSpeech(); onText(text); }
        if (part.end && speechDetected) finish();
      }
    } catch (e) { if (!signal?.aborted) onError(tinyasrErrorMessage(e, "recognize")); }
    finally { await stop(); signal?.removeEventListener("abort", cancel); ended = true; onEnd(); }
  })();
  try {
    AudioManager.setAudioSessionOptions({ iosCategory: "playAndRecord", iosMode: "spokenAudio", iosOptions: ["allowBluetoothHFP", "defaultToSpeaker"] });
    recorder.onAudioReady({ sampleRate: TINYASR_RATE, bufferLength: 1600, channelCount: 1 }, event => {
      if (stopping || ended) return;
      try {
        const samples = resampleTo16k(new Float32Array(event.buffer.getChannelData(0)), event.buffer.sampleRate);
        model.streamInsert(samples);
      } catch (e) { onError(tinyasrErrorMessage(e, "recognize")); void stop(); }
    });
    const started = await (recordingStart = recorder.start());
    if (started.status === "error") throw new Error(tinyasrErrorMessage(new Error(started.message), "record"));
    if (!stopping && !ended) {
      if (!speechDetected) noSpeechTimer = setTimeout(() => {
        onError("Голосовой ввод: речь не обнаружена за 8 секунд. Нажмите микрофон и повторите.");
        finish();
      }, NO_SPEECH_TIMEOUT_MS);
      limitTimer = setTimeout(finish, MAX_DICTATION_MS);
    }
    return { stop: async () => { finish(); await stop(); } };
  } catch (e) {
    await stop(); await stream;
    throw e;
  }
}

/** Pre-recorded file transcription uses the already downloaded local model.
 * Transfers are bounded for cancellation. No synthesized
 * word/segment timestamps. A failure aborts the entire result instead of
 * silently saving an incomplete transcript as if it were finished.
 */
export async function transcribeAudioFile(uri: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  await drainPrevious(dictationDrain, dictationStopping);
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  const model = await loadEngine();
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  const { decodeAudioData } = require("react-native-audio-api") as typeof import("react-native-audio-api");
  let samples: Float32Array;
  try {
    const audio = await decodeAudioData(uri, TINYASR_RATE);
    if (!Number.isFinite(audio.sampleRate) || audio.sampleRate <= 0 ||
        audio.length > audio.sampleRate * MAX_TINYASR_FILE_SECONDS) {
      throw new Error("Длительность записи превышает 20 минут или не определена.");
    }
    if (audio.numberOfChannels < 1 || audio.length < 1) throw new Error("Пустая аудиодорожка.");
    // Stereo files are mixed down to mono.
    const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
    samples = channels.length === 1 ? new Float32Array(channels[0]) :
      new Float32Array(audio.length).map((_, i) => channels.reduce((sum, ch) => sum + ch[i], 0) / channels.length);
    samples = resampleTo16k(samples, audio.sampleRate);
  } catch (e) {
    if (signal?.aborted) throw new Error("Разбор файла остановлен");
    throw new Error("Голос на телефоне: не удалось прочитать аудиофайл — поддерживаются MP3, M4A, WAV, OGG, FLAC, AAC. " +
      String((e as Error)?.message || e).slice(0, 180));
  }
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  const windows = speechParts(samples, TINYASR_FILE_CHUNK_SECONDS);
  const stop = () => model.transcribeStop();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const pieces: string[] = [];
    let chars = 0;
    for (let i = 0; i < windows.length; i++) {
      if (signal?.aborted) throw new Error("Разбор файла остановлен");
      let text: string;
      try { text = (await model.transcribe(windows[i], { language: "ru" })).trim(); }
      catch (e) {
        if (signal?.aborted) throw new Error("Разбор файла остановлен");
        throw new Error("Не удалось распознать часть " + (i + 1) + " из " + windows.length +
          ". Исходный файл не изменён. " + tinyasrErrorMessage(e, "recognize"));
      }
      if (signal?.aborted) throw new Error("Разбор файла остановлен");
      if (text) {
        chars += text.length + (pieces.length ? 2 : 0);
        if (chars > 60_000) throw new Error("Текст записи превышает 60 000 символов. Ничего не обрезано — разделите аудио на файлы.");
        pieces.push(text);
      }
    }
    return pieces.join("\n\n");
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
