import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { AttachmentView } from "../AttachmentView";
import { attachmentPreviewKind, readableAttachmentSize } from "../attachmentPresentation";
import { Text } from "react-native";
import { attachmentsForEntity, materializeAttachment } from "../attachments";
import { localExtractionEvidence } from "../../local-memory/extractions";
import { renderPdfPage, deletePdfPagePreview } from "../pdf-page-preview";

const mockDelete = jest.fn();
let mockFocused = true;
let mockAppVisible = true;
const mockPause = jest.fn();
const mockPlay = jest.fn();
const mockAudioPlayer = {
  currentTime: 0, duration: 10,
  addListener: () => ({ remove: jest.fn() }),
  pause: mockPause, play: mockPlay,
};
jest.mock("../../components/BottomSheet", () => ({ BottomSheet: ({ visible, children }: any) => visible ? children : null }));
jest.mock("expo-file-system", () => ({
  File: class {
    uri: string;
    constructor(uri: string) { this.uri = uri; }
    get exists() { return true; }
    delete() { mockDelete(this.uri); }
  },
}));
jest.mock("expo-video", () => ({
  useVideoPlayer: () => mockAudioPlayer,
  VideoView: () => null,
}));
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => mockFocused, useNavigation: () => ({ navigate: mockNavigate }) }));
jest.mock("../../security/visibility", () => ({ useApplicationVisible: () => mockAppVisible }));
jest.mock("../../theme", () => ({
  useTheme: () => ({ bg: "#070D20", panel: "#14213D", soft: "#26395C", line: "#445574",
    text: "#F6F8FF", muted: "#ABBAD8", secondary: "#30CAED", err: "#FF9FAF" }),
}));
jest.mock("../../local-memory/errors", () => ({ memoryErrorMessage: (e: Error) => e.message }));
jest.mock("../../local-memory/extractions", () => ({ localExtractionEvidence: jest.fn() }));
jest.mock("../pdf-page-preview", () => ({ renderPdfPage: jest.fn(), deletePdfPagePreview: jest.fn(async () => {}) }));
const mockNavigate = jest.fn(), mockSaveOriginal = jest.fn(), mockDisk = jest.fn();
jest.mock("../save-file", () => ({ SAVE_PLACES: [{ id: "phone", label: "На телефон" }, { id: "disk", label: "На Яндекс Диск" }], removeCopy: jest.fn(),
  saveOriginal: (...a: unknown[]) => mockSaveOriginal(...a) }));
jest.mock("../../yandex-disk/account", () => ({ inspectDisk: () => mockDisk() }));
jest.mock("../attachments", () => ({
  attachmentsForEntity: jest.fn(),
  materializeAttachment: jest.fn(),
}));
const items = [
  { id: "photo", entity_id: "note", name: "снимок.jpg", mime: "image/jpeg", size: 2048 },
  { id: "audio", entity_id: "note", name: "голос.mp3", mime: "audio/mpeg", size: 880000 },
  { id: "other", entity_id: "note", name: "document.bin", mime: "application/octet-stream", size: 100 },
];
beforeEach(() => {
  jest.clearAllMocks();
  mockAudioPlayer.currentTime = 0; mockAudioPlayer.duration = 10;
  mockFocused = true; mockAppVisible = true;
  (attachmentsForEntity as jest.Mock).mockResolvedValue(items);
  (localExtractionEvidence as jest.Mock).mockResolvedValue([]);
  (renderPdfPage as jest.Mock).mockImplementation(async (_uri,page) => ({uri:"file:///cache/persai-pdf-page-previews/page-"+page+".jpg",page,pageCount:3}));
  (materializeAttachment as jest.Mock).mockImplementation(async (_profile, att) => "file:///preview/" + att.id);
});

/** The full text is read on opening; the card asks only who read the file last. */
const saved = (run: unknown) => (localExtractionEvidence as jest.Mock).mockImplementation(
  async (_profile, _entity, _file, limit) => limit === 10 ? [run] : []);
const notRead = () => expect(localExtractionEvidence).not.toHaveBeenCalledWith(
  expect.anything(), expect.anything(), expect.anything(), 10);

