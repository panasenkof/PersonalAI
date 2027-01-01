import { ChatNotePhotos } from "../chat-note-photos";
import { saveMediaNote } from "../attachments";

let mockSize = 3, mockMd5 = "same";
const mockDeleted: string[] = [];
jest.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  Directory: class { uri: string; constructor(...parts: string[]) { this.uri = parts.join("/"); } create() {} },
  File: class {
    uri: string; exists: boolean;
    constructor(dir: { uri: string }|string, name?: string) {
      this.uri = typeof dir==="string" ? dir : dir.uri + "/" + name;
      this.exists = typeof dir==="string";
    }
    get size() { return mockSize; } get md5() { return mockMd5; } delete() { mockDeleted.push(this.uri); }
  },
}));
jest.mock("expo-file-system/legacy", () => ({ copyAsync: jest.fn(async () => {}) }));
jest.mock("../vision-chat-camera", () => ({
  stageChatImageForNote83: jest.fn(async () => "file:///cache/photo.jpg"),
  discardCameraPhotoDraft83: (uri: string) => { if(uri.endsWith("/photo.jpg")) mockDeleted.push(uri); },
}));
jest.mock("../attachments", () => ({ saveMediaNote: jest.fn(async () => "note") }));

const photo = { id: "p", name: "полис.jpg", kind: "image" as const, mime: "image/jpeg", data: "/9j/2Q==", size: 4 };
const pdf = { id: "d", uri: "content://provider/7", name: "полис.pdf", mimeType: "application/pdf", size: 3, md5: "same" };
beforeEach(() => { jest.clearAllMocks(); mockSize = 3; mockMd5 = "same"; mockDeleted.length = 0; });

test("one note keeps the reviewed text, the photo and the document; the private mark is stored", async () => {
  const photos = new ChatNotePhotos();
  const bound = photos.bind("chat", "draft", [photo]);
  await photos.save("guest", "chat", { id: "draft", title: "Полис", body: "До мая", photos: bound, private: true }, [pdf]);
  expect(saveMediaNote).toHaveBeenCalledTimes(1);
  expect(saveMediaNote).toHaveBeenCalledWith("guest", expect.objectContaining({ title: "Полис", body: "До мая", sensitivity: "sensitive",
    files: [expect.objectContaining({ name: "полис.jpg" }), { uri: "file:///cache/persai-incoming/d", name: "полис.pdf", mimeType: "application/pdf" }] }),
    expect.anything());
  expect(mockDeleted).toEqual(["file:///cache/photo.jpg", "file:///cache/persai-incoming/d"]);
});

test("a document alone is saved as an ordinary note", async () => {
  await new ChatNotePhotos().save("guest", "chat", { id: "draft", title: "Полис", body: "До мая" }, [pdf]);
  expect(saveMediaNote).toHaveBeenCalledWith("guest", expect.objectContaining({ sensitivity: "standard" }), expect.anything());
});

test.each(["size", "content"])("a document whose %s changed after the message is not saved under its name", async what => {
  if (what === "size") mockSize = 9; else mockMd5 = "other";
  await expect(new ChatNotePhotos().save("guest", "chat", { id: "draft", title: "Полис", body: "До мая" }, [pdf]))
    .rejects.toThrow("Файл «полис.pdf» изменился или недоступен");
  expect(saveMediaNote).not.toHaveBeenCalled();
});
