import {telegramSavedAlreadyImported,telegramSavedAlbumAlreadyImported,telegramSavedReceiptFingerprint} from '../attachments';
import { SqliteMemoryRepository } from '../../local-memory/repository';
import { appendNoteAttachments, writeOriginal, materializeAttachment, saveMediaNote, savedOriginalRevision, applyRecognitionCandidate, MAX_ORIGINAL_BYTES, MAX_ORIGINALS_PER_NOTE } from '../attachments';
import { SCHEMA_SQL } from '../../local-memory/storage';
import { reindexAll } from '../../local-memory/search-index';
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
let mockUnlocked = true;
let mockDb: any;
const mockFiles = new Map<string, Uint8Array>();
let mockFailure = false;
let mockFailUri = '';
const mockSizes = new Map<string, number>();
let mockMaxRead = 0;
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  randomUUID: () => require('node:crypto').randomUUID(),
  digest: async (_a: string, bytes: Uint8Array) => new Uint8Array(require('node:crypto').createHash('sha256').update(bytes).digest()).buffer,
  digestStringAsync: async (_a: string, text: string) => require('node:crypto').createHash('sha256').update(text).digest('hex'),
}));
jest.mock('../../local-memory/storage', () => ({
  ...jest.requireActual('../../local-memory/storage'),
  localMemorySessionUnlocked: () => mockUnlocked,
  waitForApplicationSession: async()=>{},
  onLocalMemorySessionChange: ()=>()=>{},
  withLocalMemoryDatabase: async (_p: string, cb: any) => cb(mockDb),
}));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' }, FileMode: { ReadOnly: 'r', WriteOnly: 'w' },
  Directory: class { uri: string; constructor(...parts: any[]) { this.uri = parts.join('/'); } create() {} },
  File: class {
    uri: string;
    constructor(...parts: any[]) { this.uri = parts.map(p => p.uri || p).join('/'); }
    get size() { return mockSizes.get(this.uri) ?? mockFiles.get(this.uri)?.length ?? 0; }
    get md5() { return mockFiles.has(this.uri) ? require('node:crypto').createHash('md5').update(mockFiles.get(this.uri)).digest('hex') : null; }
    get exists() { return mockFiles.has(this.uri); }
    create() { mockFiles.set(this.uri, new Uint8Array()); }
    delete() { mockFiles.delete(this.uri); }
    open() {
      const uri = this.uri; let offset = 0;
      return { size: mockFiles.get(uri)?.length, close() {}, readBytes(n: number) {
        mockMaxRead = Math.max(mockMaxRead, n);
        if ((mockFailure || mockFailUri === uri) && offset > 0) throw new Error('disk read failed');
        const bytes = mockFiles.get(uri)!.slice(offset, offset + n); offset += bytes.length; return bytes;
      }, writeBytes(bytes: Uint8Array) { mockFiles.set(uri, new Uint8Array([...mockFiles.get(uri)!, ...bytes])); } };
    }
  },
}));
let sqlite: any;
beforeEach(() => {
  sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON;'); sqlite.exec(SCHEMA_SQL);
  mockDb = {
    execAsync: async (s: string) => sqlite.exec(s),
    runAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).run(...p),
    getFirstAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).get(...p) || null,
    getAllAsync: async (s: string, p: any[] = []) => sqlite.prepare(s).all(...p),
  };
  mockUnlocked = true; mockFailure = false; mockFailUri = ''; mockMaxRead = 0; mockFiles.clear(); mockSizes.clear();
  mockFiles.set('file:///photo.png', new Uint8Array(600_000).fill(83));
});
afterEach(() => sqlite.close());
jest.mock("../../direct-agent/agent-preferences",()=>({loadModelCallLimit:async()=>4}));
jest.mock("../vision-chat-camera",()=>({
  discardCameraPhotoDraft83:(uri:string)=>mockFiles.delete(uri),
  stageChatImageForNote83:async(file:{data:string})=>{
    const uri="file:///copy.jpg";
    mockFiles.set(uri,Buffer.from(file.data,"base64"));
    return uri;
  },
}));

test("X002/X011/X013: the reviewed camera draft writes one original, rolls back a failed read and releases its temporary file",async()=>{
  const {DirectChatStore}=require("../../direct-agent/chat-store") as typeof import("../../direct-agent/chat-store");
  const {parseConversation}=require("../../direct-agent/conversations") as typeof import("../../direct-agent/conversations");
  let snapshot="";
  const repo={load:async()=>[],save:async(c:unknown)=>{snapshot=JSON.stringify(c);},remove:async()=>{}};
  const runner=jest.fn(async options=>{
    options.propose({title:"Покупка",body:"Итого 420 ₽",kind:"fact"});
    return {text:"Проверьте сумму",sources:[],requests:1};
  });
  const settings={provider:"openai",apiKey:"test",model:"model",allowWeb:false} as any;
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const chat=()=>store.getSnapshot().conversations[0];
  const photo={id:"camera",name:"Снимок.jpg",kind:"image" as const,mime:"image/jpeg",data:"/9j/2Q==",size:4};
  const originalUri="file:///photo.png";
  const originalBytes=mockFiles.get(originalUri)!;
  const count=(table:string)=>sqlite.prepare("SELECT count(*) n FROM "+table).get().n;
  store.setAttachments(chat().id,[photo],{attachment:photo,originalUri});
  store.setQuestion("Сохрани сумму с чека");
  await store.send(settings);
  const first=chat().drafts[0];
  expect(first.photos).toEqual({count:1,originals:1});
  expect(mockFiles.has(originalUri)).toBe(true);
  store.editDraft(first.id,"body","Итого 430 ₽");
  await store.approve(first,true);
  expect(chat().draftError?.message).toContain("изменился");
  expect(count("memory_entities")).toBe(0);
  const reviewed=chat().drafts[0];
  mockFailure=true;
  await store.approve(reviewed,true);
  expect(chat().draftError).toBeDefined();
  expect(count("memory_attachments")).toBe(0);
  expect(count("memory_entities")).toBe(0);
  expect(mockFiles.has(originalUri)).toBe(true);
  await store.checkpoint();
  expect(snapshot).not.toContain(originalUri);
  expect(snapshot).not.toContain(photo.data);
  expect(JSON.parse(snapshot).drafts[0].photos).toEqual({count:1,originals:1});
  // Existing APKs persisted the old checkbox. Restoring it cannot authorize a save.
  const legacy=JSON.parse(snapshot);
  legacy.drafts[0].photos.include=true;
  const restored=parseConversation(JSON.stringify(legacy))!;
  expect(restored.drafts[0].photos).toEqual({count:1,originals:1});
  mockFailure=false;
  await Promise.all([store.approve(reviewed,true),store.approve(reviewed,true)]);
  expect(chat().drafts).toEqual([]);
  expect(count("memory_entities")).toBe(1);
  expect(count("memory_attachments")).toBe(1);
  expect(sqlite.prepare("SELECT payload_json FROM memory_entities").get().payload_json).toContain("Итого 430 ₽");
  expect(mockFiles.has(originalUri)).toBe(false);
  const saved=sqlite.prepare("SELECT * FROM memory_attachments").get();
  const uri=await materializeAttachment("guest",saved);
  expect(Buffer.compare(Buffer.from(mockFiles.get(uri)!), Buffer.from(originalBytes))).toBe(0);
  store.dispose();

  const reopened=new DirectChatStore("guest",{...repo,load:async()=>[restored]},runner);
  await reopened.initialize();
  const previous=reopened.getSnapshot().conversations[0].drafts[0];
  await reopened.approve(previous);
  expect(reopened.getSnapshot().conversations[0].draftError?.message).toContain("Выберите");
  await reopened.approve(previous,true);
  expect(reopened.getSnapshot().conversations[0].draftError).toBeDefined();
  expect(count("memory_entities")).toBe(1);
  expect(runner).toHaveBeenCalledTimes(1);
  reopened.dispose();
});

const input = { file: { uri: 'file:///photo.png', name: 'photo.png', mimeType: 'image/png' }, title: 'Фото', body: '', sensitivity: 'sensitive' as const };
test('saves original without transcript, bounds memory, preserves bytes on reopen and deduplicates retries', async () => {
  const id = await saveMediaNote('guest', input);
  expect(await saveMediaNote('guest', input)).toBe(id);
  expect(sqlite.prepare('SELECT count(*) AS n FROM memory_entities').get().n).toBe(1);
  expect(mockMaxRead).toBeLessThanOrEqual(256 * 1024);
  const attachment = sqlite.prepare('SELECT * FROM memory_attachments').get();
  const uri = await materializeAttachment('guest', attachment);
  expect(Buffer.from(mockFiles.get(uri)!)).toEqual(Buffer.from(mockFiles.get(input.file.uri)!));
  expect(sqlite.prepare('SELECT payload_json FROM memory_entities').get().payload_json).not.toContain('bytes');
  sqlite.prepare('DELETE FROM memory_entities WHERE id=?').run(id);
  expect(sqlite.prepare('SELECT count(*) AS n FROM memory_attachment_parts').get().n).toBe(0);
});
test('partial write and cancellation roll back note, attachment, index and receipt together', async () => {
  mockFailure = true;
  await expect(saveMediaNote('guest', input)).rejects.toThrow('disk read failed');
  for (const table of ['memory_entities', 'memory_attachments', 'memory_attachment_parts', 'memory_search_fts', 'memory_received_shares']) expect(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n).toBe(0);
  const controller = new AbortController(); controller.abort();
  await expect(saveMediaNote('guest', input, controller.signal)).rejects.toThrow('остановлено');
});
test('refuses corrupted original and removes partial plaintext preview', async () => {
  await saveMediaNote('guest', input);
  sqlite.prepare("UPDATE memory_attachment_parts SET sha256='broken' WHERE ord=1").run();
  await expect(materializeAttachment('guest', sqlite.prepare('SELECT * FROM memory_attachments').get())).rejects.toThrow('повреждён');
  expect([...mockFiles.keys()]).toEqual([input.file.uri]);
});
test('changed file at same URI is a new note; locked session cannot read or write', async () => {
  const first = await saveMediaNote('guest', input);
  mockFiles.set(input.file.uri, new Uint8Array([1, 2]));
  expect(await saveMediaNote('guest', input)).not.toBe(first);
  mockUnlocked = false;
  await expect(saveMediaNote('guest', input)).rejects.toThrow('application_locked');
  await expect(materializeAttachment('guest', sqlite.prepare('SELECT * FROM memory_attachments LIMIT 1').get())).rejects.toThrow('application_locked');
});
test('refuses remote originals and empty originals', async () => {
  await expect(writeOriginal(mockDb, 'id', { ...input.file, uri: 'https://example.org/a.png' })).rejects.toThrow('локальный');
  mockFiles.set(input.file.uri, new Uint8Array());
  await expect(saveMediaNote('guest', input)).rejects.toThrow('непустой');
});


