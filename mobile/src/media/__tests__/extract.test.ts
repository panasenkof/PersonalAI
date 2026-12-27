import * as FileSystem from "expo-file-system/legacy";
import { testModel } from "../../test-support/connection";
import { decodeSpeech } from "../speech-wav";
import { transcribeOnDevice } from "../device-speech";
import { photoForModel } from "../photo-copy";
import { readFile, readOnDevice, readThroughService } from "../extract";
import * as pdf from "../pdf-pages";
import { deletePdfPagePreview, renderPdfPage } from "../pdf-page-preview";
import { readingConnection } from "../preferences";
import { getRussianOcrStatus, recognizeRussianPdf, recognizeRussianPhoto } from "../russian-ocr";

jest.mock("expo-file-system/legacy", () => ({ getInfoAsync: jest.fn(), deleteAsync: jest.fn(async () => {}), readAsStringAsync: jest.fn(), EncodingType: { Base64: "base64" } }));
jest.mock("../preferences", () => ({ readingConnection: jest.fn() }));
jest.mock("../photo-copy", () => ({ photoForModel: jest.fn() }));
jest.mock("../device-speech", () => ({ transcribeOnDevice: jest.fn() }));
jest.mock("../russian-ocr", () => ({ refreshRussianOcrStatus: jest.fn(), getRussianOcrStatus: jest.fn(),
  recognizeRussianPhoto: jest.fn(), recognizeRussianPdf: jest.fn() }));
jest.mock("../pdf-page-preview", () => ({ renderPdfPage: jest.fn(), deletePdfPagePreview: jest.fn(async () => {}) }));
jest.mock("../speech-wav", () => ({ ...jest.requireActual("../speech-wav"), decodeSpeech: jest.fn(),
  withWavFile: (_: unknown, use: (uri: string) => unknown) => use("file:///cache/speech.wav") }));
jest.mock("expo-file-system", () => ({}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "id" }));

const settings = { ...testModel, apiKey: "secret-key-123", webSearchKey: "" };
const deepseek = { ...settings, baseUrl: "https://api.deepseek.com" };
const photo = { uri: "file:///cache/photo.png", name: "photo.png", mimeType: "image/png" };
const voice = { uri: "file:///cache/voice.m4a", name: "voice.m4a", mimeType: "audio/mp4" };
const scan = { uri: "file:///cache/scan.pdf", name: "scan.pdf", mimeType: "application/pdf" };
const answer = (content: string, finish_reason = "stop") => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason, message: { content } }] }) });
const send = (transport: jest.Mock) => transport as unknown as typeof fetch;
const layer = (pages: [number, string][], pageCount: number) =>
  pdf.validateNativePdfPages({ pageCount, pages: pages.map(([page, text]) => ({ page, text })) });

beforeEach(() => {
  jest.resetAllMocks();
  (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, isDirectory: false, size: 1000 });
  (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue("dGVzdA==");
  (getRussianOcrStatus as jest.Mock).mockReturnValue({ ready: true });
  (recognizeRussianPhoto as jest.Mock).mockResolvedValue("Текст с телефона");
  (deletePdfPagePreview as jest.Mock).mockResolvedValue(undefined);
  (FileSystem.deleteAsync as jest.Mock).mockResolvedValue(undefined);
  (photoForModel as jest.Mock).mockImplementation(async uri => ({ uri, mime: "", temporary: false }));
  jest.spyOn(pdf, "extractPdfPages").mockRejectedValue(new Error("нет текстового слоя"));
});