test("labels types and sizes without accessing original bytes", () => {
  expect(attachmentPreviewKind({ name: "sound.mp3", mime: "application/octet-stream" })).toBe("audio");
  expect(attachmentPreviewKind({ name: "photo.png", mime: "image/png" })).toBe("image");
  expect(attachmentPreviewKind({ name: "video.mp4", mime: "video/mp4" })).toBe("video");
  expect(attachmentPreviewKind({ name: "file.pdf", mime: "application/pdf" })).toBe("document");
  expect(readableAttachmentSize(512)).toBe("512 Б");
  expect(readableAttachmentSize(2048)).toBe("2.0 КБ");
});

test("lists attachments encrypted and only decrypts the explicitly opened one", async () => {
  const screen = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(screen.getByText("Файлы · 3")).toBeTruthy());
  expect(materializeAttachment).not.toHaveBeenCalled();
  expect(screen.queryByText("document.bin")).toBeNull();
  expect(screen.getByLabelText("Показать остальные · 1")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Показать остальные · 1"));
  expect(screen.getByText("document.bin")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Открыть файл document.bin"));
  expect(screen.getByText(/Встроенный просмотр этого формата/)).toBeTruthy();
  expect(materializeAttachment).not.toHaveBeenCalled();
  fireEvent.press(screen.getByLabelText("Открыть фото снимок.jpg"));
  await waitFor(() => expect(screen.getByLabelText("Просмотр изображения снимок.jpg")).toBeTruthy());
  expect(materializeAttachment).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(screen.getByLabelText("Воспроизвести аудио")).toBeTruthy());
  expect(materializeAttachment).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText("Просмотр изображения снимок.jpg")).toBeNull();
  expect(mockDelete).toHaveBeenCalledWith("file:///preview/photo");
  fireEvent.press(screen.getByLabelText("Воспроизвести аудио"));
  expect(mockPlay).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("file:///preview/audio"));
  expect(mockPause).toHaveBeenCalled();
});

test("losing focus closes and cleans the preview", async () => {
  const screen = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(screen.getByText("Файлы · 3")).toBeTruthy());
  fireEvent.press(screen.getByLabelText("Открыть фото снимок.jpg"));
  await waitFor(() => expect(screen.getByLabelText("Просмотр изображения снимок.jpg")).toBeTruthy());
  mockFocused = false;
  screen.rerender(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("file:///preview/photo"));
  expect(screen.queryByLabelText("Просмотр изображения снимок.jpg")).toBeNull();
});

test("failed decryption shows retry instead of losing the encrypted original", async () => {
  (materializeAttachment as jest.Mock).mockRejectedValueOnce(new Error("Оригинал повреждён"));
  const screen = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(screen.getByText("Файлы · 3")).toBeTruthy());
  fireEvent.press(screen.getByLabelText("Открыть фото снимок.jpg"));
  await waitFor(() => expect(screen.getByText("Оригинал повреждён")).toBeTruthy());
  fireEvent.press(screen.getByLabelText("Повторить просмотр снимок.jpg"));
  await waitFor(() => expect(screen.getByLabelText("Просмотр изображения снимок.jpg")).toBeTruthy());
  expect(materializeAttachment).toHaveBeenCalledTimes(2);
});


test("native media preview error hides the broken image and offers a retry", async () => {
  const screen = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(screen.getByText("Файлы · 3")).toBeTruthy());
  fireEvent.press(screen.getByLabelText("Открыть фото снимок.jpg"));
  await waitFor(() => expect(screen.getByLabelText("Просмотр изображения снимок.jpg")).toBeTruthy());
  fireEvent(screen.getByLabelText("Просмотр изображения снимок.jpg"), "onError");
  await waitFor(() => expect(screen.queryByLabelText("Просмотр изображения снимок.jpg")).toBeNull());
  fireEvent.press(screen.getByLabelText("Повторить просмотр снимок.jpg"));
  await waitFor(() => expect(screen.getByLabelText("Просмотр изображения снимок.jpg")).toBeTruthy());
  expect(materializeAttachment).toHaveBeenCalledTimes(2);
});

