import { requireNativeModule } from "expo-modules-core";
import { DICTATION_PAUSE_MS } from "./tinyasr-core";

type Native = {
  addListener(name: "progress", fn: (event: {percent: number}) => void): {remove(): void};
  install(): Promise<{modelPath: string; vadPath: string}>;
  cancel(): void;
  installed(): Promise<boolean>;
  remove(): Promise<void>;
  start(): Promise<void>;
  push(pcm: Uint8Array): Promise<string>;
  finish(): Promise<string>;
  discard(): Promise<void>;
  file(pcm: Uint8Array): Promise<string>;
};
export const nativeSpeech = () => requireNativeModule<Native>("PersaiTinyASR");

type Word = { text: string; join?: boolean };
type Event = { type: "partial"; open: Word[]; tail: Word[] } |
  { type: "commit" | "replace"; words: Word[] } | { type: "eou"; p: number } |
  { type: "quiet"; ms: number };
const sentence = (words: Word[]) => words.map(w => (w.join ? "" : " ") + w.text).join("").trim();
const bytes = (pcm: Float32Array) => new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);

export function createTinyASRSpeechToText() {
  const api = nativeSpeech();
  const pending: Float32Array[] = [];
  let wake: (() => void) | undefined;
  let closed = false, cancelled = false;
  return {
    async *stream() {
      const committed: Word[] = [];
      let partial: Word[] = [];
      await api.start();
      try {
        while (!cancelled) {
          if (!pending.length && !closed) await new Promise<void>(resolve => { wake = resolve; });
          if (cancelled) break;
          const pcm = pending.shift();
          const events: Event[] = JSON.parse(pcm ? await api.push(bytes(pcm)) : await api.finish());
          let end = false, changed = false;
          for (const event of events) {
            // The library ends a sentence after 0.24 s; dictation goes on until a real pause.
            if (event.type === "eou") continue;
            if (event.type === "quiet") { end = event.ms >= DICTATION_PAUSE_MS; continue; }
            changed = true;
            if (event.type === "partial") partial = [...event.open, ...event.tail];
            else {
              if (event.type === "replace") committed.length = 0;
              committed.push(...event.words);
              partial = [];
            }
          }
          if (changed || end || !pcm) yield {
            committed: sentence(committed), nonCommitted: pcm ? sentence(partial) : "", end,
          };
          if (!pcm) break;
        }
      } finally { await api.discard(); }
    },
    streamInsert(pcm: Float32Array) { pending.push(pcm); wake?.(); },
    streamStop() { closed = true; wake?.(); },
    transcribeStop() { cancelled = true; pending.length = 0; wake?.(); },
    async transcribe(pcm: Float32Array, _options: {language: "ru"}) {
      return (JSON.parse(await api.file(bytes(pcm))) as Word[][]).map(sentence).join(" ");
    },
  };
}