const multi = [
  { uri: "file:///photo.png", name: "photo.png", mimeType: "image/png" },
  { uri: "file:///voice.mp3", name: "voice.mp3", mimeType: "audio/mpeg" },
  { uri: "file:///recipe.txt", name: "recipe.txt", mimeType: "text/plain" },
];

test("three originals share one encrypted note, preserve names, chunks, and receipt deduplication", async () => {
  mockFiles.set(multi[1].uri, new Uint8Array(400_000).fill(14));
  mockFiles.set(multi[2].uri, new Uint8Array(1200).fill(22));
  const request = { files: multi, title: "Семейная подборка", body: "Моя подпись", extractedText: "Файл 1: photo.png\nЧек\n\nФайл 2: voice.mp3\nРазговор", sensitivity: "standard" as const };
  const id = await saveMediaNote("guest", request);
  expect(await saveMediaNote("guest", request)).toBe(id);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
  const originals = sqlite.prepare("SELECT * FROM memory_attachments").all();
  expect(originals).toHaveLength(3);
  expect(originals.map((x: any) => x.name).sort()).toEqual(multi.map(x => x.name).sort());
  for (const row of originals) {
    const uri = await materializeAttachment("guest", row);
    const original = multi.find(m => m.name === row.name)!;
    expect(Buffer.from(mockFiles.get(uri)!)).toEqual(Buffer.from(mockFiles.get(original.uri)!));
  }
  const payload = JSON.parse(sqlite.prepare("SELECT payload_json FROM memory_entities").get().payload_json);
  expect(payload.source_files).toEqual(multi.map(f => f.name));
  expect(payload.extracted_text).toContain("voice.mp3");
  expect(mockMaxRead).toBeLessThanOrEqual(256 * 1024);
});

test("a failed second file rolls back the entire transaction (note and all chunks)", async () => {
  mockFiles.set(multi[1].uri, new Uint8Array(600_000).fill(31));
  mockFailUri = multi[1].uri;
  await expect(saveMediaNote("guest", { files: multi.slice(0, 2), title: "Two", body: "", sensitivity: "standard" })).rejects.toThrow("disk read failed");
  for (const table of ["memory_entities", "memory_attachments", "memory_attachment_parts", "memory_received_shares"])
    expect(sqlite.prepare("SELECT count(*) n FROM " + table).get().n).toBe(0);
});

test("multiple originals cannot exceed limits and cannot mix two file input formats", async () => {
  await expect(saveMediaNote("guest", { files: Array(MAX_ORIGINALS_PER_NOTE + 1).fill(multi[0]), title: "Too many", body: "", sensitivity: "standard" })).rejects.toThrow("10 вложений");
  await expect(saveMediaNote("guest", { file: multi[0], files: multi, title: "Both", body: "", sensitivity: "standard" })).rejects.toThrow("одним способом");
  mockSizes.set(multi[0].uri, 81 * 1024 * 1024);
  await expect(saveMediaNote("guest", { files: [multi[0]], title: "Too big", body: "", sensitivity: "standard" })).rejects.toThrow("80 МБ");
  mockSizes.set(multi[0].uri, 50 * 1024 * 1024);
  mockSizes.set(multi[1].uri, 40 * 1024 * 1024);
  await expect(saveMediaNote("guest", { files: multi.slice(0, 2), title: "Together too big", body: "", sensitivity: "standard" })).rejects.toThrow("Размер вложений вместе не должен превышать 80 МБ.");
});


async function savedNote() {
  const id = await saveMediaNote('guest', { ...input, body: 'Keep my text', sourceUrl: 'https://example.org/source' });
  return (await new SqliteMemoryRepository(mockDb).entity(id))!;
}
function snapshot() {
  return ['memory_entities', 'memory_attachments', 'memory_attachment_parts', 'memory_revisions', 'memory_search_fts']
    .map(table => sqlite.prepare('SELECT * FROM ' + table).all());
}
test('append preserves text, classification and provenance; PDF bytes survive reopen and stale retries do not duplicate', async () => {
  const before = await savedNote(), pdf = {uri:'file:///doc.pdf', name:'doc.pdf', mimeType:'application/pdf'};
  mockFiles.set(pdf.uri, new Uint8Array([37, 80, 68, 70, 45, 49]));
  const after = await appendNoteAttachments('guest', before.id, before.record_version, [pdf]);
  expect(after.record_version).toBe(before.record_version + 1);
  for (const key of ['title', 'sensitivity', 'collection_id', 'record_status'] as const) expect(after[key]).toEqual(before[key]);
  expect(after.payload).toMatchObject({...before.payload,source_unread_files:[0,1]});
  expect(after.payload.source_files).toEqual(['photo.png', 'doc.pdf']);
  const row = sqlite.prepare("SELECT * FROM memory_attachments WHERE name='doc.pdf'").get();
  const uri = await materializeAttachment('guest', row);
  expect(mockFiles.get(uri)).toEqual(mockFiles.get(pdf.uri));
  await expect(appendNoteAttachments('guest', before.id, before.record_version, [pdf])).rejects.toThrow('stale_memory_version');
  expect(sqlite.prepare('SELECT COUNT(*) n FROM memory_attachments').get().n).toBe(2);
});
test('failed second append file rolls back revision, index and every new original', async () => {
  const note = await savedNote(), before = snapshot();
  mockFiles.set(multi[1].uri, new Uint8Array(600000)); mockFailUri = multi[1].uri;
  await expect(appendNoteAttachments('guest', note.id, note.record_version, multi.slice(0, 2))).rejects.toThrow('disk read failed');
  expect(snapshot()).toEqual(before);
});
test.each(['abort', 'lock'])('mid-write %s leaves existing note and originals intact', async mode => {
  const note = await savedNote(), before = snapshot(), controller = new AbortController();
  const run = mockDb.runAsync;
  mockDb.runAsync = async (sql: string, params: any[]) => {
    const result = await run(sql, params);
    if (sql.startsWith('INSERT INTO memory_attachment_parts')) {
      if (mode === 'abort') controller.abort(); else mockUnlocked = false;
    }
    return result;
  };
  await expect(appendNoteAttachments('guest', note.id, note.record_version, [input.file], controller.signal)).rejects.toThrow();
  expect(snapshot()).toEqual(before);
});
test('append limits include existing originals, disallow trash and remote input', async () => {
  const note = await savedNote(), before = snapshot();
  await expect(appendNoteAttachments('guest', note.id, note.record_version, Array(10).fill(input.file))).rejects.toThrow('10 вложений');
  mockSizes.set(input.file.uri, MAX_ORIGINAL_BYTES);
  await expect(appendNoteAttachments('guest', note.id, note.record_version, [input.file])).rejects.toThrow('вместе');
  await expect(appendNoteAttachments('guest', note.id, note.record_version, [{...input.file, uri:'https://example.org/a.png'}])).rejects.toThrow('локальный');
  expect(snapshot()).toEqual(before);
  sqlite.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run(note.id);
  await expect(appendNoteAttachments('guest', note.id, note.record_version, [input.file])).rejects.toThrow('корзины');
});

test("single original with extracted text records UNKNOWN locator and producer without pretending PDF page",async()=>{
  const id=await saveMediaNote("guest",{...input,extractedText:"Отдельно распознанный текст"});
  const attachment=sqlite.prepare("SELECT id FROM memory_attachments WHERE entity_id=?").get(id);
  const run=sqlite.prepare("SELECT * FROM memory_extractions WHERE attachment_id=?").get(attachment.id);
  expect(run).toMatchObject({producer_kind:"unknown",producer_id:"legacy-media-extract",
    coverage:"unknown",status:"partial"});
  expect(run.source_version).toMatch(/^[a-f0-9]{64}$/);
  const segment=sqlite.prepare("SELECT * FROM memory_extraction_segments WHERE extraction_id=?").get(run.id);
  expect(segment.text).toBe("Отдельно распознанный текст");
  expect(segment.location_kind).toBe("unknown");
  expect(segment.page).toBeNull();
  expect(segment.start_ms).toBeNull();
  expect(segment.end_ms).toBeNull();
  expect(await saveMediaNote("guest",{...input,extractedText:"Отдельно распознанный текст"})).toBe(id);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_extractions").get().n).toBe(1);
});

test("combined recognitions of two originals are not falsely bound to either source",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const id=await saveMediaNote("guest",{files:[input.file,{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"}],
    title:"Заметка",body:"Текст",extractedText:"Содержимое обоих файлов",sensitivity:"sensitive"});
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_attachments WHERE entity_id=?").get(id).n).toBe(2);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_extractions").get().n).toBe(0);
  expect(sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id).payload_json).toContain("Содержимое обоих файлов");
});

test("mixed successful and failed recognitions bind to exact original indices, not joint text", async () => {
  const files = [input.file,
    { uri: "file:///voice.mp3", name: "voice.mp3", mimeType: "audio/mpeg" },
    { uri: "file:///draft.txt", name: "draft.txt", mimeType: "text/plain" }];
  mockFiles.set(files[1].uri, new Uint8Array([1,2,3]));
  mockFiles.set(files[2].uri, new Uint8Array([4,5,6]));
  const request = {
    files, title: "Три источника", body: "Моя подпись", sensitivity: "standard" as const,
    extractedText: "Распознанное и отредактированное резюме общего анализа",
    recognitions: [
      { index: 0, name: "photo.png", status: "success" as const, text: "Чек: кофе 350" },
      { index: 1, name: "voice.mp3", status: "error" as const, error: "Неизвестный сервис" },
      { index: 2, name: "draft.txt", status: "success" as const, text: "Договор подписан" },
    ],
  };
  const id=await saveMediaNote("guest",request);
  expect(await saveMediaNote("guest",request)).toBe(id);
  const rows=sqlite.prepare(`SELECT a.name,s.text,r.producer_kind,s.location_kind,
      r.status,r.coverage FROM memory_extraction_segments s
      JOIN memory_extractions r ON r.id=s.extraction_id
      JOIN memory_attachments a ON a.id=r.attachment_id ORDER BY a.name`).all();
  expect(rows).toEqual([
    expect.objectContaining({name:"draft.txt",text:"Договор подписан",producer_kind:"text",
      location_kind:"unknown",status:"partial",coverage:"unknown"}),
    expect.objectContaining({name:"photo.png",text:"Чек: кофе 350",producer_kind:"vision",
      location_kind:"unknown",status:"partial",coverage:"unknown"}),
  ]);
  expect(sqlite.prepare("SELECT COUNT(*) n FROM memory_extractions").get().n).toBe(2);
  expect(sqlite.prepare("SELECT COUNT(*) n FROM memory_attachments").get().n).toBe(3);
  expect(sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id).payload_json)
    .toContain("отредактированное резюме");
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?").get('"договор"').n).toBe(1);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?").get('"резюме"').n).toBe(0);
});