test("a released native player cannot throw from cleanup", async () => {
  const screen = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => screen.getByLabelText("Прослушать аудио голос.mp3"));
  fireEvent.press(screen.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => screen.getByLabelText("Воспроизвести аудио"));
  mockPause.mockImplementationOnce(() => { throw new Error("Shared object released"); });
  expect(() => screen.unmount()).not.toThrow();
  expect(mockDelete).toHaveBeenCalledWith("file:///preview/audio");
});

test("F1: transcript stays local until the original is opened; a verified time seeks the same player", async () => {
  saved({
    producerKind: "asr", status: "partial", coverage: "unknown",
    segments: [
      { id: "first", text: "Привет", location: { kind: "time", startMs: 1250, endMs: 2450 } },
      { id: "second", text: "Это аудиозаметка", location: { kind: "time", startMs: 2450, endMs: 3900 } },
    ],
  });
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(ui.getByText("Файлы · 3")).toBeTruthy());
  notRead();
  expect(materializeAttachment).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(ui.getByLabelText("Перейти к 0:01 · Привет")).toBeTruthy());
  expect(localExtractionEvidence).toHaveBeenCalledWith("guest", "note", "audio", 10);
  expect(mockPlay).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Перейти к 0:01 · Привет"));
  expect(mockAudioPlayer.currentTime).toBe(1.25);
  expect(mockPlay).toHaveBeenCalledTimes(1);
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("file:///preview/audio"));
  expect(mockPause).toHaveBeenCalled();
});

test("F1: unknown positions show searchable transcript as text without a fake seek", async () => {
  saved({
    producerKind: "asr", status: "partial", coverage: "unknown",
    segments: [
      { id: "unknown", text: "Запись без таймкодов", location: { kind: "unknown" } },
      { id: "invalid", text: "Некорректный таймкод", location: { kind: "time", startMs: 0, endMs: 90_000_000 } },
    ],
  });
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => ui.getByLabelText("Прослушать аудио голос.mp3"));
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(ui.getByText("Запись без таймкодов")).toBeTruthy());
  expect(ui.getByText("Некорректный таймкод")).toBeTruthy();
  expect(ui.queryByLabelText(/Перейти к/)).toBeNull();
  expect(mockPlay).not.toHaveBeenCalled();
});

test("F1: a reported time beyond actual duration never seeks or plays", async () => {
  mockAudioPlayer.duration = 2;
  saved({
    producerKind: "asr", status: "partial", coverage: "unknown",
    segments: [{ id: "future", text: "Дальше конца", location: { kind: "time", startMs: 5000, endMs: 6000 } }],
  });
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => ui.getByLabelText("Прослушать аудио голос.mp3"));
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => ui.getByLabelText("Перейти к 0:05 · Дальше конца"));
  fireEvent.press(ui.getByLabelText("Перейти к 0:05 · Дальше конца"));
  expect(mockPlay).not.toHaveBeenCalled();
  expect(mockAudioPlayer.currentTime).toBe(0);
  expect(ui.getByText("Временная отметка выходит за пределы записи.")).toBeTruthy();
});

test("F1: a late transcript read cannot re-open a closed audio preview", async () => {
  let resolveEvidence!: (runs: any[]) => void;
  (localExtractionEvidence as jest.Mock).mockImplementationOnce(() =>
    new Promise(resolve => { resolveEvidence = resolve; }));
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => ui.getByLabelText("Прослушать аудио голос.mp3"));
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(localExtractionEvidence).toHaveBeenCalledWith("guest", "note", "audio", 10));
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("file:///preview/audio"));
  await act(async () => resolveEvidence([{
    producerKind: "asr", status: "complete", coverage: "unknown",
    segments: [{ id: "late", text: "Текст уже закрыт", location: { kind: "time", startMs: 0, endMs: 1000 } }],
  }]));
  expect(ui.queryByText("Текст уже закрыт")).toBeNull();
  expect(mockPlay).not.toHaveBeenCalled();
});

test("F1: absent ASR evidence never claims that a transcript exists", async () => {
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => ui.getByLabelText("Прослушать аудио голос.mp3"));
  fireEvent.press(ui.getByLabelText("Прослушать аудио голос.mp3"));
  await waitFor(() => expect(ui.getByText(/пока нет сохранённого транскрипта/)).toBeTruthy());
  expect(ui.queryByLabelText(/Перейти к/)).toBeNull();
});