describe("through the chosen service", () => {
  test("a photo goes in full size with one instruction, the answer names its reader", async () => {
    const transport = jest.fn().mockResolvedValue(answer("Чек 1 240 ₽"));
    expect(await readThroughService(photo, settings, undefined, send(transport)))
      .toEqual({ text: "Чек 1 240 ₽", producer: "service:model.example" });
    expect(transport.mock.calls[0][0]).toBe("https://model.example/v1/chat/completions");
    const [, picture] = JSON.parse(transport.mock.calls[0][1].body).messages[0].content;
    expect(picture.image_url).toEqual({ url: "data:image/png;base64,dGVzdA==", detail: "high" });
  });
  test("a camera original over the limit goes as a bounded copy that is deleted; the phone reads the original", async () => {
    (FileSystem.getInfoAsync as jest.Mock).mockResolvedValue({ exists: true, isDirectory: false, size: 14 * 1024 * 1024 });
    (photoForModel as jest.Mock).mockResolvedValue({ uri: "file:///cache/copy.jpg", mime: "image/jpeg", temporary: true });
    const transport = jest.fn().mockResolvedValue(answer("Итого 419"));
    await readThroughService(photo, settings, undefined, send(transport));
    expect(photoForModel).toHaveBeenCalledWith(photo.uri, 14 * 1024 * 1024, expect.anything());
    expect(JSON.parse(transport.mock.calls[0][1].body).messages[0].content[1].image_url.url).toBe("data:image/jpeg;base64,dGVzdA==");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///cache/copy.jpg", { idempotent: true });
    await readOnDevice(photo);
    expect(recognizeRussianPhoto).toHaveBeenCalledWith(photo, undefined);
  });
  test("Anthropic gets the same photo in its own format", async () => {
    const transport = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ content: [{ type: "text", text: "Рецепт" }] }) });
    await readThroughService(photo, { ...settings, provider: "anthropic", baseUrl: "https://api.anthropic.com/v1" }, undefined, send(transport));
    expect(JSON.parse(transport.mock.calls[0][1].body).messages[0].content[1].source).toMatchObject({ media_type: "image/png", data: "dGVzdA==" });
  });
  test("a cut or empty answer never becomes the text of a file", async () => {
    for (const reply of [answer("Начало", "length"), answer(""), answer("НЕРАЗБОРЧИВО")])
      await expect(readThroughService(photo, settings, undefined, send(jest.fn().mockResolvedValue(reply)))).rejects.toThrow();
    await expect(readThroughService(photo, settings, undefined, send(jest.fn().mockResolvedValue(answer("x".repeat(60_001)))))).rejects.toThrow("60 000");
  });
  test("an error hides an echoed key; a stopped reading and a missing key send nothing", async () => {
    const transport = jest.fn().mockResolvedValue({ ok: false, status: 401, text: async () => "secret-key-123" });
    await expect(readThroughService(photo, settings, undefined, send(transport))).rejects.not.toThrow("secret-key-123");
    transport.mockClear();
    const stopped = new AbortController(); stopped.abort();
    await expect(readThroughService(photo, settings, stopped.signal, send(transport))).rejects.toThrow("остановлен");
    await expect(readThroughService(photo, { ...settings, apiKey: "" }, undefined, send(transport))).rejects.toThrow("ключ");
    expect(transport).not.toHaveBeenCalled();
  });
  test("only pages without a text layer are sent, each as one picture that is deleted", async () => {
    (pdf.extractPdfPages as jest.Mock).mockResolvedValue(layer([[1, "Готовый текст"]], 3));
    (renderPdfPage as jest.Mock).mockImplementation(async (_uri, page) => ({ uri: "file:///cache/p" + page + ".jpg", pageCount: 3 }));
    const transport = jest.fn().mockResolvedValueOnce(answer("Вторая")).mockResolvedValueOnce(answer("НЕРАЗБОРЧИВО"));
    const read = await readThroughService(scan, settings, undefined, send(transport));
    expect(transport).toHaveBeenCalledTimes(2);
    expect(read).toMatchObject({ producer: "service:model.example", pdfCoverage: { totalPageCount: 3, missingPages: [3] },
      segments: [{ text: "Готовый текст", location: { kind: "page", page: 1 } }, { text: "Вторая", location: { kind: "page", page: 2 } }] });
    expect((deletePdfPagePreview as jest.Mock).mock.calls.map(([uri]) => uri)).toEqual(["file:///cache/p2.jpg", "file:///cache/p3.jpg"]);
  });
  test("a digital PDF is never sent", async () => {
    (pdf.extractPdfPages as jest.Mock).mockResolvedValue(layer([[1, "Текст"]], 1));
    const transport = jest.fn();
    expect(await readThroughService(scan, settings, undefined, send(transport))).toMatchObject({ producer: "android-pdf-text" });
    expect(transport).not.toHaveBeenCalled();
  });
  test("a long recording goes to DeepSeek in parts, their texts are joined in order", async () => {
    (decodeSpeech as jest.Mock).mockResolvedValue(new Float32Array(16_000 * 200));
    const transport = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Первая часть" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ text: "вторая" }) });
    expect(await readThroughService(voice, deepseek, undefined, send(transport)))
      .toEqual({ text: "Первая часть\n\nвторая", producer: "service:api.deepseek.com" });
    expect(transport.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://api.deepseek.com/v1/tools/asr"));
  });
  test("another service gets no recording", async () => {
    const transport = jest.fn();
    await expect(readThroughService(voice, settings, undefined, send(transport))).rejects.toThrow("не распознаёт речь");
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("on the phone", () => {
  test("text files need no reader and are never cut", async () => {
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue("Мой рецепт");
    const file = { uri: "file:///cache/note.txt", name: "note.txt" };
    expect(await readOnDevice(file)).toEqual({ text: "Мой рецепт", producer: "source-text" });
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue("a".repeat(60_001));
    await expect(readOnDevice(file)).rejects.toThrow("Разделите");
  });
  test("a photo without the downloaded reader points to the offline list", async () => {
    (getRussianOcrStatus as jest.Mock).mockReturnValue({ ready: false });
    await expect(readOnDevice(photo)).rejects.toThrow("Для работы офлайн");
  });
  test("a scan keeps its real pages, a failed scan keeps the text layer, a stopped one keeps nothing", async () => {
    (recognizeRussianPdf as jest.Mock).mockResolvedValue(layer([[2, "Скан"]], 2));
    expect(await readOnDevice(scan)).toMatchObject({ producer: "android-tesseract-5-rus", pdfCoverage: { missingPages: [1] } });
    (recognizeRussianPdf as jest.Mock).mockRejectedValue(new Error("ocr"));
    (pdf.extractPdfPages as jest.Mock).mockResolvedValue(layer([[1, "Слой"]], 2));
    expect(await readOnDevice(scan)).toMatchObject({ producer: "android-pdf-text", text: expect.stringContaining("Слой") });
    const stopped = new AbortController();
    (recognizeRussianPdf as jest.Mock).mockImplementation(async () => { stopped.abort(); throw new Error("ocr"); });
    await expect(readOnDevice(scan, stopped.signal)).rejects.toThrow("остановлен");
  });
  test("speech keeps the name of the reader that really worked", async () => {
    (transcribeOnDevice as jest.Mock).mockResolvedValue({ text: " Купить молоко ", producer: "mlkit-genai-speech" });
    expect(await readOnDevice(voice)).toEqual({ text: "Купить молоко", producer: "mlkit-genai-speech" });
  });
  test("a local fallback notice stays separate from the searchable transcript", async () => {
    const speechNotice = "Сервис распознавания Google занят.";
    (transcribeOnDevice as jest.Mock).mockResolvedValue({ text: " Девятьсот ", producer: "local-whisper", speechNotice });
    expect(await readOnDevice(voice)).toEqual({ text: "Девятьсот", producer: "local-whisper", speechNotice });
  });
});

describe("one setting decides", () => {
  const signal = () => new AbortController().signal;
  const online = () => (readingConnection as jest.Mock).mockResolvedValue(settings);
  let sent: jest.SpyInstance;
  beforeEach(() => { sent = jest.spyOn(globalThis, "fetch").mockResolvedValue(answer("Текст от сервиса") as never); });
  afterEach(() => sent.mockRestore());
  test("«На телефоне» sends nothing and does not even ask", async () => {
    (readingConnection as jest.Mock).mockResolvedValue(null);
    const maySend = jest.fn();
    expect(await readFile("guest", photo, signal(), maySend)).toMatchObject({ producer: "android-tesseract-5-rus" });
    expect(maySend).not.toHaveBeenCalled(); expect(sent).not.toHaveBeenCalled();
  });
  test("«Через ИИ» reads an ordinary file by the service, a private one by the phone", async () => {
    online();
    expect(await readFile("guest", photo, signal(), async () => true)).toMatchObject({ producer: "service:model.example" });
    expect(await readFile("guest", photo, signal(), async () => false)).toMatchObject({ producer: "android-tesseract-5-rus" });
    expect(sent).toHaveBeenCalledTimes(1);
  });
  test("a refusal is not repeated, the phone reads and says so", async () => {
    online();
    sent.mockResolvedValue({ ok: false, status: 500, text: async () => "" });
    expect(await readFile("guest", photo, signal(), async () => true)).toMatchObject({ producer: "android-tesseract-5-rus" });
    expect(sent).toHaveBeenCalledTimes(1);
  });
  test("a stop during the upload does not start the phone reader", async () => {
    online();
    const stopped = new AbortController();
    sent.mockImplementation(async () => { stopped.abort(); return answer("Поздно"); });
    await expect(readFile("guest", photo, stopped.signal, async () => true)).rejects.toThrow("остановлен");
    expect(recognizeRussianPhoto).not.toHaveBeenCalled();
  });
});
