import { Directory, File, Paths, FileMode } from "expo-file-system";
import * as Crypto from "expo-crypto";

const RATE = 16_000;
const MAX_SECONDS = 20 * 60;

/** Any supported audio, or the sound of a video, as 16 kHz mono samples. */
export async function decodeSpeech(uri: string, signal?: AbortSignal): Promise<Float32Array> {
  const { decodeAudioData } = require("react-native-audio-api") as typeof import("react-native-audio-api");
  const audio = await decodeAudioData(uri, RATE);
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  if (audio.sampleRate !== RATE || audio.numberOfChannels < 1 || audio.length < 1)
    throw new Error("В файле нет доступной звуковой дорожки.");
  if (audio.length > RATE * MAX_SECONDS) throw new Error("Запись длиннее 20 минут. Разделите её на части.");
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  return channels.length === 1 ? channels[0] :
    new Float32Array(audio.length).map((_, i) => channels.reduce((sum, c) => sum + c[i], 0) / channels.length);
}

/** Parts no longer than `seconds`. Each cut falls on the quietest tenth of a
 * second near the end of its part, so that a word is not split when a pause exists. */
export function speechParts(samples: Float32Array, seconds: number): Float32Array[] {
  const limit = seconds * RATE, search = Math.min(10 * RATE, limit / 2), step = RATE / 10;
  const parts: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > limit) {
    let cut = start + limit, quietest = Infinity;
    for (let at = start + limit - step; at >= start + limit - search; at -= step) {
      let energy = 0;
      for (let i = at; i < at + step; i++) energy += Math.abs(samples[i]);
      if (energy < quietest) { quietest = energy; cut = at + step / 2; }
    }
    parts.push(samples.subarray(start, cut));
    start = cut;
  }
  parts.push(samples.subarray(start));
  return parts;
}

export function wavBytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2), view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

/** The folder is emptied by AppLock too, so a killed app leaves no speech behind. */
export async function withWavFile<T>(samples: Float32Array, use: (uri: string) => Promise<T>): Promise<T> {
  const dir = new Directory(Paths.cache, "persai-previews");
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, Crypto.randomUUID() + ".wav");
  file.create();
  try {
    const handle = file.open(FileMode.WriteOnly);
    try { handle.writeBytes(wavBytes(samples)); } finally { handle.close(); }
    return await use(file.uri);
  } finally {
    try { if (file.exists) file.delete(); } catch { /* AppLock also purges this folder */ }
  }
}