test("duplicate filenames are disambiguated by selection indices, not by names",async()=>{
  const files = [input.file,{...input.file,uri:"file:///alternate.png"}];
  mockFiles.set(files[1].uri,new Uint8Array([1,2,3]));
  const id=await saveMediaNote("guest",{
    files, title:"Одинаковые имена",body:"",sensitivity:"standard",
    recognitions:[
      {index:0,name:"photo.png",status:"success",text:"Первая фотография"},
      {index:1,name:"photo.png",status:"success",text:"Вторая фотография"},
    ],
  });
  const rows=sqlite.prepare(`SELECT a.id,s.text FROM memory_extraction_segments s
       JOIN memory_extractions r ON r.id=s.extraction_id JOIN memory_attachments a ON a.id=r.attachment_id
       WHERE a.entity_id=?`).all(id);
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((r:any)=>r.id)).size).toBe(2);
  expect(new Set(rows.map((r:any)=>r.text))).toEqual(new Set(["Первая фотография","Вторая фотография"]));
});

test("rejects forged source indices/names and duplicate source receipts without changing memory",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const files=[input.file,{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"}];
  const good={files,title:"Источники",body:"",sensitivity:"standard" as const};
  const invalid=[
    [{index:2,name:"voice.mp3",status:"success",text:"Текст"}],
    [{index:0,name:"voice.mp3",status:"success",text:"Текст"}],
    [{index:0,name:"photo.png",status:"success",text:"А"},{index:0,name:"photo.png",status:"success",text:"Б"}],
    [{index:0,name:"photo.png",status:"success",text:"   "}],
    [{index:1,name:"voice.mp3",status:"error",text:"Нельзя"}],
  ];
  for(const items of invalid){
    await expect(saveMediaNote("guest",{...good,recognitions:items as any})).rejects.toThrow("invalid_recognition_sources");
  }
  for(const table of ["memory_entities","memory_attachments","memory_extractions","memory_extraction_segments","memory_extraction_fts"])
    expect(sqlite.prepare("SELECT COUNT(*) n FROM "+table).get().n).toBe(0);
});

test("a per-file extraction failure rolls back parent note, originals and FTS together",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const old=mockDb.runAsync;
  mockDb.runAsync=async (sql:string,params:any[]=[])=>{
    if(sql.includes("INSERT INTO memory_extraction_segments"))throw new Error("simulated_segment_disk_failure");
    return old(sql,params);
  };
  await expect(saveMediaNote("guest",{files:[input.file,{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"}],
    title:"Транзакция",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:"photo.png",status:"success",text:"Провал записи"}]}))
    .rejects.toThrow("simulated_segment_disk_failure");
  for(const table of ["memory_entities","memory_attachments","memory_attachment_parts","memory_extractions","memory_extraction_segments","memory_extraction_fts","memory_received_shares"])
    expect(sqlite.prepare("SELECT COUNT(*) n FROM "+table).get().n).toBe(0);
});

test("Unicode ASR transcript splits into valid SQLCipher segments without cutting surrogate pairs",async()=>{
  const rich="🎵".repeat(3200);
  const id=await saveMediaNote("guest",{...input,
    recognitions:[{index:0,name:"photo.png",status:"success",text:rich}]});
  const texts=sqlite.prepare(`SELECT s.text FROM memory_extraction_segments s
      JOIN memory_extractions r ON r.id=s.extraction_id
      JOIN memory_attachments a ON a.id=r.attachment_id
      WHERE a.entity_id=? ORDER BY s.ord`).all(id).map((r:any)=>r.text);
  expect(texts).toHaveLength(2);
  expect(texts.join("")).toBe(rich);
  expect(texts.every((text:string)=>text.length<=6000)).toBe(true);
});

test("real provider-reported ASR time intervals survive save and source FTS",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const id=await saveMediaNote("guest",{
    file:{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"},
    title:"Расшифровка",body:"",sensitivity:"standard",
    extractedText:"Проверенный текст и разбор",
    recognitions:[{index:0,name:"voice.mp3",status:"success",text:"Привет мир",
      segments:[
        {text:"Привет",location:{kind:"time",startMs:0,endMs:1200}},
        {text:"мир",location:{kind:"time",startMs:1200,endMs:2500}},
      ]}],
  });
  const runs=sqlite.prepare(`SELECT r.producer_id,r.producer_revision,s.text,s.location_kind,
    s.start_ms,s.end_ms FROM memory_extraction_segments s JOIN memory_extractions r
    ON r.id=s.extraction_id JOIN memory_attachments a ON a.id=r.attachment_id
    WHERE a.entity_id=? ORDER BY s.ord`).all(id);
  expect(runs).toEqual([
    expect.objectContaining({producer_id:"openai-whisper-1",producer_revision:"official-segment-time-v1",
      text:"Привет",location_kind:"time",start_ms:0,end_ms:1200}),
    expect.objectContaining({producer_id:"openai-whisper-1",
      text:"мир",location_kind:"time",start_ms:1200,end_ms:2500}),
  ]);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?")
    .get('"привет"').n).toBe(1);
});

test("H-ASR1: official online audio producer persists in existing SQLCipher extraction without invented timestamps",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const id=await saveMediaNote("guest",{
    file:{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"},
    title:"Голосовая заметка",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:"voice.mp3",status:"success",text:"Купить молоко",asrProducerId:"openai:gpt-transcribe"}],
  });
  const rows=sqlite.prepare(`SELECT r.producer_kind,r.producer_id,r.producer_revision,s.location_kind,s.text
    FROM memory_extraction_segments s JOIN memory_extractions r ON r.id=s.extraction_id
    JOIN memory_attachments a ON a.id=r.attachment_id WHERE a.entity_id=?`).all(id);
  expect(rows).toEqual([expect.objectContaining({
    producer_kind:"asr",producer_id:"openai:gpt-transcribe",
    producer_revision:"file-asr-v1",location_kind:"unknown",text:"Купить молоко",
  })]);
});

test("H-ASR1: forged ASR provenance on a photo or unknown provider never persists",async()=>{
  const audio={uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"};
  mockFiles.set(audio.uri,new Uint8Array([1,2,3]));
  await expect(saveMediaNote("guest",{
    file:audio,title:"Подмена",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:"voice.mp3",status:"success",text:"Текст",asrProducerId:"evil:spyware"}],
  })).rejects.toThrow("invalid_asr_producer");
  await expect(saveMediaNote("guest",{
    ...input,recognitions:[{index:0,name:input.file.name,status:"success",text:"Текст",asrProducerId:"openai:gpt-transcribe"}],
  })).rejects.toThrow("invalid_asr_producer");
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extractions").get().n).toBe(0);
});

test("forged ASR interval on image, overlapping or unbounded times fail before any writes",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  const voice={uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"};
  const image={index:0,name:"photo.png",status:"success" as const,text:"Изображение",
    segments:[{text:"Изображение",location:{kind:"time" as const,startMs:0,endMs:1000}}]};
  await expect(saveMediaNote("guest",{...input,recognitions:[image]}))
    .rejects.toThrow("invalid_recognition_segments");
  const overlapping={file:voice,title:"ASR",body:"",sensitivity:"standard" as const,
    recognitions:[{index:0,name:"voice.mp3",status:"success" as const,text:"Привет мир",
      segments:[{text:"Привет",location:{kind:"time" as const,startMs:0,endMs:1500}},
        {text:"мир",location:{kind:"time" as const,startMs:1200,endMs:2500}}]}]};
  await expect(saveMediaNote("guest",overlapping)).rejects.toThrow("invalid_recognition_segments");
  for(const table of ["memory_entities","memory_extractions","memory_attachment_parts","memory_extraction_fts"])
    expect(sqlite.prepare("SELECT count(*) n FROM "+table).get().n).toBe(0);
});

test("digital PDF real page evidence is linked to its original and indexed without fake pages",async()=>{
  const pdf={uri:"file:///manual.pdf",name:"manual.pdf",mimeType:"application/pdf"};
  mockFiles.set(pdf.uri,new Uint8Array([37,80,68,70,45,49]));
  const id=await saveMediaNote("guest",{
    file:pdf,title:"Инструкция",body:"Моя заметка",sensitivity:"standard",
    extractedText:"Страница 2: Цепь\n\nСтраница 4: Подключение",
    recognitions:[{index:0,name:pdf.name,status:"success",text:"Цепь Подключение",segments:[
      {text:"Цепь",location:{kind:"page",page:2}},
      {text:"Подключение",location:{kind:"page",page:4}},
    ]}],
  });
  const rows=sqlite.prepare(`SELECT r.producer_kind,r.producer_id,r.producer_revision,s.text,
    s.location_kind,s.page FROM memory_extraction_segments s
    JOIN memory_extractions r ON r.id=s.extraction_id
    JOIN memory_attachments a ON a.id=r.attachment_id
    WHERE a.entity_id=? ORDER BY s.ord`).all(id);
  expect(rows).toEqual([
    expect.objectContaining({producer_kind:"pdf",producer_id:"android-pdf-text",producer_revision:"native-page-v1",
      text:"Цепь",location_kind:"page",page:2}),
    expect.objectContaining({producer_kind:"pdf",text:"Подключение",location_kind:"page",page:4}),
  ]);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?")
    .get('"подключение"').n).toBe(1);
  const original=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const reopened=await materializeAttachment("guest",original);
  expect(mockFiles.get(reopened)).toEqual(mockFiles.get(pdf.uri));
});
test("a forged page number on audio or non-monotonic PDF pages are rejected before writes",async()=>{
  mockFiles.set("file:///voice.mp3",new Uint8Array([1,2,3]));
  mockFiles.set("file:///manual.pdf",new Uint8Array([37,80,68,70]));
  const pdf={uri:"file:///manual.pdf",name:"manual.pdf",mimeType:"application/pdf"};
  await expect(saveMediaNote("guest",{
    file:pdf,title:"Неверный порядок",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:"manual.pdf",status:"success",text:"проверка",segments:[
      {text:"Часть 1",location:{kind:"page",page:3}},
      {text:"Часть 2",location:{kind:"page",page:2}},
    ]}],
  })).rejects.toThrow("invalid_recognition_segments");
  await expect(saveMediaNote("guest",{
    file:{uri:"file:///voice.mp3",name:"voice.mp3",mimeType:"audio/mpeg"},
    title:"Фальшивая страница",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:"voice.mp3",status:"success",text:"проверка",segments:[
      {text:"Не страница",location:{kind:"page",page:1}},
    ]}],
  })).rejects.toThrow("invalid_recognition_segments");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_entities").get().n).toBe(0);
});

