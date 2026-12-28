/** Pure parts of on-device dictation with TinyASR. */

export type TinyASRId = "en-ru-uk";
export const TINYASR_CHOICES = [{ id: "en-ru-uk", name: "TinyASR", approxMb: 34, hint: "Русская речь" }] as const;
export const isTinyASRId = (value: unknown): value is TinyASRId => value === "en-ru-uk";
export const TINYASR_RATE = 16000;
/** Silence after speech that ends a dictation. The owner chose one second. */
export const DICTATION_PAUSE_MS = 1000;
export const TINYASR_FILE_CHUNK_SECONDS = 25;
export const MAX_TINYASR_FILE_SECONDS = 20 * 60;
/** Bound each native transfer. Return *exact*
 * nonoverlapping 16 kHz sample intervals: no missing tail and no invented
 * source timestamps. Very short trailing audio joins the preceding chunk.
 * Files beyond the bounded decoded-memory budget fail explicitly.
 */
export function tinyasrFileChunks(sampleCount: number): Array<{ start: number; end: number }> {
  if (!Number.isSafeInteger(sampleCount) || sampleCount < 0) throw new Error("invalid_tinyasr_sample_count");
  if (sampleCount > MAX_TINYASR_FILE_SECONDS * TINYASR_RATE) {
    throw new Error("Локальное распознавание поддерживает записи до 20 минут. Длинную запись разделите на файлы; ни одна часть не будет обрезана автоматически.");
  }
  const size = TINYASR_FILE_CHUNK_SECONDS * TINYASR_RATE;
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < sampleCount;) {
    let end = Math.min(sampleCount, start + size);
    if (sampleCount - end > 0 && sampleCount - end < TINYASR_RATE) end = sampleCount;
    ranges.push({ start, end });
    start = end;
  }
  return ranges;
}


export function tinyasrSupported(os: string, version: string | number): boolean {
  return os === "android" && Number(version) >= 26;
}

/** The recorder may deliver another rate than asked for; TinyASR needs 16 kHz mono. */
export function resampleTo16k(samples: Float32Array, rate: number): Float32Array {
  if (!rate || rate === TINYASR_RATE || !samples.length) return samples;
  const ratio = rate / TINYASR_RATE;
  const out = new Float32Array(Math.max(1, Math.floor(samples.length / ratio)));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio; const left = Math.floor(pos); const right = Math.min(left + 1, samples.length - 1);
    out[i] = samples[left] + (samples[right] - samples[left]) * (pos - left);
  }
  return out;
}

/** TinyASR's streaming text: finalized part plus the part still being heard. */
export function joinTranscript(committed: string, nonCommitted: string): string {
  return [committed.trim(), nonCommitted.trim()].filter(Boolean).join(" ").replace(/\s+/g, " ");
}

/** Plain-language reason for a model download or recognition failure. */
export function tinyasrErrorMessage(error: unknown, stage: "download" | "load" | "record" | "recognize"): string {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  const message = String((error as Error)?.message || error || "").replace(/\s+/g, " ").slice(0, 160);
  const offline = /network|internet|offline|unable to resolve|timed? ?out|connection|ENOTFOUND|SocketTimeout|UnknownHost/i.test(message);
  const space = /space|ENOSPC|storage|disk/i.test(message);
  const what =
    stage === "download" ? (space ? "на телефоне не хватает места для модели" : offline ? "не удалось скачать модель — нет связи с huggingface.co" : "не удалось скачать модель") :
    stage === "load" ? (/memory|OOM|alloc/i.test(message) ? "не хватает памяти, чтобы загрузить модель — закройте другие приложения" : "не удалось загрузить модель — скачайте её заново в настройках") :
    stage === "record" ? "микрофон недоступен — разрешите его для PersAI или закройте приложение, которое его занимает" :
    code === "RESOURCE_BUSY" ? "модель ещё занята предыдущей диктовкой — подождите секунду" : "не удалось распознать речь";
  const detail = [code, message].filter(Boolean).join(": ");
  return `Голос на телефоне: ${what}.${detail ? ` Код: «${detail}».` : ""}`;
}
