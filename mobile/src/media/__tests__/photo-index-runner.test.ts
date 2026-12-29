import { SCHEMA_SQL } from "../../local-memory/storage";
import { getPhotoIndexState, indexWaitingPhotos } from "../photo-index-runner";
import { photoSearchReadiness83 } from "../photo-readiness";
import { localMemorySessionUnlocked, onLocalMemorySessionChange, withLocalMemoryDatabase } from "../../local-memory/storage";
import { fingerprintExtractionSource } from "../../local-memory/extractions";
import { indexSavedPhoto83 } from "../vision-index-attachment";
import { readyNativeVisionModel83 } from "../vision-native-model";

jest.mock("../../local-memory/storage", () => ({
  SCHEMA_SQL: jest.requireActual("../../local-memory/storage").SCHEMA_SQL,
  localMemorySessionUnlocked: jest.fn(), onLocalMemorySessionChange: jest.fn(), withLocalMemoryDatabase: jest.fn(),
}));
jest.mock("../../local-memory/extractions", () => ({
  fingerprintExtractionSource: jest.fn(),
}));
jest.mock("../vision-index-attachment", () => ({ indexSavedPhoto83: jest.fn() }));
jest.mock("../vision-native-model", () => ({ readyNativeVisionModel83: jest.fn() }));

const unlocked = localMemorySessionUnlocked as jest.Mock;
const database = withLocalMemoryDatabase as jest.Mock;
const fingerprint = fingerprintExtractionSource as jest.Mock;
const indexOne = indexSavedPhoto83 as jest.Mock;
const model = readyNativeVisionModel83 as jest.Mock;
const modelSpace = "eg2|vision|768|sha256:" + "a".repeat(64);
const altSpace = "eg2|vision|768|sha256:" + "b".repeat(64);
const info = (space = modelSpace) => ({
  modelName: "vision-model.litertlm", modelSha256: space.slice(-64), modelSpace: space,
});
const { DatabaseSync } = require("node:sqlite");
const db = { getAllAsync: jest.fn() };
let sqlite: any;
let lock: (unlocked: boolean) => void = () => {};
const now = "2026-12-27T00:00:00Z";
const collection = (id: string, sensitivity: string) => sqlite.prepare(
  "INSERT INTO memory_collections(id,name,slug,sensitivity,created_at) VALUES(?,?,?,?,?)").run(id, id, id, sensitivity, now);
const photo = (id: string, { section = "open", sensitivity = "inherit", mime = "image/jpeg", status = "active" } = {}) => {
  sqlite.prepare(`INSERT INTO memory_entities(id,collection_id,domain,payload_json,source_kind,sensitivity,record_status,record_version,created_at,updated_at)
    VALUES(?,?,'notes','{}','user',?,?,1,?,?)`).run("note-" + id, section, sensitivity, status, now, now);
  sqlite.prepare("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES(?,?,?,?,1,?)")
    .run(id, "note-" + id, id, mime, now);
};
const prepared = (id: string) => sqlite.prepare(
  "INSERT INTO memory_attachment_vectors(attachment_id,model,dim,source_version,vector,created_at) VALUES(?,?,768,?,?,?)")
  .run(id, modelSpace, id.padEnd(64, "0"), new Uint8Array(3072), now);
beforeEach(() => {
  jest.clearAllMocks();
  sqlite = new DatabaseSync(":memory:"); sqlite.exec(SCHEMA_SQL);
  collection("open", "standard"); collection("closed", "sensitive");
  unlocked.mockReturnValue(true);
  (onLocalMemorySessionChange as jest.Mock).mockImplementation(fn => { lock = fn; return () => {}; });
  model.mockResolvedValue(info());
  database.mockImplementation(async (_profile: string, work: (connection: any) => Promise<unknown>) => work(db));
  db.getAllAsync.mockImplementation(async (sql: string, params: unknown[]) => sqlite.prepare(sql).all(...params));
  fingerprint.mockImplementation(async (_db: unknown, id: string) => id + "-current");
  indexOne.mockImplementation(async (_profile: string, id: string) => { prepared(id); return { indexed: true, attachmentId: id, modelSpace }; });
});
const touched = () => indexOne.mock.calls.map(call => call[1]);