test("search photo opens the exact original immediately and never substitutes a missing id", async () => {
  const screen = render(<AttachmentView profile="guest" entityId="note" photoAttachmentId="photo" />);
  await waitFor(() => expect(materializeAttachment).toHaveBeenCalledWith("guest",items[0],expect.anything()));
  expect(screen.queryByText("голос.mp3")).toBeNull();
  screen.rerender(<AttachmentView profile="guest" entityId="note" photoAttachmentId="deleted" />);
  await waitFor(() => expect(screen.getByText("Источник изменён или недоступен. Повторите поиск.")).toBeTruthy());
  expect(materializeAttachment).toHaveBeenCalledTimes(1);
});


test("step 8 D: PDF text opens only on demand and stays bound to actual page evidence", async () => {
  const pdf={id:"pdf",entity_id:"note",name:"manual.pdf",mime:"application/pdf",size:12345};
  (attachmentsForEntity as jest.Mock).mockResolvedValue([pdf]);
  saved({
    producerKind:"pdf",segments:[
      {text:"Первая часть",location:{kind:"page",page:1}},
      {text:"Вторая часть",location:{kind:"page",page:1}},
      {text:"Последняя фраза",location:{kind:"page",page:3}},
    ],
  });
  const ui=render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(()=>expect(ui.getByText("manual.pdf")).toBeTruthy());
  expect(materializeAttachment).not.toHaveBeenCalled();
  notRead();
  fireEvent.press(ui.getByLabelText("Открыть PDF manual.pdf"));
  await waitFor(()=>expect(ui.getByText("Страница 3 · текстовый слой")).toBeTruthy());
  expect(ui.getByText("Первая частьВторая часть")).toBeTruthy();
  expect(ui.getByText("Последняя фраза")).toBeTruthy();
  expect(ui.queryByText("Страница 2 · текстовый слой")).toBeNull();
  expect(ui.getByText(/Переход из результата поиска/)).toBeTruthy();
  expect(localExtractionEvidence).toHaveBeenCalledWith("guest","note","pdf",10);
  fireEvent.press(ui.getByLabelText("Открыть PDF manual.pdf"));
  await waitFor(()=>expect(mockDelete).toHaveBeenCalledWith("file:///preview/pdf"));
});
test("step 8 D: no fabricated PDF page if no saved source evidence",async()=>{
  const pdf={id:"pdf",entity_id:"note",name:"scan.pdf",mime:"application/pdf",size:400};
  (attachmentsForEntity as jest.Mock).mockResolvedValue([pdf]);
  const ui=render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(()=>ui.getByLabelText("Открыть PDF scan.pdf"));
  fireEvent.press(ui.getByLabelText("Открыть PDF scan.pdf"));
  await waitFor(()=>expect(ui.getByText(/Постраничный текст не сохранён/)).toBeTruthy());
  expect(ui.queryByText("Страница 1 · текстовый слой")).toBeNull();
});


