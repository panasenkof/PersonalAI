import type { ExtractionRunInput } from "../local-memory/extractions";
import type { MediaKind } from "./kinds";

/** Who read a file. Stored with the text as evidence and shown in the card. */
export const SOURCE_TEXT = "source-text";
export const PDF_TEXT = "android-pdf-text";
export const TESSERACT = "android-tesseract-5-rus";
export const TINYASR = "local-tinyasr";
/** Only in records of builds 904 to 909. */
export const GOOGLE_SPEECH = "mlkit-genai-speech";
export const serviceProducer = (baseUrl: string) => "service:" + new URL(baseUrl).host.toLowerCase();
const SERVICE = /^service:[a-z0-9.:[\]-]{1,100}$/;
const LOCAL: Record<MediaKind, string[]> = {
  image: [TESSERACT], document: [TESSERACT, PDF_TEXT], audio: [GOOGLE_SPEECH, TINYASR, "local-whisper"], video: [GOOGLE_SPEECH, TINYASR, "local-whisper"], text: [SOURCE_TEXT],
};
export const validProducer = (kind: MediaKind, producer: string) =>
  LOCAL[kind].includes(producer) || (kind !== "text" && SERVICE.test(producer));

export function producerKind(kind: MediaKind, producer: string): ExtractionRunInput["producerKind"] {
  return kind === "audio" || kind === "video" ? "asr" : kind === "document" ? "pdf" :
    kind === "text" ? "text" : producer === TESSERACT ? "ocr" : "vision";
}
/** Records of earlier releases keep their own names and are shown too. */
export function readerLabel(producer: string): string {
  if (producer.startsWith("service:")) return "через ИИ, " + producer.slice(8);
  if (producer.startsWith("openai:")) return "через ИИ, api.openai.com";
  return { [TESSERACT]: "на телефоне", "local-whisper": "на телефоне, прежняя модель", [TINYASR]: "на телефоне, TinyASR", [GOOGLE_SPEECH]: "на телефоне, Google",
    [PDF_TEXT]: "готовый текст файла", [SOURCE_TEXT]: "готовый текст файла" }[producer] ?? "";
}