test("SEC-08/SEARCH-06/MEDIA-05: verified search original must recheck record revision and ACL at open",async()=>{
  const id=await saveMediaNote("guest",{...input,sensitivity:"standard"});
  const source=sqlite.prepare("SELECT id,record_version,collection_id FROM memory_entities WHERE id=?").get(id);
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const locator:import("../../local-memory/types").VerifiedOriginalLocator={
    attachmentId:attachment.id,recordId:id,recordVersion:source.record_version,
    name:attachment.name,mime:attachment.mime,size:attachment.size,
    kind:"image",metadataOnly:true,originalTime:null,originalPage:null,
  };
  const uri=await materializeAttachment("guest",attachment,undefined,locator);
  expect(mockFiles.get(uri)?.length).toBe(attachment.size);
  // A forged locator cannot bind another source or silently change MIME.
  await expect(materializeAttachment("guest",attachment,undefined,
    {...locator,recordId:"other-note"})).rejects.toThrow("memory_source_not_available_or_stale");
  await expect(materializeAttachment("guest",attachment,undefined,
    {...locator,mime:"audio/mpeg"})).rejects.toThrow("memory_source_not_available_or_stale");
  sqlite.prepare("UPDATE memory_entities SET record_version=record_version+1 WHERE id=?").run(id);
  await expect(materializeAttachment("guest",attachment,undefined,locator))
    .rejects.toThrow("memory_source_not_available_or_stale");
  sqlite.prepare("UPDATE memory_entities SET record_version=? WHERE id=?").run(source.record_version,id);
  sqlite.prepare("UPDATE memory_entities SET sensitivity='secret' WHERE id=?").run(id);
  await expect(materializeAttachment("guest",attachment,undefined,locator))
    .rejects.toThrow("memory_source_not_available_or_stale");
  sqlite.prepare("UPDATE memory_entities SET sensitivity='standard' WHERE id=?").run(id);
  sqlite.prepare("UPDATE memory_collections SET sensitivity='secret' WHERE id=?").run(source.collection_id);
  await expect(materializeAttachment("guest",attachment,undefined,locator))
    .rejects.toThrow("memory_source_not_available_or_stale");
  sqlite.prepare("UPDATE memory_collections SET sensitivity='standard' WHERE id=?").run(source.collection_id);
  sqlite.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run(id);
  await expect(materializeAttachment("guest",attachment,undefined,locator))
    .rejects.toThrow("memory_source_not_available_or_stale");
  sqlite.prepare("UPDATE memory_entities SET record_status='active' WHERE id=?").run(id);
  mockUnlocked=false;
  await expect(materializeAttachment("guest",attachment,undefined,locator))
    .rejects.toThrow("application_locked");
  expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("SEC-08: verified original rejects an ACL change during decryption and discards plaintext preview",async()=>{
  const id=await saveMediaNote("guest",{...input,sensitivity:"standard"});
  const note=sqlite.prepare("SELECT id,record_version FROM memory_entities WHERE id=?").get(id);
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const locator:import("../../local-memory/types").VerifiedOriginalLocator={
    attachmentId:attachment.id,recordId:id,recordVersion:note.record_version,
    name:attachment.name,mime:attachment.mime,size:attachment.size,
    kind:"image",metadataOnly:true,originalTime:null,originalPage:null,
  };
  const before=[...mockFiles.keys()].filter(uri=>uri.includes("persai-previews")).length;
  const old=mockDb.getFirstAsync;
  let mutated=false;
  mockDb.getFirstAsync=async(sql:string,args:any[])=>{
    if(!mutated&&sql.includes("memory_attachment_parts")){
      mutated=true;
      sqlite.prepare("UPDATE memory_entities SET sensitivity='secret' WHERE id=?").run(id);
    }
    return old(sql,args);
  };
  try{
    await expect(materializeAttachment("guest",attachment,undefined,locator))
      .rejects.toThrow("memory_source_not_available_or_stale");
  }finally{mockDb.getFirstAsync=old;}
  expect(mutated).toBe(true);
  const after=[...mockFiles.keys()].filter(uri=>uri.includes("persai-previews")).length;
  expect(after).toBe(before);
});


test("step 8 D: PDF coverage is saved atomically with 1-based source evidence and original", async () => {
  const pdf={uri:"file:///coverage.pdf",name:"coverage.pdf",mimeType:"application/pdf"};
  mockFiles.set(pdf.uri,new Uint8Array([37,80,68,70,45,49]));
  const request={
    file:pdf,title:"Руководство",body:"Моя правка не потеряна",sensitivity:"standard" as const,
    extractedText:"Страница 1: Начало\n\nСтраница 3: Искомая фраза",
    recognitions:[{index:0,name:pdf.name,status:"success" as const,text:"Начало Искомая фраза",
      segments:[{text:"Начало",location:{kind:"page" as const,page:1}},
        {text:"Искомая фраза",location:{kind:"page" as const,page:3}}],
      pdfCoverage:{totalPageCount:4,extractedPageCount:2,missingPages:[2,4],coverage:"partial" as const}}],
  };
  const id=await saveMediaNote("guest",request);
  const e=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id);
  const payload=JSON.parse(e.payload_json);
  expect(payload.body).toBe("Моя правка не потеряна");
  expect(payload.source_pdf_coverage).toEqual([
    {index:0,total_page_count:4,extracted_page_count:2,missing_pages:[2,4]},
  ]);
  const record=sqlite.prepare("SELECT coverage,source_version FROM memory_extractions").get();
  expect(record.coverage).toBe("partial");
  expect(record.source_version).toMatch(/^[a-f0-9]{64}$/);
  expect(sqlite.prepare("SELECT page,text FROM memory_extraction_segments ORDER BY ord").all())
    .toEqual([{page:1,text:"Начало"},{page:3,text:"Искомая фраза"}]);
  expect(await saveMediaNote("guest",request)).toBe(id);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extractions").get().n).toBe(1);
});
test("step 8 D: forged PDF coverage or wrong missing-page list cannot enter SQLCipher",async()=>{
  const pdf={uri:"file:///coverage.pdf",name:"coverage.pdf",mimeType:"application/pdf"};
  mockFiles.set(pdf.uri,new Uint8Array([37,80,68,70]));
  const base={file:pdf,title:"Bad",body:"",sensitivity:"standard" as const};
  for(const coverage of [
    {totalPageCount:2,extractedPageCount:1,missingPages:[],coverage:"partial" as const},
    {totalPageCount:2,extractedPageCount:2,missingPages:[2],coverage:"partial" as const},
    {totalPageCount:1,extractedPageCount:1,missingPages:[],coverage:"partial" as const},
  ]){
    await expect(saveMediaNote("guest",{...base,recognitions:[
      {index:0,name:pdf.name,status:"success",text:"page",segments:[{text:"page",location:{kind:"page",page:2}}],pdfCoverage:coverage}
    ]})).rejects.toThrow("invalid_pdf_page_coverage");
  }
  expect(sqlite.prepare("SELECT COUNT(*) n FROM memory_entities").get().n).toBe(0);
});


test("step 8 E: image document text saves as source-bound, partial machine extraction",async()=>{
  const id=await saveMediaNote("guest",{
    ...input,body:"Моя ручная пометка о рецепте",extractedText:"Фото: Мука 250 г",
    recognitions:[{index:0,name:input.file.name,status:"success",text:"Мука 250 г",imageMode:"document-text"}],
  });
  const note=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id);
  const payload=JSON.parse(note.payload_json);
  expect(payload.body).toBe("Моя ручная пометка о рецепте");
  const run=sqlite.prepare("SELECT producer_kind,producer_revision,status,coverage FROM memory_extractions").get();
  expect(run).toEqual({producer_kind:"vision",producer_revision:"provider-photo-document-text-v1",status:"partial",coverage:"unknown"});
  const seg=sqlite.prepare("SELECT text,location_kind,page FROM memory_extraction_segments").get();
  expect(seg).toEqual({text:"Мука 250 г",location_kind:"unknown",page:null});
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?").get('"мука"').n).toBe(1);
});
test("step 8 E: image-only mode rejected on PDF/audio and no partial note is created",async()=>{
  const pdf={uri:"file:///document.pdf",name:"document.pdf",mimeType:"application/pdf"};
  mockFiles.set(pdf.uri,new Uint8Array([37,80,68,70,45,49]));
  await expect(saveMediaNote("guest",{
    file:pdf,title:"No",body:"",sensitivity:"standard",
    recognitions:[{index:0,name:pdf.name,status:"success",text:"fake",imageMode:"document-text"}],
  })).rejects.toThrow("invalid_image_recognition_mode");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_entities").get().n).toBe(0);
});


test("step 8 E2b real local OCR photo is versioned as partial source extraction in the same SQLCipher writer", async()=>{
  const id=await saveMediaNote("guest",{
    ...input,body:"Комментарий пользователя",extractedText:"Счёт на 200 г",
    recognitions:[{index:0,name:input.file.name,status:"success",text:"Счёт на 200 г",imageMode:"offline-ocr"}],
  });
  const entity=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id);
  expect(JSON.parse(entity.payload_json).body).toBe("Комментарий пользователя");
  const run=sqlite.prepare("SELECT producer_kind,producer_id,producer_revision,status,coverage FROM memory_extractions").get();
  expect(run).toEqual({producer_kind:"ocr",producer_id:"android-tesseract-5-rus",
    producer_revision:"local-tesseract-rus-v1",status:"partial",coverage:"unknown"});
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extraction_fts WHERE memory_extraction_fts MATCH ?").get('"200"').n).toBe(1);
});
test("step 8 E2b normal PDF cannot forge local OCR page status",async()=>{
  const pdf={uri:"file:///scan.pdf",name:"scan.pdf",mimeType:"application/pdf"};
  mockFiles.set(pdf.uri,new Uint8Array([37,80,68,70,45]));
  await expect(saveMediaNote("guest",{
    file:pdf,title:"Scan",body:"",sensitivity:"sensitive",
    recognitions:[{index:0,name:pdf.name,status:"success",text:"Fake scanned text",imageMode:"document-text"}],
  })).rejects.toThrow("invalid_image_recognition_mode");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_entities").get().n).toBe(0);
});