test("E2a original PDF pages are opened on demand, one at a time; closing deletes previews",async()=>{
  const pdf={id:"pdf",entity_id:"note",name:"scan.pdf",mime:"application/pdf",size:3000};
  (attachmentsForEntity as jest.Mock).mockResolvedValue([pdf]);
  const ui=render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(()=>ui.getByLabelText("Открыть PDF scan.pdf"));
  expect(renderPdfPage).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Открыть PDF scan.pdf"));
  await waitFor(()=>expect(ui.getByLabelText("Исходная страница PDF 1")).toBeTruthy());
  expect(ui.getByText("Страница 1 из 3")).toBeTruthy();
  expect(renderPdfPage).toHaveBeenCalledWith("file:///preview/pdf",1,expect.anything());
  fireEvent.press(ui.getByLabelText("Следующая страница PDF"));
  await waitFor(()=>expect(ui.getByLabelText("Исходная страница PDF 2")).toBeTruthy());
  await waitFor(()=>expect(deletePdfPagePreview).toHaveBeenCalledWith("file:///cache/persai-pdf-page-previews/page-1.jpg"));
  expect(ui.getByText(/Сканы видны, но текст на них пока не найден поиском/)).toBeTruthy();
  expect(ui.queryByText("Страница 2 · текстовый слой")).toBeNull();
  fireEvent.press(ui.getByLabelText("Открыть PDF scan.pdf"));
  await waitFor(()=>expect(deletePdfPagePreview).toHaveBeenCalledWith("file:///cache/persai-pdf-page-previews/page-2.jpg"));
  expect(mockDelete).toHaveBeenCalledWith("file:///preview/pdf");
});
test("E2a PDF preview is discarded when the app loses focus",async()=>{
  const pdf={id:"pdf",entity_id:"note",name:"manual.pdf",mime:"application/pdf",size:3000};
  (attachmentsForEntity as jest.Mock).mockResolvedValue([pdf]);
  const ui=render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(()=>ui.getByLabelText("Открыть PDF manual.pdf"));
  fireEvent.press(ui.getByLabelText("Открыть PDF manual.pdf"));
  await waitFor(()=>ui.getByLabelText("Исходная страница PDF 1"));
  mockFocused=false;
  ui.rerender(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(()=>expect(deletePdfPagePreview).toHaveBeenCalledWith("file:///cache/persai-pdf-page-previews/page-1.jpg"));
});

test("four+ files stay compact until requested; collapsing securely unmounts their preview", async () => {
  const many = [
    ...items,
    { id: "fourth", entity_id: "note", name: "дополнение.jpg", mime: "image/jpeg", size: 1200 },
    { id: "fifth", entity_id: "note", name: "ещё.jpg", mime: "image/jpeg", size: 1200 },
  ];
  (attachmentsForEntity as jest.Mock).mockResolvedValueOnce(many);
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  await waitFor(() => expect(ui.getByText("Файлы · 5")).toBeTruthy());
  expect(ui.getByText("снимок.jpg")).toBeTruthy();
  expect(ui.getByText("голос.mp3")).toBeTruthy();
  expect(ui.queryByText("дополнение.jpg")).toBeNull();
  expect(materializeAttachment).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Показать остальные · 3"));
  expect(ui.getByText("дополнение.jpg")).toBeTruthy();
  expect(materializeAttachment).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Открыть фото дополнение.jpg"));
  await waitFor(() => expect(ui.getByLabelText("Просмотр изображения дополнение.jpg")).toBeTruthy());
  fireEvent.press(ui.getByLabelText("Свернуть вложения"));
  await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("file:///preview/fourth"));
  expect(ui.queryByText("дополнение.jpg")).toBeNull();
  expect(ui.getByText("Файлы · 5")).toBeTruthy();
  expect(ui.getByLabelText("Показать остальные · 3")).toBeTruthy();
});

test("photo search keeps its exact source without disclosure", async () => {
  const ui = render(<AttachmentView profile="guest" entityId="note" photoAttachmentId="photo" />);
  await waitFor(() => expect(ui.getByText("Файлы · 1")).toBeTruthy());
  expect(ui.queryByLabelText(/Показать остальные/)).toBeNull();
  expect(ui.queryByText("голос.mp3")).toBeNull();
});

test("reading again stands under the text it produced, without opening the original", async () => {
  (attachmentsForEntity as jest.Mock).mockResolvedValue([items[0]]);
  const recognize = jest.fn();
  const screen = render(<AttachmentView profile="guest" entityId="note" onRecognize={recognize}><Text>Итого 350</Text></AttachmentView>);
  fireEvent.press(await screen.findByText("Распознать заново"));
  expect(recognize).toHaveBeenCalledWith(items[0]);
  expect(materializeAttachment).not.toHaveBeenCalled();
  // Nothing was read yet: the same action has its plain name.
  screen.rerender(<AttachmentView profile="guest" entityId="note" onRecognize={recognize} />);
  expect(screen.getByText("Распознать")).toBeTruthy();
  screen.rerender(<AttachmentView profile="guest" entityId="note" />);
  expect(screen.queryByTestId("note-recognize")).toBeNull();
});

