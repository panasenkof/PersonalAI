import { createToolCatalog } from "../tool-catalog";
import type { DirectAgentOptions } from "../engine";
import { confirmSaveFile, previewNoteFile, type SaveFileProposal } from "../save-file";
const mockFiles = new Map<string, { data: number[]; gone?: boolean }>();
let mockUnlocked = true;
const mockOriginal = jest.fn(), mockDisk = jest.fn();
let mockDuring = () => {};
jest.mock("expo-file-system", () => ({ FileMode: { ReadOnly: "r", WriteOnly: "w" }, File: class {
  uri: string;
  constructor(address: string) { this.uri = address; }
  get file() { return mockFiles.get(this.uri)!; }
  get exists() { return !this.file.gone; }
  get size() { return this.file.data.length; }
  get md5() { return this.file.data.join(); }
  delete() { this.file.gone = true; }
  open() { let done = false; const file = this.file; return { close() {}, readBytes: () => { if (done) return new Uint8Array(); done = true; return new Uint8Array(file.data); },
    writeBytes: (b: Uint8Array) => { file.data.push(...b); } }; }
} }));
jest.mock("../../../modules/persai-export", () => ({ createDocumentAsync: async () => { mockDuring(); return "content://docs/document/1"; } }));
jest.mock("../../security/native-interaction", () => ({ withNativeInteraction: (work: () => unknown) => work() }));
jest.mock("../../yandex-disk/api", () => ({ saveToDisk: (...a: unknown[]) => mockDisk(...a) }));
jest.mock("../../media/attachments", () => ({ materializeAttachment: (...a: unknown[]) => mockOriginal(...a) }));
jest.mock("../../local-memory/storage", () => ({ ...jest.requireActual("../../local-memory/storage"), localMemorySessionUnlocked: () => mockUnlocked }));
const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = jest.requireActual("../../local-memory/storage");

function database() {
  const sqlite = new DatabaseSync(":memory:"); sqlite.exec(SCHEMA_SQL);
  sqlite.prepare("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at) VALUES ('c','Р','c','standard','2026')").run();
  for (const [id, s] of [["open", "standard"], ["closed", "secret"]]) sqlite.prepare(`INSERT INTO memory_entities(id,collection_id,domain,title,payload_json,record_status,sensitivity,created_at,updated_at,record_version,kind)
    VALUES (?,'c','notes','Полис','{}','active',?,'2026-10-01T09:00:00.000Z','2026-10-01T09:00:00.000Z',2,'note')`).run(id, s);
  for (const [id, e] of [["a", "open"], ["b", "open"], ["p", "closed"]]) sqlite.prepare("INSERT INTO memory_attachments VALUES (?,?,'полис.pdf','application/pdf',3,'2026')").run(id, e);
  return { sqlite, getFirstAsync: async (q: string, p: any[] = []) => sqlite.prepare(q).get(...p) ?? null, getAllAsync: async (q: string, p: any[] = []) => sqlite.prepare(q).all(...p) } as any;
}
const noteFile: SaveFileProposal = { name: "полис.pdf", mime: "application/pdf", size: 3,
  origin: { kind: "note", version: 2, title: "Полис", attachment: { id: "a", entity_id: "open", name: "полис.pdf", mime: "application/pdf", size: 3 } as any } };
beforeEach(() => {
  mockFiles.clear(); mockFiles.set("file:///copy", { data: [1, 2, 3] }); mockFiles.set("content://docs/document/1", { data: [] });
  mockUnlocked = true; mockDuring = () => {}; mockDisk.mockReset(); mockOriginal.mockReset().mockResolvedValue("file:///copy");
});