test("every waiting photo is prepared once, private, trashed and other files stay out", async () => {
  photo("a"); photo("b"); photo("done"); prepared("done");
  photo("section", { section: "closed" }); photo("private", { sensitivity: "sensitive" });
  photo("trash", { status: "trashed" }); photo("sound", { mime: "audio/mpeg" });
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a", "b"]);
  expect(getPhotoIndexState()).toEqual({ running: false, done: 2, left: 0, failed: 0 });
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a", "b"]);
});
test("one broken photo is passed over and tried again on the next pass", async () => {
  photo("a"); photo("b");
  indexOne.mockRejectedValueOnce(new Error("native image failure"));
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a", "b"]);
  expect(getPhotoIndexState()).toMatchObject({ done: 1, failed: 1 });
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a", "b", "a"]);
});
test("a photo saved during a pass is not missed even when it sorts first", async () => {
  jest.useFakeTimers();
  try {
    photo("b");
    indexOne.mockImplementationOnce(async (_profile, id) => { prepared(id); photo("a"); void indexWaitingPhotos("guest"); return { indexed: true }; });
    await indexWaitingPhotos("guest");
    expect(touched()).toEqual(["b"]);
    await jest.runAllTimersAsync();
    expect(touched()).toEqual(["b", "a"]);
  } finally { jest.useRealTimers(); }
});
test("a lock stops the pass and nothing starts without the model", async () => {
  photo("a"); photo("b");
  indexOne.mockImplementationOnce(async (_profile, _id, signal) => { lock(false); expect(signal.aborted).toBe(true); throw new Error("locked"); });
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a"]);
  model.mockResolvedValue(null);
  await indexWaitingPhotos("guest");
  unlocked.mockReturnValue(false);
  await indexWaitingPhotos("guest");
  expect(touched()).toEqual(["a"]);
});

test.each([
  [[],"empty"],
  [[{attachmentId:"a",indexedVersion:null}],"unprepared"],
  [[{attachmentId:"a",indexedVersion:"old"}],"unprepared"],
  [[{attachmentId:"a",indexedVersion:"a-current"}],"ready"],
  [[{attachmentId:"a",indexedVersion:"a-current"},{attachmentId:"b",indexedVersion:null}],"partial"],
  [Array.from({length:5},(_,i)=>({attachmentId:String(i),indexedVersion:null})),"unprepared"],
])("readiness is source-aware",async (items,expected)=>{
  db.getAllAsync.mockResolvedValue(items);
  expect((await photoSearchReadiness83("guest")).state).toBe(expected);
  expect(indexOne).not.toHaveBeenCalled();
});
test("a larger library is counted in full, without private notes",async()=>{
  fingerprint.mockImplementation(async(_db:unknown,id:string)=>id.padEnd(64,"0"));
  const ids=Array.from({length:12},(_,i)=>"p"+(10+i));
  ids.forEach(id=>photo(id)); ids.forEach(prepared);
  photo("private",{sensitivity:"sensitive"});
  expect(await photoSearchReadiness83("guest")).toEqual({state:"ready",total:12,ready:12});
  photo("new");
  expect(await photoSearchReadiness83("guest")).toEqual({state:"partial",total:13,ready:12});
});
test("readiness refuses missing model, model change, cancellation and lock",async()=>{
  model.mockResolvedValueOnce(null);
  expect((await photoSearchReadiness83("guest")).state).toBe("model_missing");
  db.getAllAsync.mockResolvedValue([]);
  model.mockResolvedValueOnce(info()).mockResolvedValueOnce(info(altSpace));
  await expect(photoSearchReadiness83("guest")).rejects.toThrow("vision_model_changed");
  const aborter=new AbortController();aborter.abort();
  await expect(photoSearchReadiness83("guest",aborter.signal)).rejects.toThrow("vision_index_cancelled");
  unlocked.mockReturnValue(false);
  await expect(photoSearchReadiness83("guest")).rejects.toThrow("application_locked");
});