test("G: confirmed re-recognition revises the same note and extraction atomically without changing manual body or original",async()=>{
  const id=await saveMediaNote("guest",{...input,body:"Мой комментарий не менять",extractedText:"Старая расшифровка"});
  const repo=new SqliteMemoryRepository(mockDb);
  const note=(await repo.entity(id))!;
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const sourceVersion=await savedOriginalRevision("guest",attachment);
  const updated=await applyRecognitionCandidate(repo,{
    note,attachment,expectedSourceVersion:sourceVersion,text:"Новое распознавание",
    producerId:"android-tesseract-5-rus",producerRevision:"user-repeat-v1",
  });
  expect(updated.record_version).toBe(note.record_version+1);
  expect(updated.payload.body).toBe("Мой комментарий не менять");
  expect(updated.payload.extracted_text).toBe("Новое распознавание");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_attachments").get().n).toBe(1);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_attachment_parts").get().n)
    .toBeGreaterThan(0);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extractions").get().n).toBe(2);
  const extraction=sqlite.prepare("SELECT * FROM memory_extractions ORDER BY created_at DESC,id DESC LIMIT 1").get();
  expect(extraction.source_version).toBe(sourceVersion);
  expect(extraction.producer_id).toBe("android-tesseract-5-rus");
  const indexed=sqlite.prepare("SELECT COUNT(*) AS n FROM memory_search_fts WHERE memory_search_fts MATCH ?").get('"распознавание"');
  expect(indexed.n).toBeGreaterThan(0);
  await expect(applyRecognitionCandidate(repo,{
    note,attachment,expectedSourceVersion:sourceVersion,text:"Дубль",
    producerId:"local",producerRevision:"v1",
  })).rejects.toThrow("stale_memory_version");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extractions").get().n).toBe(2);
});

test("G: a manual edit made during recognition makes a pending candidate stale",async()=>{
  const id=await saveMediaNote("guest",{...input,body:"Мой комментарий",extractedText:"Ручная коррекция"});
  const repo=new SqliteMemoryRepository(mockDb), note=(await repo.entity(id))!;
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const sourceVersion=await savedOriginalRevision("guest",attachment);
  const edited=await repo.reviseEntity(id,note.record_version,
    {...note.payload,extracted_text:"Исправлено после запуска"},"Ручная правка");
  const beforeRuns=sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extractions").get().n;
  await expect(applyRecognitionCandidate(repo,{
    note,attachment,expectedSourceVersion:sourceVersion,text:"Устаревший результат",
    producerId:"local",producerRevision:"v1",
  })).rejects.toThrow("stale_memory_version");
  expect((await repo.entity(id))!.payload.extracted_text).toBe("Исправлено после запуска");
  expect((await repo.entity(id))!.record_version).toBe(edited.record_version);
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extractions").get().n).toBe(beforeRuns);
});

test("G: source fingerprint mismatch and a failed segment insert rollback all edits",async()=>{
  const id=await saveMediaNote("guest",{...input,body:"Комментарий",extractedText:"Исходный текст"});
  const repo=new SqliteMemoryRepository(mockDb), note=(await repo.entity(id))!;
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(id);
  const revision=await savedOriginalRevision("guest",attachment);
  const candidate={note,attachment,expectedSourceVersion:revision,text:"Новая версия",
    producerId:"offline",producerRevision:"v1"};
  sqlite.prepare("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=? AND ord=0").run("a".repeat(64),attachment.id);
  await expect(applyRecognitionCandidate(repo,candidate)).rejects.toThrow("stale_memory_version");
  sqlite.prepare("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=? AND ord=0").run(
    require("node:crypto").createHash("sha256").update(mockFiles.get(input.file.uri)!.subarray(0,256*1024)).digest("hex"),
    attachment.id);
  const before=snapshot();
  const old=mockDb.runAsync;
  mockDb.runAsync=async (query:string,params:any[]=[])=>{
    if(query.includes("INSERT INTO memory_extraction_segments"))throw new Error("simulated_segment_failure");
    return old(query,params);
  };
  await expect(applyRecognitionCandidate(repo,candidate)).rejects.toThrow("simulated_segment_failure");
  expect(snapshot()).toEqual(before);
  expect((await repo.entity(id))!.payload.extracted_text).toBe("Исходный текст");
  expect(sqlite.prepare("SELECT COUNT(*) AS n FROM memory_extractions").get().n).toBe(1);
});

test("G: trashed or unrelated sources cannot re-recognize a note",async()=>{
  const note=await savedNote(),repo=new SqliteMemoryRepository(mockDb);
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE entity_id=?").get(note.id);
  const revision=await savedOriginalRevision("guest",attachment);
  await expect(applyRecognitionCandidate(repo,{
    note,attachment:{...attachment,entity_id:"different"},expectedSourceVersion:revision,
    text:"Содержимое",producerId:"local",producerRevision:"v1",
  })).rejects.toThrow("invalid_recognition_candidate");
  sqlite.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run(note.id);
  await expect(savedOriginalRevision("guest",attachment)).rejects.toThrow("stale_memory_version");
});

test("9A5: save site-claimed publication date with source provenance, never infer a date for link-only notes",async()=>{
  const sourceUrl="https://example.org/articles/ai";
  const claim={date:"2026-11-03",evidence:"html_meta" as const,sourceAttribute:"article:published_time" as const};
  const id=await saveMediaNote("guest",{title:"Статья ИИ",body:"Текст",sensitivity:"standard",sourceUrl,publicationClaim:claim});
  const entity=(await new SqliteMemoryRepository(mockDb).entity(id))!;
  expect(entity.payload).toMatchObject({
    source_url:sourceUrl,source_publication_date:"2026-11-03",
    source_publication_evidence:"html_meta",source_publication_attribute:"article:published_time",
  });
  const other=await saveMediaNote("guest",{title:"Только ссылка",body:"Пометка",sensitivity:"standard",sourceUrl:"https://example.org/link-only"});
  const link=(await new SqliteMemoryRepository(mockDb).entity(other))!;
  expect(link.payload).not.toHaveProperty("source_publication_date");
  await expect(saveMediaNote("guest",{title:"Bad",body:"",sensitivity:"standard",publicationClaim:claim}))
    .rejects.toThrow("invalid_source_publication_claim");
  await expect(saveMediaNote("guest",{title:"Bad",body:"",sensitivity:"standard",sourceUrl,
    publicationClaim:{...claim,date:"2026-02-30"}})).rejects.toThrow("invalid_source_publication_claim");
});

test('MSG-6.B: resending the same Android file under another ephemeral URI is an exact replay', async () => {
  const another = 'file:///share-again-photo.png';
  mockFiles.set(another, new Uint8Array(mockFiles.get(input.file.uri)!));
  const firstReceipt = JSON.stringify({shareType:'image',value:'content://sender/old-11',mimeType:'image/png'});
  const nextReceipt = JSON.stringify({shareType:'image',value:'content://sender/new-20',mimeType:'image/png'});
  const one = await saveMediaNote('guest', {...input,receipt:firstReceipt});
  const replays: any[] = [];
  const two = await saveMediaNote('guest', {...input,
    file:{...input.file,uri:another},receipt:nextReceipt,onReplay:r=>replays.push(r)});
  expect(two).toBe(one);
  expect(replays).toEqual([{entityId:one,recordStatus:'active'}]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(1);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_attachments").get().n).toBe(1);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_received_shares").get().n).toBe(1);
});

test('MSG-6.B: same album content and caption with fresh Android URI grants is one note', async () => {
  const uriA='file:///one.jpg',uriB='file:///two.jpg';
  mockFiles.set(uriA,new Uint8Array([5,9,2,9]));
  mockFiles.set(uriB,new Uint8Array([1,2,3,4]));
  const album={title:'Домашнее задание',body:'Завтра математика 24–25',
    sensitivity:'sensitive' as const,
    files:[{uri:uriA,name:'one.jpg',mimeType:'image/jpeg'},
      {uri:uriB,name:'two.jpg',mimeType:'image/jpeg'}],
    receipt:'[{"shareType":"image","value":"content://old"}]'};
  const id=await saveMediaNote('guest',album);
  mockFiles.set('file:///new-one.jpg',new Uint8Array(mockFiles.get(uriA)!));
  mockFiles.set('file:///new-two.jpg',new Uint8Array(mockFiles.get(uriB)!));
  const duplicate=await saveMediaNote('guest',{...album,
    files:[{...album.files[0],uri:'file:///new-one.jpg'},{...album.files[1],uri:'file:///new-two.jpg'}],
    receipt:'[{"shareType":"image","value":"content://new"}]'});
  expect(duplicate).toBe(id);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_attachments").get().n).toBe(2);
  // Same originals but revised caption is NOT a replay: user edits are data.
  const revised=await saveMediaNote('guest',{...album,body:'Другое пояснение'});
  expect(revised).not.toBe(id);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(2);
});

test('MSG-6.B: Telegram public post URL aliases are only syntactic source identity; changed content is a separate note',async()=>{
  const one='https://t.me/public_news/123';
  const alias='https://telegram.me/public_news/123?single';
  const base={title:'Ссылка',body:one,sensitivity:'standard' as const,
    sourceUrl:one,receipt:JSON.stringify({shareType:'url',value:one})};
  const id=await saveMediaNote('guest',base);
  const replay=await saveMediaNote('guest',{...base,body:alias,sourceUrl:alias,
    receipt:JSON.stringify({shareType:'url',value:alias})});
  expect(replay).toBe(id);
  const changed=await saveMediaNote('guest',{...base,extractedText:'Содержимое поста, версия 2'});
  expect(changed).not.toBe(id);
  const repo=new SqliteMemoryRepository(mockDb);
  expect((await repo.entity(id))!.payload).not.toHaveProperty('extracted_text');
  expect((await repo.entity(changed))!.payload.extracted_text).toBe('Содержимое поста, версия 2');
});

test('MSG-6.B: replay never overwrites edited text, restored data or archived/trashed status',async()=>{
  const share={...input,body:'Пояснение пользователя',receipt:'sender-old-uri'};
  const id=await saveMediaNote('guest',share);
  const repo=new SqliteMemoryRepository(mockDb);
  const before=(await repo.entity(id))!;
  await repo.reviseEntity(id,before.record_version,{...before.payload,body:'Моё исправление, не заменять'},'manual_edit');
  const duplicate=await saveMediaNote('guest',{...share,receipt:'sender-new-uri'});
  expect(duplicate).toBe(id);
  expect((await repo.entity(id))!.payload.body).toBe('Моё исправление, не заменять');
  sqlite.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run(id);
  const status: any[]=[];
  expect(await saveMediaNote('guest',{...share,receipt:'sender-third-uri',onReplay:x=>status.push(x)})).toBe(id);
  expect(status).toEqual([{entityId:id,recordStatus:'trashed'}]);
  expect(sqlite.prepare('SELECT count(*) AS n FROM memory_entities').get().n).toBe(1);
});