test("text without files stays visible and offers nothing to read; a video is never offered", async () => {
  (attachmentsForEntity as jest.Mock).mockResolvedValue([]);
  const screen = render(<AttachmentView profile="guest" entityId="note" onRecognize={jest.fn()}><Text>Текст ссылки</Text></AttachmentView>);
  await waitFor(() => expect(Boolean(screen.queryByText("Файлы"))).toBe(false));
  expect(screen.getByText("Текст ссылки")).toBeTruthy();
  expect(screen.queryByTestId("note-recognize")).toBeNull();
  screen.unmount();
  (attachmentsForEntity as jest.Mock).mockResolvedValue([{ ...items[0], name: "клип.mp4", mime: "video/mp4" }]);
  const video = render(<AttachmentView profile="guest" entityId="note" onRecognize={jest.fn()} />);
  expect(await video.findByText("клип.mp4")).toBeTruthy();
  expect(video.queryByTestId("note-recognize")).toBeNull();
});

test("X013: reading, gaps and retry follow the actual original even when names and list order differ",async()=>{
  const unread={...items[0],name:"билет.pdf",mime:"application/pdf"};
  const partial={...unread,id:"partial"};
  (attachmentsForEntity as jest.Mock).mockResolvedValue([partial,unread]);
  const payload={source_files:[unread.name,partial.name],source_attachment_ids:[unread.id,partial.id],
    source_unread_files:[0],source_pdf_coverage:[{index:1,total_page_count:3,extracted_page_count:2,missing_pages:[2]}]};
  const onRecognize=jest.fn();
  const props={profile:"guest",entityId:"note",payload};
  const screen=render(<AttachmentView {...props} reading />);
  expect(await screen.findByText(/Читаю вложения/)).toBeTruthy();
  expect(screen.queryByText(/нет текста для поиска/)).toBeNull();
  screen.rerender(<AttachmentView {...props} onRecognize={onRecognize} />);
  expect(await screen.findByText(/нет текста для поиска/)).toBeTruthy();
  expect(screen.getByText(/Без извлечённого текста: стр. 2/)).toBeTruthy();
  expect(screen.queryByText(/OCR пока не выполнялся/)).toBeNull();
  // Several files share one text, so the action asks which original to read.
  fireEvent.press(screen.getByTestId("note-recognize"));
  expect(onRecognize).not.toHaveBeenCalled();
  fireEvent.press(await screen.findByLabelText("Распознать файл 1 билет.pdf"));
  expect(onRecognize).toHaveBeenCalledWith(unread);
});

test("each file has its own delete button that neither opens nor deletes by itself", async () => {
  const remove = jest.fn();
  const screen = render(<AttachmentView profile="guest" entityId="note" onRemove={remove} />);
  fireEvent.press(await screen.findByLabelText("Удалить голос.mp3"));
  expect(remove).toHaveBeenCalledWith(items[1], items);
  expect(materializeAttachment).not.toHaveBeenCalled();
  screen.rerender(<AttachmentView profile="guest" entityId="note" />);
  expect(screen.queryByLabelText("Удалить голос.mp3")).toBeNull();
});

test("an original of any type is saved to the chosen place; an unconnected Disk opens its settings", async () => {
  const ui = render(<AttachmentView profile="guest" entityId="note" />);
  fireEvent.press(await ui.findByLabelText("Показать остальные · 1"));
  fireEvent.press(ui.getByLabelText("Открыть файл document.bin"));
  mockDisk.mockResolvedValueOnce({ connected: false });
  fireEvent.press(ui.getByLabelText("Сохранить файл document.bin"));
  fireEvent.press(ui.getByLabelText("На Яндекс Диск"));
  await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("SettingsDetail", { topic: "disk" }));
  expect(mockSaveOriginal).not.toHaveBeenCalled();
  mockSaveOriginal.mockResolvedValueOnce(undefined);
  await waitFor(() => expect(ui.getByLabelText("Сохранить файл document.bin").props.accessibilityState.disabled).toBe(false));
  fireEvent.press(ui.getByLabelText("Сохранить файл document.bin"));
  fireEvent.press(ui.getByLabelText("На телефон"));
  await ui.findByText("Файл сохранён в выбранном месте.");
  expect(mockSaveOriginal).toHaveBeenCalledWith("guest", "phone", items[2], expect.any(Function));
});
