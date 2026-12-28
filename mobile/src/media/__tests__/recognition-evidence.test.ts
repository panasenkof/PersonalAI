import { checkedRecognitions } from "../recognition-evidence";
import { GOOGLE_SPEECH, PDF_TEXT, producerKind, readerLabel, serviceProducer, TESSERACT, validProducer, TINYASR } from "../producers";
import type { FileRecognition } from "../batch-recognition";

jest.mock("../../local-memory/extractions", () => ({ appendExtractionInTransaction: jest.fn() }));
const photo = { uri: "file:///photo.png", name: "photo.png", mimeType: "image/png" };
const voice = { uri: "file:///voice.mp3", name: "voice.mp3", mimeType: "audio/mpeg" };
const pdf = { uri: "file:///manual.pdf", name: "manual.pdf", mimeType: "application/pdf" };
const service = serviceProducer("https://API.deepseek.com/v1");
const read = (file: typeof photo, producer: string, extra: Partial<FileRecognition> = {}): FileRecognition =>
  ({ index: 0, name: file.name, status: "success", text: "Текст", producer, ...extra });
const at = (startMs: number, endMs: number, text = "Текст") => ({ text, location: { kind: "time" as const, startMs, endMs } });
const on = (page: number, text = "Текст") => ({ text, location: { kind: "page" as const, page } });

test("a reading is bound to one original by its index and name", () => {
  const files = [photo, voice];
  for (const items of [
    [read(voice, TINYASR, { index: 2 })], [read(voice, TINYASR)],
    [read(photo, TESSERACT), read(photo, TESSERACT)], [read(photo, TESSERACT, { text: "  " })],
    [read(voice, TINYASR, { index: 1, status: "error" })],
  ]) expect(() => checkedRecognitions(files, items)).toThrow("invalid_recognition_sources");
  expect(checkedRecognitions(files, [read(voice, TINYASR, { index: 1 })])).toMatchObject([{ index: 1, producer: TINYASR }]);
});

test("a file can only be read by a reader of its kind", () => {
  expect(checkedRecognitions([photo], [read(photo, service)])).toMatchObject([{ producer: "service:api.deepseek.com" }]);
  for (const producer of [TINYASR, GOOGLE_SPEECH, PDF_TEXT, "evil", "service:", "service:evil host"])
    expect(() => checkedRecognitions([photo], [read(photo, producer)])).toThrow("invalid_recognition_producer");
  expect(() => checkedRecognitions([photo], [read(photo, "", { producer: undefined })])).toThrow("invalid_recognition_producer");
  expect(validProducer("text", service)).toBe(false);
});

test("Google diagnostics are not stored in the extraction or in the searchable text", () => {
  const result = { ...read(voice, TINYASR), speechNotice: "Сервис распознавания Google занят." };
  expect(checkedRecognitions([voice], [result])).toEqual([
    { index: 0, status: "success", text: "Текст", producer: TINYASR },
  ]);
});

test("times belong to audio and pages to documents, both in order", () => {
  const bad = (file: typeof photo, producer: string, segments: FileRecognition["segments"]) =>
    expect(() => checkedRecognitions([file], [read(file, producer, { segments })])).toThrow("invalid_recognition_segments");
  bad(photo, TESSERACT, [at(0, 1000)]);
  bad(voice, TINYASR, [at(0, 1500), at(1200, 2500)]);
  bad(voice, TINYASR, [on(1)]);
  bad(pdf, PDF_TEXT, [on(3), on(2)]);
  bad(pdf, PDF_TEXT, []);
  expect(checkedRecognitions([voice], [read(voice, service, { segments: [at(0, 1200), at(1200, 2500)] })])).toHaveLength(1);
});

test("page coverage must agree with the pages that were really read", () => {
  for (const pdfCoverage of [
    { totalPageCount: 2, extractedPageCount: 1, missingPages: [], coverage: "partial" as const },
    { totalPageCount: 2, extractedPageCount: 2, missingPages: [2], coverage: "partial" as const },
    { totalPageCount: 1, extractedPageCount: 1, missingPages: [], coverage: "partial" as const },
  ]) expect(() => checkedRecognitions([pdf], [read(pdf, PDF_TEXT, { segments: [on(2)], pdfCoverage })])).toThrow("invalid_pdf_page_coverage");
  expect(checkedRecognitions([pdf], [read(pdf, PDF_TEXT, { segments: [on(2)],
    pdfCoverage: { totalPageCount: 2, extractedPageCount: 1, missingPages: [1], coverage: "partial" } })])).toHaveLength(1);
});

test("the card names who read the file in plain words", () => {
  expect([TESSERACT, GOOGLE_SPEECH, TINYASR, service, PDF_TEXT, "unknown"].map(readerLabel)).toEqual(
    ["на телефоне", "на телефоне, Google", "на телефоне, TinyASR", "через ИИ, api.deepseek.com", "готовый текст файла", ""]);
  expect([producerKind("image", TESSERACT), producerKind("image", service), producerKind("document", service), producerKind("audio", service)])
    .toEqual(["ocr", "vision", "pdf", "asr"]);
});