test('MSG-6.B: legacy receipt fingerprints still identify old notes after upgrade',async()=>{
  const saved=await saveMediaNote('guest',input);
  const receipt='{"shareType":"image","value":"content://old"}';
  const md5=crypto.createHash('md5').update(mockFiles.get(input.file.uri)).digest('hex');
  const legacy=crypto.createHash('sha256').update(JSON.stringify([
    receipt,md5,input.title,input.body,'',input.sensitivity,'','',
  ])).digest('hex');
  sqlite.prepare('INSERT INTO memory_received_shares(fingerprint,entity_id) VALUES (?,?)').run(legacy,saved);
  const replays:any[]=[];
  expect(await saveMediaNote('guest',{...input,receipt,onReplay:r=>replays.push(r)})).toBe(saved);
  expect(replays).toHaveLength(1);
  expect(sqlite.prepare('SELECT count(*) AS n FROM memory_entities').get().n).toBe(1);
});

test('MSG-6.B: auto-derived incoming filename may change while bytes still match',async()=>{
  const src=input.file.uri;
  const next='file:///provider-temporary-rename.jpeg';
  mockFiles.set(next,new Uint8Array(mockFiles.get(src)!));
  const saved=await saveMediaNote('guest',{...input,title:'original-filename.png',
    file:{...input.file,name:'original-filename.png'},receipt:'file-scope-a'});
  const replays:any[]=[];
  const repeated=await saveMediaNote('guest',{...input,title:'provider-temporary-rename.jpeg',
    file:{...input.file,uri:next,name:'provider-temporary-rename.jpeg'},
    receipt:'file-scope-b',onReplay:r=>replays.push(r)});
  expect(repeated).toBe(saved);
  expect(replays).toHaveLength(1);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(1);
});

test('MSG-6.B: explicit user confirmation permits a separate identical note without overwriting the first',async()=>{
  const share={...input,receipt:'incoming-original'};
  const first=await saveMediaNote('guest',share);
  const replayId=await saveMediaNote('guest',{...share,receipt:'incoming-another-uri'});
  expect(replayId).toBe(first);
  const second=await saveMediaNote('guest',{...share,receipt:'incoming-another-uri',
    allowSeparateCopy:true});
  expect(second).not.toBe(first);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(2);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_attachments").get().n).toBe(2);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_received_shares").get().n).toBe(2);
});

test("MSG-6.C provenance coverage survives the canonical SQLCipher note transaction",async()=>{
  const id=await saveMediaNote("guest",{
    title:"Публичный пост",body:"Мой комментарий",
    extractedText:"Проверенный текст",
    sourceUrl:"https://t.me/public_news/123",sourceCoverage:"telegram_post_text_only",
    sensitivity:"standard",
  });
  const row=sqlite.prepare("SELECT payload_json,source_kind,source_ref FROM memory_entities WHERE id=?").get(id);
  const payload=JSON.parse(row.payload_json);
  expect(payload.source_url).toBe("https://t.me/public_news/123");
  expect(payload.source_text_coverage).toBe("telegram_post_text_only");
  expect(payload.extracted_text).toBe("Проверенный текст");
  expect(row.source_kind).toBe("user");
  expect(row.source_ref).toBe("device-import");
});

test("MSG-6.C declared website date is stored only as an explicit attributed claim",async()=>{
  const id=await saveMediaNote("guest",{
    title:"Статья",body:"",extractedText:"Содержимое",
    sourceUrl:"https://example.org/article",sourceCoverage:"web_text_unverified",
    publicationClaim:{date:"2026-11-07",evidence:"html_meta",sourceAttribute:"article:published_time"},
    sensitivity:"standard",
  });
  const payload=JSON.parse(sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id).payload_json);
  expect(payload).toMatchObject({source_url:"https://example.org/article",
    source_text_coverage:"web_text_unverified",source_publication_date:"2026-11-07",
    source_publication_evidence:"html_meta",source_publication_attribute:"article:published_time"});
});

test("MSG-6.C invalid/misattributed source coverage fails before any DB write",async()=>{
  const count=()=>sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n;
  await expect(saveMediaNote("guest",{
    title:"Bad",body:"",sourceCoverage:"url_only",sensitivity:"standard",
  })).rejects.toThrow("invalid_source_coverage");
  await expect(saveMediaNote("guest",{
    title:"Bad",body:"",sourceUrl:"https://example.org/article",
    sourceCoverage:"telegram_post_text_only",sensitivity:"standard",
  })).rejects.toThrow("invalid_source_coverage");
  expect(count()).toBe(0);
});

test("MSG-6.C: exact Telegram HTML observation survives canonical note transaction and keeps user annotations distinct",async()=>{
  const snapshot={messageKey:"public_news/123",textSha256:"f".repeat(64),
    textLength:19,evidence:"telegram_html_data_post_v1" as const};
  const id=await saveMediaNote("guest",{
    title:"Telegram",body:"Мой собственный комментарий",
    extractedText:"Пост после ручной правки",
    sourceUrl:"https://t.me/public_news/123",sourceCoverage:"telegram_post_text_only",
    telegramObservation:snapshot,sensitivity:"standard",
  });
  const payload=JSON.parse(sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id).payload_json);
  expect(payload).toMatchObject({body:"Мой собственный комментарий",
    extracted_text:"Пост после ручной правки",source_observation:snapshot,
    source_text_coverage:"telegram_post_text_only"});
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
});
test("MSG-6.C: fabricated/local-only/mismatched observations do not write a note",async()=>{
  const snapshot={messageKey:"public_news/123",textSha256:"f".repeat(64),
    textLength:19,evidence:"telegram_html_data_post_v1" as const};
  const baseline={title:"Bad",body:"",extractedText:"Текст",
    sourceUrl:"https://t.me/public_news/123",sourceCoverage:"telegram_post_text_only" as const,
    sensitivity:"standard" as const};
  for(const sample of [
    {...baseline,sourceCoverage:"url_only" as const,telegramObservation:snapshot},
    {...baseline,sourceUrl:"https://t.me/public_news/124",telegramObservation:snapshot},
    {...baseline,extractedText:"",telegramObservation:snapshot},
    {...baseline,telegramObservation:{...snapshot,textSha256:"wrong"}},
    {...baseline,telegramObservation:{...snapshot,evidence:"guessed"}},
    {...baseline,telegramObservation:{...snapshot,textLength:60001}},
  ]){
    await expect(saveMediaNote("guest",sample as any)).rejects.toThrow("invalid_source_observation");
  }
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(0);
});

test("MSG-6C6: explicit tags persist in one canonical SQLCipher note and its FTS, with no text rewrite",async()=>{
  const request={...input,body:"Текст автора без хэштегов",tags:["#Авто","Рецепты"]};
  const id=await saveMediaNote("guest",request);
  const saved=await new SqliteMemoryRepository(mockDb).entity(id);
  expect(saved?.payload.body).toBe("Текст автора без хэштегов");
  expect(saved?.payload.tags).toEqual(["авто","рецепты"]);
  const repo=new SqliteMemoryRepository(mockDb);
  expect((await repo.searchNotes("авто")).map(x=>x.id)).toContain(id);
  // Backup restores the canonical payload_json and invokes this same rebuild.
  // Prove tags can be retrieved even with the derived FTS fully cleared.
  sqlite.exec("DELETE FROM memory_search_fts");
  await reindexAll(mockDb);
  expect((await repo.searchNotes("авто")).map(x=>x.id)).toContain(id);
  // Tag changes share the same revision/CAS/search path as manual note edits.
  await repo.reviseEntity(id, saved!.record_version, {...saved!.payload,tags:["дом"]},"Редактирование тегов");
  expect((await repo.searchNotes("дом")).map(x=>x.id)).toContain(id);
  expect((await repo.searchNotes("авто")).map(x=>x.id)).not.toContain(id);
  expect((await repo.entity(id))?.payload.body).toBe(request.body);
});

test("MSG-6C6: replay fingerprint includes explicit tags, and forged tags fail closed",async()=>{
  const request={...input,receipt:"android-share-c6",tags:["авто"]};
  const first=await saveMediaNote("guest",request);
  expect(await saveMediaNote("guest",{...request,tags:["#АВТО"]})).toBe(first);
  const second=await saveMediaNote("guest",{...request,tags:["рецепты"]});
  expect(second).not.toBe(first);
  const third=await saveMediaNote("guest",{...request,tags:[]});
  expect(third).not.toBe(first);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(3);
  await expect(saveMediaNote("guest",{...request,tags:["invalid/name"]})).rejects.toThrow("Неверные теги");
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(3);
});

test("MSG-6C7: exact tag is not a body-text hit; FTS, collection, archive and paging still compose",async()=>{
  const db=new SqliteMemoryRepository(mockDb);
  const base={file:input.file,sensitivity:"standard" as const};
  const first=await saveMediaNote("guest",{...base,title:"Первый",body:"Авто в тексте",tags:["#авто"]});
  const second=await saveMediaNote("guest",{...base,title:"Второй",body:"Авто в тексте",tags:["дом"]});
  const third=await saveMediaNote("guest",{...base,title:"Третий",body:"Документ",tags:["авто"]});
  expect((await db.searchNotes("авто")).length).toBe(3);
  expect((await db.searchNotes("",50,0,{tag:"#АВТО"})).map(x=>x.id).sort()).toEqual([first,third].sort());
  expect((await db.searchNotes("тексте",50,0,{tag:"авто"})).map(x=>x.id)).toEqual([first]);
  expect(await db.searchNotes("",50,0,{tag:"ав"})).toEqual([]);
  expect((await db.listNoteTags()).sort()).toEqual(["авто","дом"]);
  expect(await db.listNoteTags({},1,0)).toEqual(["авто"]);
  expect(await db.listNoteTags({},1,1)).toEqual(["дом"]);
  await expect(db.searchNotes("",50,0,{tag:"авто дом"})).rejects.toThrow("invalid_note_tag_filter");
  await expect(db.searchNotes("",50,0,{tag:"bad/name"})).rejects.toThrow();
  const col=await db.createCollection({name:"Отдельное",slug:"separate-msg6c7",sensitivity:"standard"});
  const one=await db.entity(first);
  await db.changeNotes("move",[{id:first,record_version:one!.record_version}],col.id);
  expect((await db.searchNotes("",50,0,{tag:"авто",collectionId:col.id})).map(x=>x.id)).toEqual([first]);
  expect(await db.listNoteTags({collectionId:col.id})).toEqual(["авто"]);
  expect((await db.searchNotes("",50,0,{tag:"авто",collectionId:one!.collection_id})).map(x=>x.id)).toEqual([third]);
  const moved=await db.entity(first);
  await db.changeNotes("archive",[{id:first,record_version:moved!.record_version}]);
  expect((await db.searchNotes("",50,0,{tag:"авто",status:"archived"})).map(x=>x.id)).toEqual([first]);
  expect(await db.listNoteTags({collectionId:col.id,status:"archived"})).toEqual(["авто"]);
  expect(await db.listNoteTags({collectionId:col.id,status:"active"})).toEqual([]);
  expect((await db.searchNotes("",50,0,{tag:"авто",status:"active"})).map(x=>x.id)).toEqual([third]);
  expect((await db.searchNotes("",1,0,{tag:"авто",status:"active"})).map(x=>x.id)).toEqual([third]);
  // Malformed legacy tag shape is never a valid exact tag or listed facet.
  const bad=await db.entity(second);
  await db.reviseEntity(second,bad!.record_version,{...bad!.payload,tags:"авто"},"Legacy tag input");
  expect((await db.listNoteTags({status:"active"}))).toEqual(["авто"]);
});