test("only an open note of the seen version gives a file; two files with one name need a choice", async () => {
  const db = database();
  expect(await previewNoteFile(db, { id: "open", version: 2 }, null)).toEqual({ choose: [{ attachmentId: "a", name: "полис.pdf", size: 3 }, { attachmentId: "b", name: "полис.pdf", size: 3 }] });
  expect(await previewNoteFile(db, { id: "open" }, "b")).toMatchObject({ origin: { attachment: { id: "b" }, version: 2 } });
  expect(await previewNoteFile(db, { id: "open", version: 2 }, "p")).toHaveProperty("choose");
  expect(await previewNoteFile(db, { id: "open", version: 1 }, "a")).toBeUndefined();
  expect(await previewNoteFile(db, { id: "closed" }, "p")).toBeUndefined();
});
test("the exact original goes to the phone after a repeated access check; the private copy is removed", async () => {
  expect(await confirmSaveFile("me", noteFile, "phone", () => true)).toEqual({ name: "полис.pdf", place: "phone" });
  expect(mockOriginal).toHaveBeenCalledWith("me", expect.anything(), undefined, expect.objectContaining({ attachmentId: "a", recordId: "open", recordVersion: 2 }));
  expect(mockFiles.get("content://docs/document/1")).toEqual({ data: [1, 2, 3] });
  expect(mockFiles.get("file:///copy")?.gone).toBe(true);
});
test("the Disk gets the same copy and a failure removes it too", async () => {
  mockDisk.mockRejectedValueOnce(new Error("Нет места"));
  await expect(confirmSaveFile("me", noteFile, "disk", () => true)).rejects.toThrow("Нет места");
  expect(mockDisk).toHaveBeenCalledWith("me", expect.objectContaining({ uri: "file:///copy" }), "полис.pdf");
  expect(mockFiles.get("file:///copy")?.gone).toBe(true);
});
test("a changed note or a lock while choosing a place writes nothing", async () => {
  mockOriginal.mockRejectedValueOnce(new Error("memory_source_not_available_or_stale"));
  await expect(confirmSaveFile("me", noteFile, "phone", () => true)).rejects.toThrow("memory_source");
  expect(mockFiles.get("content://docs/document/1")).toEqual({ data: [], gone: true });
  mockFiles.set("content://docs/document/1", { data: [] });
  mockDuring = () => { mockUnlocked = false; };
  await expect(confirmSaveFile("me", noteFile, "phone", () => true)).rejects.toThrow("устарело");
  expect(mockFiles.get("content://docs/document/1")?.data).toEqual([]);
  await expect(confirmSaveFile("me", noteFile, "disk", () => false)).rejects.toThrow("устарело");
  expect(mockDisk).not.toHaveBeenCalled();
});

function catalog(patch: Partial<DirectAgentOptions> = {}) {
  const message = jest.fn((kind: string, n: number): SaveFileProposal | undefined => kind === "photo" ? undefined : { name: "д" + n, mime: "", size: 1, origin: { kind: "message", key: "k" + n } });
  const note = jest.fn(async (_id: string, _v: number | undefined, file: string | null) => file ? { ...noteFile, origin: { ...noteFile.origin, attachment: { id: file } } } as any : { choose: [{ attachmentId: "a", name: "x", size: 1 }] });
  const c = createToolCatalog({ settings: { provider: "openai-compatible", model: "m", baseUrl: "https://model.example/v1", apiKey: "k", webSearchKey: "" }, prompt: "Сохрани", history: [], propose: jest.fn(), verifyNotes: jest.fn(),
    lookup: async () => [{ id: "open", title: "Полис", body: "x", version: 2 }], localPhotoCount: 1, saveFile: { documents: ["д1", "д2"], message, note }, ...patch } as any, []);
  return { c, note, save: (args: object) => c.run("propose_save_file", { noteId: null, attachmentId: null, photo: null, document: null, ...args }) as Promise<any> };
}
test("the model names a found note or a file of the message; nothing is saved by the call", async () => {
  const { c, note, save } = catalog();
  expect(await save({ noteId: "open" })).toMatchObject({ error: "unknown_note" });
  await c.run("search_local_notes", { query: "полис" });
  expect(await save({ noteId: "open" })).toMatchObject({ error: "choose_file", files: [{ attachmentId: "a" }] });
  expect(await save({ noteId: "open", attachmentId: "a" })).toMatchObject({ status: "awaiting_user_confirmation", saved: false });
  expect(note).toHaveBeenLastCalledWith("open", 2, "a");
  expect(await save({ noteId: "open", attachmentId: "a" })).toMatchObject({ error: "already_proposed" });
  expect(await save({ document: 2 })).toMatchObject({ name: "д2" });
  expect(await save({ photo: 1 })).toMatchObject({ error: "original_missing" });
  for (const bad of [{}, { document: 3 }, { document: 1, photo: 1 }, { attachmentId: "a" }]) expect(await save(bad)).toMatchObject({ error: "invalid_arguments" });
  expect(c.finish().saveProposals).toHaveLength(2);
});
test("no more than five cards; without the option there is no tool", async () => {
  const { save } = catalog({ saveFile: { documents: Array(6).fill("д"), note: jest.fn(), message: (_k, n) => ({ name: "д", mime: "", size: 1, origin: { kind: "message", key: "k" + n } }) } });
  for (let n = 1; n <= 5; n++) expect(await save({ document: n })).toMatchObject({ saved: false });
  expect(await save({ document: 6 })).toMatchObject({ error: "save_limit" });
  expect(catalog({ saveFile: undefined }).c.definitions.map(d => d.name)).not.toContain("propose_save_file");
});