test("IMPORT-AUTO: generated tags and generated section do not change canonical exact replay identity",async()=>{
  const repo=new SqliteMemoryRepository(mockDb);
  const recipes=await repo.createCollection({name:"Рецепты",slug:"recipes",sensitivity:"standard"});
  const base={...input,title:"Лазанья",body:"Готовим лазанью с томатами",
    sensitivity:"standard" as const};
  const first=await saveMediaNote("guest",{...base,
    receipt:"source://first",collectionId:recipes.id,
    tags:["лазанья","рецепты"],generatedTags:true,generatedSection:true});
  const replay:any[]=[];
  const second=await saveMediaNote("guest",{...base,
    receipt:"source://second",tags:[],onReplay:r=>replay.push(r)});
  expect(second).toBe(first);
  expect(replay).toEqual([{entityId:first,recordStatus:"active"}]);
  const stored=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(first);
  expect(JSON.parse(stored.payload_json).tags).toEqual(["лазанья","рецепты"]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(1);
  // A user explicitly changing tags creates a distinct, intentional copy.
  const manual=await saveMediaNote("guest",{...base,receipt:"source://third",tags:["другое"]});
  expect(manual).not.toBe(first);
  expect(sqlite.prepare("SELECT count(*) AS n FROM memory_entities").get().n).toBe(2);
});


test("TDLib Saved Messages use one canonical source receipt despite later text edits",async()=>{
  const original={
    title:"Первый текст",body:"Первый текст",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:42",
    telegramSavedMessage:{chatId:"12345",messageId:"42",date:1794300000,kind:"messageText" as const},
  };
  const id=await saveMediaNote("guest",original);
  let replay:any=null;
  const result=await saveMediaNote("guest",{
    ...original,title:"Изменённый текст",body:"Изменённый текст",
    onReplay:(value)=>{replay=value;},
  });
  expect(result).toBe(id);
  expect(replay).toMatchObject({entityId:id,recordStatus:"active"});
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_received_shares").get().n).toBe(1);
  const row=sqlite.prepare("SELECT source_ref,payload_json FROM memory_entities WHERE id=?").get(id);
  expect(row.source_ref).toBe("telegram-saved");
  const payload=JSON.parse(row.payload_json);
  expect(payload.body).toBe("Первый текст");
  expect(payload.source_telegram_saved).toEqual({
    service:"telegram",channel:"saved",chatId:"12345",messageId:"42",
    date:1794300000,kind:"messageText",
  });
  const other=await saveMediaNote("guest",{
    ...original,receipt:"telegram-saved:12345:43",
    telegramSavedMessage:{...original.telegramSavedMessage,messageId:"43"},
  });
  expect(other).not.toBe(id);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(2);
});

test("TDLib Saved Messages cannot forge account source or substitute caption without original",async()=>{
  const valid={
    title:"Проверка",body:"Текст",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:42",
    telegramSavedMessage:{chatId:"12345",messageId:"42",date:1794300000,kind:"messageText" as const},
  };
  await expect(saveMediaNote("guest",{...valid,receipt:"telegram-saved:999:42"}))
    .rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...valid,body:""}))
    .rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...valid,allowSeparateCopy:true}))
    .rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...valid,telegramSavedMessage:{
    ...valid.telegramSavedMessage,kind:"messagePhoto" as never,
  }})).rejects.toThrow("invalid_telegram_saved_provenance");
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(0);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_received_shares").get().n).toBe(0);
});

test("Telegram Bot album uses canonical receipt and preserves every source ID and original",async()=>{
  mockFiles.set("file:///second.jpg",new Uint8Array(512).fill(2));
  const files=[
    {uri:"file:///photo.png",name:"first.png",mimeType:"image/png"},
    {uri:"file:///second.jpg",name:"second.jpg",mimeType:"image/jpeg"},
  ];
  const input={
    files,title:"Два фото",body:"Подпись",sensitivity:"sensitive" as const,
    receipt:"telegram-bot:456:12345:21:album:groupA:21,22",
    botMessage:{botId:456,chatId:"12345",messageId:21,
      mediaGroupId:"groupA",messageIds:[21,22]},
  };
  const id=await saveMediaNote("guest",input);
  const note=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id);
  expect(JSON.parse(note.payload_json).source_bot_message).toEqual({
    service:"telegram",channel:"bot",...input.botMessage,
  });
  expect(sqlite.prepare("SELECT count(*) n FROM memory_attachments WHERE entity_id=?").get(id).n).toBe(2);
  let replay=false;
  expect(await saveMediaNote("guest",{...input,onReplay:()=>{replay=true;}})).toBe(id);
  expect(replay).toBe(true);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
});
test("Telegram album rejects incomplete, mismatched or fabricated message provenance before writing",async()=>{
  mockFiles.set("file:///second.jpg",new Uint8Array(512).fill(2));
  const files=[
    {uri:"file:///photo.png",name:"first.png",mimeType:"image/png"},
    {uri:"file:///second.jpg",name:"second.jpg",mimeType:"image/jpeg"},
  ];
  const good={
    files,title:"Альбом",body:"",sensitivity:"sensitive" as const,
    receipt:"telegram-bot:456:12345:21:album:groupA:21,22",
    botMessage:{botId:456,chatId:"12345",messageId:21,mediaGroupId:"groupA",messageIds:[21,22]},
  };
  for(const bad of [
    {...good,files:[files[0]]},
    {...good,botMessage:{...good.botMessage,messageIds:[21,21]}},
    {...good,botMessage:{...good.botMessage,mediaGroupId:"../other"}},
    {...good,receipt:"telegram-bot:456:12345:21:album:groupA:21,99"},
  ]){
    await expect(saveMediaNote("guest",bad)).rejects.toThrow("invalid_telegram_bot_album_provenance");
  }
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(0);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_received_shares").get().n).toBe(0);
});

test("TDLib Saved single media stores ORIGINAL and caption with immutable source identity",async()=>{
  const input={
    file:{uri:"file:///photo.png",name:"photo.png",mimeType:"image/png"},
    title:"Домашнее фото",body:"Подпись",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:88",
    telegramSavedMessage:{chatId:"12345",messageId:"88",date:1794300000,
      kind:"messagePhoto" as const},
  };
  const saved=await saveMediaNote("guest",input);
  const row=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(saved);
  expect(JSON.parse(row.payload_json).source_telegram_saved).toMatchObject({
    service:"telegram",channel:"saved",...input.telegramSavedMessage,
  });
  expect(sqlite.prepare("SELECT count(*) n FROM memory_attachments WHERE entity_id=?")
    .get(saved).n).toBe(1);
  let replay=false;
  expect(await saveMediaNote("guest",{...input,onReplay:()=>{replay=true;}})).toBe(saved);
  expect(replay).toBe(true);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
});
test("Saved media provenance requires a file and refuses caption-only fabrications",async()=>{
  const base={
    title:"Подпись",body:"Подпись",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:88",
    telegramSavedMessage:{chatId:"12345",messageId:"88",date:1794300000,
      kind:"messagePhoto" as const},
  };
  await expect(saveMediaNote("guest",base)).rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...base,files:[{
    uri:"file:///photo.png",name:"photo.png",mimeType:"image/png",
  }]})).rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...base,receipt:"telegram-saved:12345:89",
    file:{uri:"file:///photo.png",name:"photo.png",mimeType:"image/png"},
  })).rejects.toThrow("invalid_telegram_saved_provenance");
  await expect(saveMediaNote("guest",{...base,
    telegramSavedMessage:{...base.telegramSavedMessage,kind:"messageText" as const},
    file:{uri:"file:///photo.png",name:"photo.png",mimeType:"image/png"},
  })).rejects.toThrow("invalid_telegram_saved_provenance");
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(0);
});

test("TDLib Saved album commits all ORIGINALS and immutable album source in one note",async()=>{
  mockFiles.set("file:///second.jpg",new Uint8Array(512).fill(2));
  const files=[
    {uri:"file:///photo.png",name:"first.png",mimeType:"image/png"},
    {uri:"file:///second.jpg",name:"second.jpg",mimeType:"image/jpeg"},
  ];
  const input={
    files,title:"Альбом",body:"Первое фото",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:21:album:9223372036854775807:21,22",
    telegramSavedMessage:{
      chatId:"12345",messageId:"21",date:1794300000,kind:"messageAlbum" as const,
      mediaAlbumId:"9223372036854775807",messageIds:["21","22"],
    },
  };
  const id=await saveMediaNote("guest",input);
  const row=sqlite.prepare("SELECT payload_json FROM memory_entities WHERE id=?").get(id);
  expect(JSON.parse(row.payload_json).source_telegram_saved).toEqual({
    service:"telegram",channel:"saved",...input.telegramSavedMessage,
  });
  expect(sqlite.prepare("SELECT count(*) n FROM memory_attachments WHERE entity_id=?")
    .get(id).n).toBe(2);
  let replay=false;
  expect(await saveMediaNote("guest",{...input,onReplay:()=>{replay=true;}})).toBe(id);
  expect(replay).toBe(true);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(1);
});
test("TDLib Saved album rejects incomplete IDs, mismatched file counts or forged receipts",async()=>{
  mockFiles.set("file:///second.jpg",new Uint8Array(512).fill(2));
  const files=[
    {uri:"file:///photo.png",name:"first.png",mimeType:"image/png"},
    {uri:"file:///second.jpg",name:"second.jpg",mimeType:"image/jpeg"},
  ];
  const good={
    files,title:"Альбом",body:"",sensitivity:"sensitive" as const,
    receipt:"telegram-saved:12345:21:album:albumId:21,22",
    telegramSavedMessage:{
      chatId:"12345",messageId:"21",date:1794300000,kind:"messageAlbum" as const,
      mediaAlbumId:"albumId",messageIds:["21","22"],
    },
  };
  const valid={...good,receipt:"telegram-saved:12345:21:album:1234:21,22",
    telegramSavedMessage:{...good.telegramSavedMessage,mediaAlbumId:"1234"}};
  for(const bad of [
    {...valid,files:[files[0]]},
    {...valid,telegramSavedMessage:{...valid.telegramSavedMessage,messageIds:["21","21"]}},
    {...valid,telegramSavedMessage:{...valid.telegramSavedMessage,messageIds:["22","21"]}},
    {...valid,telegramSavedMessage:{...valid.telegramSavedMessage,mediaAlbumId:"../fake"}},
    {...valid,receipt:"telegram-saved:12345:21"},
    {...valid,telegramSavedMessage:{...valid.telegramSavedMessage,kind:"messagePhoto" as const}},
  ]){
    await expect(saveMediaNote("guest",bad)).rejects.toThrow("invalid_telegram_saved_provenance");
  }
  expect(sqlite.prepare("SELECT count(*) n FROM memory_entities").get().n).toBe(0);
});

test("Saved preflight fingerprint exactly matches writer for single and album",async()=>{
 const single={chatId:"12345",messageId:"91",date:1794300000,kind:"messagePhoto" as const};
 expect(await telegramSavedAlreadyImported("guest","12345","91")).toBe(false);
 const note=await saveMediaNote("guest",{file:input.file,title:"Photo",body:"Caption",
  sensitivity:"sensitive",receipt:"telegram-saved:12345:91",telegramSavedMessage:single});
 expect(await telegramSavedAlreadyImported("guest","12345","91")).toBe(true);
 expect(sqlite.prepare("SELECT fingerprint FROM memory_received_shares WHERE entity_id=?").get(note).fingerprint)
  .toBe(await telegramSavedReceiptFingerprint(single));
 const album={chatId:"12345",messageId:"92",date:1794300000,kind:"messageAlbum" as const,
   mediaAlbumId:"-123",messageIds:["92","93"]};
 mockFiles.set("file:///second.jpg",new Uint8Array([1,2,3]));
 const files=[input.file,{uri:"file:///second.jpg",name:"second.jpg",mimeType:"image/jpeg"}];
 expect(await telegramSavedAlbumAlreadyImported("guest","12345","-123",["92","93"])).toBe(false);
 const albumNote=await saveMediaNote("guest",{files,title:"Album",body:"Caption",
  sensitivity:"sensitive",receipt:"telegram-saved:12345:92:album:-123:92,93",telegramSavedMessage:album});
 expect(await telegramSavedAlbumAlreadyImported("guest","12345","-123",["92","93"])).toBe(true);
 expect(sqlite.prepare("SELECT fingerprint FROM memory_received_shares WHERE entity_id=?").get(albumNote).fingerprint)
  .toBe(await telegramSavedReceiptFingerprint(album));
 mockUnlocked=false;
 await expect(telegramSavedAlreadyImported("guest","12345","91")).rejects.toThrow("application_locked");
});

// Exercise the actual post-commit reader only in tests which own its lifetime.
// The remaining storage tests intentionally inspect the first transaction.
import {pendingAttachmentText,scheduleAttachmentText} from "../saved-text";
import {readSavedMedia} from "../extract";
jest.mock("../extract",()=>({readSavedMedia:jest.fn()}));
jest.mock("../saved-text",()=>({...jest.requireActual("../saved-text"),scheduleAttachmentText:jest.fn()}));
function enableSavedReading() {
  (scheduleAttachmentText as jest.Mock).mockClear().mockImplementationOnce(
    jest.requireActual("../saved-text").scheduleAttachmentText);
  return (readSavedMedia as jest.Mock).mockReset();
}

test("X013: a saved receipt is searchable by its content after reindex, scoped and linked to its original",async()=>{
  const text="12 мая · Садовый центр · семена · 1 240 ₽";
  const read=enableSavedReading().mockResolvedValue({text,imageMode:"offline-ocr"});
  const repo=new SqliteMemoryRepository(mockDb);
  const item={...input,body:"к отпуску",receipt:"incoming-receipt"};
  const id=await saveMediaNote("guest",item);
  const updated=await pendingAttachmentText("guest",id)?.done;
  expect(updated).toMatchObject({id,record_version:2,sensitivity:"sensitive",
    payload:{body:item.body,extracted_text:text.replace("1 240","1240")}});
  expect(mockFiles.has(read.mock.calls[0][1].uri)).toBe(false);
  expect(mockFiles.has(input.file.uri)).toBe(true);
  expect(sqlite.prepare(`SELECT a.entity_id,r.producer_kind,s.text FROM memory_attachments a
    JOIN memory_extractions r ON r.attachment_id=a.id JOIN memory_extraction_segments s ON s.extraction_id=r.id`).all())
    .toEqual([{entity_id:id,producer_kind:"ocr",text}]);
  await reindexAll(mockDb);
  for(const query of ["Садовый центр","семена","1240","отпуску"])
    expect((await repo.searchNotes(query)).map(n=>n.id)).toEqual([id]);
  expect(await repo.noteSourcesCurrent([{id,version:2}])).toBe(false);
  expect(await saveMediaNote("guest",item)).toBe(id);
  expect(scheduleAttachmentText).toHaveBeenCalledTimes(1);
});

test("X013: append uses committed IDs, survives an unread sibling and keeps prior owner edits",async()=>{
  const id=await saveMediaNote("guest",{...input,extractedText:"Моя правка"});
  const files=["one","two","three"].map(x=>({uri:"file:///"+x,name:"document.pdf",mimeType:"application/pdf"}));
  files.forEach((f,i)=>mockFiles.set(f.uri,new Uint8Array([37,80,68,70,i])));
  const read=enableSavedReading().mockImplementation(async(_profile,{uri})=>{
    const seq=mockFiles.get(uri)![4];
    if(seq===1)throw Error("PRIVATE FAILURE");
    const text=seq===0?"Бронь AB928":"Билет XY581";
    return {text,segments:[{text,location:{kind:"page",page:2}}],
      pdfCoverage:{totalPageCount:2,extractedPageCount:1,missingPages:[1],coverage:"partial"}};
  });
  await appendNoteAttachments("guest",id,1,files);
  const note=await pendingAttachmentText("guest",id)?.done;
  expect(note?.record_version).toBe(3);
  expect(read).toHaveBeenCalledTimes(3);
  expect(note?.payload.extracted_text).toMatch(/^Моя правка[\s\S]*Бронь AB928[\s\S]*Билет XY581$/);
  expect(note?.payload.extracted_text).not.toContain("PRIVATE");
  expect(note?.payload.source_pdf_coverage).toEqual([1,3].map(index=>({
    index,total_page_count:2,extracted_page_count:1,missing_pages:[1]})));
  expect(sqlite.prepare(`SELECT hex(p.bytes) AS bytes,s.page,s.text FROM memory_attachment_parts p
    JOIN memory_extractions r ON p.attachment_id=r.attachment_id JOIN memory_extraction_segments s ON s.extraction_id=r.id
    WHERE s.page IS NOT NULL ORDER BY bytes`).all()).toEqual([
      {bytes:"2550444600",page:2,text:"Бронь AB928"},{bytes:"2550444602",page:2,text:"Билет XY581"}]);
  expect((await new SqliteMemoryRepository(mockDb).searchNotes("XY581")).map(n=>n.id)).toEqual([id]);
  const attachment=sqlite.prepare("SELECT * FROM memory_attachments WHERE id=?").get((note?.payload.source_attachment_ids as string[])[2]);
  const retried=await applyRecognitionCandidate(new SqliteMemoryRepository(mockDb),{
    note:note!,attachment,expectedSourceVersion:await savedOriginalRevision("guest",attachment),
    text:"Маршрут",producerId:"local-document-text",producerRevision:"user-repeat-v1",
    segments:[{text:"Маршрут",location:{kind:"page",page:1}}],
    pdfCoverage:{coverage:"partial",totalPageCount:1,extractedPageCount:1,missingPages:[]}});
  expect(retried.payload.source_unread_files).toEqual([]);
  expect(retried.payload.extracted_text).toMatch(/^Моя правка[\s\S]*Бронь AB928[\s\S]*Файл 3: document.pdf\nМаршрут[\s\S]*Билет XY581$/);
  expect(retried.payload.source_pdf_coverage).toContainEqual({index:2,total_page_count:1,extracted_page_count:1,missing_pages:[]});
});

test.each(["edit","lock","replace"])("X013: %s during reading discards a late result and cleans up",async action=>{
  const repo=new SqliteMemoryRepository(mockDb);
  const read=enableSavedReading().mockImplementation(async()=>{
    const row=sqlite.prepare("SELECT entity_id,id FROM memory_attachments").get();
    if(action==="edit"){
      const note=(await repo.entity(row.entity_id))!;
      await repo.reviseEntity(note.id,note.record_version,{...note.payload,extracted_text:"Правка"},"Ручная правка");
    } else if(action==="lock")mockUnlocked=false;
    else sqlite.prepare("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=?").run("a".repeat(64),row.id);
    return {text:"Запоздалый результат",imageMode:"offline-ocr"};
  });
  const id=await saveMediaNote("guest",input);
  expect(await pendingAttachmentText("guest",id)?.done).toBeUndefined();
  mockUnlocked=true;
  expect(read).toHaveBeenCalledTimes(1);
  expect(mockFiles.has(read.mock.calls[0][1].uri)).toBe(false);
  expect((await repo.entity(id))?.payload.extracted_text).toBe(action==="edit"?"Правка":undefined);
  expect(sqlite.prepare("SELECT count(*) n FROM memory_extractions").get().n).toBe(0);
  expect(await repo.searchNotes("Запоздалый")).toEqual([]);
});

test("X013: reviewed text survives, only missing files run and invalid evidence is isolated",async()=>{
  for (const f of multi.slice(1)) mockFiles.set(f.uri,new Uint8Array([1,2,3]));
  const read=enableSavedReading().mockResolvedValueOnce({text:"Недопустимый",imageMode:"offline-ocr"})
    .mockResolvedValueOnce({text:"Список ингредиентов"});
  const id=await saveMediaNote("guest",{files:multi,title:"Пакет",body:"Подпись",sensitivity:"standard",
    extractedText:"Исправлено вручную",recognitions:[
      {index:0,name:multi[0].name,status:"success",text:"Из фото"},
      {index:1,name:multi[1].name,status:"error"}]});
  const note=await pendingAttachmentText("guest",id)?.done;
  expect(read.mock.calls.map(call=>call[1].name)).toEqual(["voice.mp3","recipe.txt"]);
  expect(note?.payload).toMatchObject({body:"Подпись",source_unread_files:[1],
    extracted_text:"Исправлено вручную\n\nФайл 3: recipe.txt\nСписок ингредиентов"});
  expect(sqlite.prepare("SELECT text FROM memory_extraction_segments ORDER BY text").all())
    .toEqual([{text:"Из фото"},{text:"Список ингредиентов"}]);
});
