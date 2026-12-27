import { SqliteMemoryRepository } from "../repository";
import { reindexAll } from "../search-index";
import { VECTOR_DIM, VECTOR_MODEL, isCurrentVectorSpace, vectorSpaceKey } from "../vectors";
import { MemoryAccessError, MemoryConflictError } from "../types";
import { noteHistoryLabel } from "../note-actions";

jest.mock("expo-crypto", () => ({
  randomUUID: jest.fn(() => "fixed-" + Math.random().toString(36).slice(2)),
}));

// Exercise actual SQL, full-text search and rollback semantics rather than a
// query-shaped fake. This adapter replaces ONLY the Expo native bridge.
const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = require("../storage");
class FakeSqlite {
  private sqlite = new DatabaseSync(":memory:");
  updates = 0;
  failOnAliasInsert = false;
  transactionStatements: string[] = [];
  constructor() { this.sqlite.exec(SCHEMA_SQL); }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (this.sqlite.prepare(sql).get(...params) as T) ?? null;
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }
  async runAsync(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    if (this.failOnAliasInsert && sql.startsWith("INSERT INTO memory_aliases(")) throw new Error("injected_alias_failure");
    const result = this.sqlite.prepare(sql).run(...params);
    if (sql.startsWith("UPDATE memory_entities")) this.updates += Number(result.changes);
    return { changes: Number(result.changes) };
  }
  async execAsync(sql: string): Promise<void> {
    this.transactionStatements.push(sql); this.sqlite.exec(sql);
  }
}

test("immediate undo restores an archived note and cannot undo a later trash of the same ID", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: col.id, domain: "notes", payload: { body: "Бронь", extracted_text: "Поезд 145" } });
  const archived = await repo.setEntityStatus(note.id, note.record_version, "archived");
  const batch = await repo.changeNotes("trash", [archived]);
  expect((await repo.entity(note.id))?.record_status).toBe("trashed");
  await repo.undoNotes(batch);
  const restored = (await repo.entity(note.id))!;
  expect(restored).toMatchObject({ record_status: "archived", record_version: archived.record_version + 2 });
  expect(restored.payload).toEqual(archived.payload);
  expect(await repo.searchNotes("Бронь")).toEqual([]);
  await repo.changeNotes("trash", [restored]);
  await expect(repo.undoNotes(batch)).rejects.toBeInstanceOf(MemoryConflictError);
  expect((await repo.entity(note.id))?.record_status).toBe("trashed");
});

test("trash preview is a single read-only SQL snapshot with only trashed note versions", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const one = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "One", payload: { body: "one" } });
  const two = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "Two", payload: { body: "two" } });
  await repo.changeNotes("trash", [{ id: one.id, record_version: one.record_version }]);
  const expected = await repo.entity(one.id);
  const snapshot = await repo.purgeSnapshot("trash");
  expect(snapshot.items).toEqual([{ id: one.id, record_version: expected!.record_version }]);
  expect(snapshot.originalCount).toBe(0);
  expect(snapshot.affectedRelationCount).toBe(0);
  expect(await repo.trashNoteCount()).toBe(1);
  expect(snapshot.items.some(row => row.id === two.id)).toBe(false);
  // Preview does not mutate any record; a later restore invalidates the CAS.
  expect((await repo.entity(one.id))!.record_status).toBe("trashed");
  await repo.changeNotes("restore", snapshot.items);
  await expect(repo.purgeNotes(snapshot.items)).rejects.toBeInstanceOf(MemoryConflictError);
  expect((await repo.entity(one.id))!.record_status).toBe("active");
  expect(await repo.trashNoteCount()).toBe(0);
});


test("03.4: a permanent purge cannot resurrect a stale Undo after repository reopening", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const col = await repo.createCollection({ name:"Заметки", slug:"notes", sensitivity:"standard" });
  const a = await repo.createEntity({ collection_id:col.id, domain:"notes", title:"А", payload:{ body:"one" } });
  const b = await repo.createEntity({ collection_id:col.id, domain:"notes", title:"Б", payload:{ body:"two" } });
  const batch = await repo.changeNotes("trash", [
    {id:a.id,record_version:a.record_version}, {id:b.id,record_version:b.record_version},
  ]);
  expect(await repo.lastNoteOperation()).toBe(batch);
  const aAfter = await repo.entity(a.id);
  await repo.purgeNotes([{id:a.id,record_version:aAfter!.record_version}]);
  const reopened = new SqliteMemoryRepository(fake as never);
  expect(await reopened.lastNoteOperation()).toBe("");
  const bAfter = await reopened.entity(b.id);
  expect(bAfter?.record_status).toBe("trashed");
  // A single-note purge also leaves no impossible undo action on next launch.
  await reopened.purgeNotes([{id:b.id,record_version:bAfter!.record_version}]);
  expect(await (new SqliteMemoryRepository(fake as never)).lastNoteOperation()).toBe("");
});


/** Two living people, one trashed note, and links confirmed in different ways. */
async function linkedMemory() {
  const fake=new FakeSqlite(), repo=new SqliteMemoryRepository(fake as never);
  await fake.execAsync("PRAGMA foreign_keys=ON");
  const col=await repo.createCollection({name:"Раздел",slug:"notes",sensitivity:"standard"});
  const add=(title:string)=>repo.createEntity({collection_id:col.id,domain:"notes",title,payload:{body:title}});
  const [anna,boris,vera,proof,other]=[await add("Анна"),await add("Борис"),await add("Вера"),await add("Письмо"),await add("Дневник")];
  const at="2026-12-24T00:00:00Z";
  const link=(id:string,from:string,to:string,kind:string)=>fake.runAsync(
    "INSERT INTO memory_relations(id,source_entity_id,target_entity_id,kind,created_at) VALUES(?,?,?,?,?)",[id,from,to,kind,at]);
  const confirm=(id:string,relation:string,evidence:string,state="confirmed")=>fake.runAsync(
    "INSERT INTO memory_relation_evidence(id,relation_id,evidence_entity_id,evidence_record_version,source_record_version,"+
    "target_record_version,quote,origin,actor_kind,state,created_at) VALUES(?,?,?,1,1,1,'цитата','direct','user',?,?)",
    [id,relation,evidence,state,at]);
  await link("to-trash",anna.id,proof.id,"related_to");
  await link("only-proof",anna.id,boris.id,"has_friend");
  await link("two-proofs",anna.id,vera.id,"has_friend");
  await link("manual",boris.id,vera.id,"related_to");
  await confirm("w1","only-proof",proof.id);
  await confirm("w1-old","only-proof",other.id,"retracted");
  await confirm("w2","two-proofs",proof.id);
  await confirm("w3","two-proofs",other.id);
  // Undo -> retract history uses ON DELETE RESTRICT and must not block deletion.
  const action="INSERT INTO memory_review_actions(id,target_kind,relation_evidence_id,action,expected_version,before_state,"+
    "after_state,undoes_id,actor_kind,created_at) VALUES(?,'relation',?,?,1,'a','b',?,'user',?)";
  for (const w of ["w1","w1-old"]) {
    await fake.runAsync(action,["retract-"+w,w,"retract",null,at]);
    await fake.runAsync(action,["undo-"+w,w,"undo","retract-"+w,at]);
  }
  await fake.runAsync(
    "INSERT INTO memory_profile_self(slot,person_id,binding_version,actor_kind,updated_at) VALUES(1,?,1,'user',?)",[proof.id,at]);
  const relations=async()=>(await fake.getAllAsync<{id:string}>("SELECT id FROM memory_relations ORDER BY id")).map(r=>r.id);
  return {fake,repo,col,anna,proof,other,relations};
}

test("emptying the trash removes linked notes with every link that depended on them", async()=>{
  const {fake,repo,anna,proof,relations}=await linkedMemory();
  await repo.changeNotes("trash",[{id:proof.id,record_version:1}]);
  const snapshot=await repo.purgeSnapshot("trash");
  expect(snapshot).toEqual({items:[{id:proof.id,record_version:2}],originalCount:0,affectedRelationCount:2});
  await repo.purgeNotes(snapshot.items);
  // The preview promised exactly what disappeared; confirmed and manual links stay.
  expect(await relations()).toEqual(["manual","two-proofs"]);
  expect(await repo.entity(proof.id)).toBeNull();
  expect((await repo.entity(anna.id))?.payload).toEqual(anna.payload);
  expect((await fake.getFirstAsync<{person_id:string|null}>("SELECT person_id FROM memory_profile_self"))?.person_id).toBeNull();
  expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});

test("full cleanup deletes every status and leaves the empty state that a restore needs", async()=>{
  const {fake,repo,col,proof,other}=await linkedMemory();
  const child=await repo.createCollection({name:"Вложенный",slug:"child",sensitivity:"standard",parentId:col.id});
  await repo.createEntity({collection_id:child.id,domain:"notes",title:"Внутри",payload:{body:"x"}});
  await repo.changeNotes("trash",[{id:proof.id,record_version:1}]);
  await repo.setEntityStatus(other.id,1,"archived");
  const snapshot=await repo.purgeSnapshot("all");
  expect(snapshot.items).toHaveLength(6);
  expect(snapshot.affectedRelationCount).toBe(4);
  // The trash scope never accepts the active notes of the same snapshot.
  await expect(repo.purgeNotes(snapshot.items)).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.clearEmptyMemory()).rejects.toThrow("cleanup_new_records");
  expect((await repo.purgeSnapshot("all")).items).toHaveLength(6);
  await repo.purgeNotes(snapshot.items,"all");
  await repo.clearEmptyMemory();
  for (const table of ["memory_entities","memory_collections","memory_relations","memory_relation_evidence",
    "memory_review_actions","memory_revisions","memory_search_fts","memory_profile_self"])
    expect(await fake.getFirstAsync("SELECT COUNT(*) AS n FROM "+table)).toEqual({n:0});
});

test("a note changed after the preview is not deleted by a full cleanup", async()=>{
  const {repo,anna}=await linkedMemory();
  const snapshot=await repo.purgeSnapshot("all");
  await repo.reviseEntity(anna.id,1,{body:"новое"},"правка");
  await expect(repo.purgeNotes(snapshot.items,"all")).rejects.toBeInstanceOf(MemoryConflictError);
  expect((await repo.purgeSnapshot("all")).items).toHaveLength(5);
});

test("creates offline note, edits with CAS, stores immutable history and updates full-text search", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const collection = await repo.createCollection({ name: "Notes", slug: "notes", sensitivity: "standard" });
  const initial = await repo.createEntity({
    collection_id: collection.id, domain: "notes", title: "Car",
    payload: { type: "note", title: "Car", body: "old oil" },
  });
  expect(initial.record_version).toBe(1);
  expect((await repo.searchNotes("old oil"))[0].id).toBe(initial.id);
  const updated = await repo.reviseEntity(
    initial.id, 1, { type: "note", title: "Service", body: "new filter" }, "fix typo",
  );
  expect(updated.record_version).toBe(2);
  expect(fake.updates).toBe(1);
  // Never open a second connection: SQLCipher keys are connection-local.
  expect(fake.transactionStatements).toEqual([
    "BEGIN IMMEDIATE", "COMMIT", // canonical collection creation
    "BEGIN IMMEDIATE", "COMMIT", // entity creation
    "BEGIN IMMEDIATE", "COMMIT", // entity revision
  ]);
  expect(await repo.searchNotes("old oil")).toHaveLength(0);
  expect((await repo.searchNotes("new filter"))[0].id).toBe(initial.id);
  const history = await repo.revisions("entity", initial.id);
  expect(history).toHaveLength(1);
  expect((history[0].before_state.payload as Record<string, unknown>).body).toBe("old oil");
  expect((history[0].after_state.payload as Record<string, unknown>).body).toBe("new filter");
  history[0].before_state.payload = { body: "tampered" };
  expect((await repo.revisions("entity", initial.id))[0].before_state).toMatchObject({
    payload: { body: "old oil" },
  });
  await expect(repo.reviseEntity(initial.id, 1, { body: "stale" }, "stale"))
    .rejects.toBeInstanceOf(MemoryConflictError);
  expect(fake.updates).toBe(1);
  await expect(repo.createEntity({ collection_id: "not-present", domain: "notes", payload: {} }))
    .rejects.toBeInstanceOf(MemoryAccessError);
});

test("rejects malformed local input before any database mutation", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  await expect(repo.createCollection({ name: "Note", slug: "bad slug" })).rejects.toThrow("invalid_collection_slug");
  await expect(repo.createCollection({ name: "Note", slug: "notes" })).resolves.toMatchObject({ slug: "notes" });
  await expect(repo.createCollection({ name: "Note", slug: "notes" })).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.reviseEntity("missing", 1, {}, "")).rejects.toThrow("invalid_revision_reason");
  await expect(repo.linkEntities("same", "same", "related_to")).rejects.toThrow("self_relation_not_allowed");
  await expect(repo.linkEntities("x", "y", "bad type")).rejects.toThrow("invalid_relation_kind");
  expect(fake.updates).toBe(0);
});


test("offline creation uses the already-unlocked SQLCipher connection", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const col = await repo.createCollection({ name: "Notes", slug: "notes" });
  await repo.createEntity({ collection_id: col.id, domain: "notes", payload: { title: "A" } });
  expect(fake.transactionStatements).toEqual([
    "BEGIN IMMEDIATE", "COMMIT", // collection
    "BEGIN IMMEDIATE", "COMMIT", // entity
  ]);
});

test("section filters, moves, archive and restore preserve payload and immutable revisions", async () => {
  const fake = new FakeSqlite(); const repo = new SqliteMemoryRepository(fake as never);
  const first = await repo.createCollection({ name: "Идеи", slug: "ideas", sensitivity: "standard" });
  const second = await repo.createCollection({ name: "Рецепты", slug: "recipes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: first.id, domain: "notes", title: "Рецепт", payload: { title: "Рецепт", body: "индейка", source_file: "original.txt" } });
  expect(await repo.searchNotes("", 50, 0, { collectionId: second.id })).toHaveLength(0);
  const moved = await repo.reviseEntity(note.id, 1, note.payload, "Смена раздела", second.id);
  expect(moved.collection_id).toBe(second.id);
  expect(await repo.searchNotes("индейка", 50, 0, { collectionId: first.id })).toHaveLength(0);
  expect((await repo.searchNotes("индейка", 50, 0, { collectionId: second.id }))[0].id).toBe(note.id);
  const archived = await repo.setEntityStatus(note.id, 2, "archived");
  expect(await repo.searchNotes("индейка")).toHaveLength(0);
  expect((await repo.searchNotes("индейка", 50, 0, { status: "archived" }))[0].id).toBe(note.id);
  await expect(repo.setEntityStatus(note.id, 2, "active")).rejects.toBeInstanceOf(MemoryConflictError);
  await repo.setEntityStatus(note.id, archived.record_version, "active");
  expect((await repo.searchNotes("индейка"))[0].payload.source_file).toBe("original.txt");
  const revisions = await repo.revisions("entity", note.id);
  expect(revisions.map(r => r.version)).toEqual([2, 3, 4]);
  expect(revisions[0].before_state.collection_id).toBe(first.id);
  expect(revisions[0].after_state.collection_id).toBe(second.id);
});

test("invalid section changes roll back the whole edit", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const section = await repo.createCollection({ name: "Заметки", slug: "notes" });
  const note = await repo.createEntity({ collection_id: section.id, domain: "notes", payload: { body: "original" } });
  await expect(repo.reviseEntity(note.id, 1, { body: "lost" }, "move", "missing"))
    .rejects.toBeInstanceOf(MemoryAccessError);
  expect((await repo.entity(note.id))?.payload.body).toBe("original");
  expect(await repo.revisions("entity", note.id)).toEqual([]);
});

test("moving private inherited records to an ordinary section does not change their effective classification", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const privateSection = await repo.createCollection({ name: "Личное", slug: "private", sensitivity: "secret" });
  const ordinary = await repo.createCollection({ name: "Идеи", slug: "ideas", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: privateSection.id, domain: "notes", payload: { body: "личная запись" }, sensitivity: "inherit" });
  const moved = await repo.reviseEntity(note.id, 1, note.payload, "Перенос", ordinary.id);
  expect(moved.collection_id).toBe(ordinary.id); expect(moved.sensitivity).toBe("secret");
  expect((await repo.entity(note.id))?.sensitivity).toBe("secret");
});

test("memory finds other Russian word forms and ranks the best match first", async () => {
  const { searchApprovedNotes, wordStem } = require("../../direct-agent/memory");
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const people = await repo.createCollection({ name: "Люди", slug: "people", sensitivity: "standard" });
  const docs = await repo.createCollection({ name: "Документы", slug: "documents", sensitivity: "sensitive" });
  const add = (collection_id: string, title: string, body: string) => repo.createEntity({ collection_id, domain: "notes", title, payload: { type: "note", title, body }, sensitivity: "standard" });
  await add(people.id, "Машина", "Сестра Аня продала машину в мае");
  await add(people.id, "Аня", "Сестра, любит кофе и машины");
  await add(people.id, "Отпуск", "Поездка в Казань");
  await add(docs.id, "ОСАГО", "Полис на машину до мая");
  expect(wordStem("машину")).toBe("машин");
  expect(wordStem("сестры")).toBe("сестр");
  const found = await searchApprovedNotes("guest", "Где машина сестры?", repo);
  expect(found.map((n: any) => n.title)).toEqual(["Машина", "Аня"]);
  expect(found[0]).not.toHaveProperty("section");
  expect((await repo.entity(found[0].id))?.collection_id).toBe(people.id);
  expect(found.some((n: any) => n.title === "ОСАГО")).toBe(false);
  expect(await searchApprovedNotes("guest", "Что с самолётом?", repo)).toEqual([]);
});

test("records get a type from their section, can change it with a revision, and unknown types are refused", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const people = await repo.createCollection({ name: "Люди", slug: "people", sensitivity: "standard" });
  const notes = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const masha = await repo.createEntity({ collection_id: people.id, domain: "notes", title: "Маша", payload: { title: "Маша", body: "Племянница" } });
  const idea = await repo.createEntity({ collection_id: notes.id, domain: "notes", title: "Идея", payload: { body: "Кормушка" } });
  expect(masha.kind).toBe("person");
  expect((await repo.entity(idea.id))!.kind).toBe("note");
  const fact = await repo.setEntityKind(idea.id, 1, "fact");
  expect(fact).toMatchObject({ kind: "fact", record_version: 2 });
  expect((await repo.revisions("entity", idea.id))[0].before_state).toMatchObject({ kind: "note" });
  expect((await repo.entities({ kind: "person" })).items.map(e => e.id)).toEqual([masha.id]);
  await expect(repo.createEntity({ collection_id: notes.id, domain: "notes", payload: {}, kind: "secret" as never })).rejects.toThrow("invalid_memory_kind");
  await expect(repo.setEntityKind(idea.id, 1, "event")).rejects.toThrow("stale_memory_version");
});

test("names and index words are searched with the record and rebuilt on every change", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const people = await repo.createCollection({ name: "Люди", slug: "people", sensitivity: "standard" });
  const lena = await repo.createEntity({ collection_id: people.id, domain: "notes", title: "Елена Сергеевна", payload: { body: "Руководитель отдела" } });
  expect(await repo.searchNotes("шеф")).toHaveLength(0);
  expect(await repo.setAliases(lena.id, ["Лена", " лена ", "Шеф", "Алёна"])).toEqual(["Лена", "Шеф", "Алёна"]);
  expect(await repo.aliases(lena.id)).toEqual(["Алёна", "Лена", "Шеф"]);
  expect((await repo.searchNotes("Лену", 5, 0, { prefix: false }))).toHaveLength(0);
  expect((await repo.searchNotes("Лен", 5, 0, { prefix: true }))[0].id).toBe(lena.id);
  expect((await repo.searchNotes("алена"))[0].id).toBe(lena.id);
  expect((await repo.entitiesByAlias("шеф", "person")).map(e => e.id)).toEqual([lena.id]);
  expect((await repo.entitiesByAlias("Елена Сергеевна")).map(e => e.id)).toEqual([lena.id]);
  await repo.setIndexTerms(lena.id, ["начальница", "босс", "x"], "model:deepseek-chat");
  expect(await repo.indexTerms(lena.id)).toEqual([{ source: "model:deepseek-chat", terms: ["начальница", "босс"] }]);
  expect((await repo.searchNotes("начальница"))[0].id).toBe(lena.id);
  // A text edit keeps user names/words, but model words need the new version.
  await repo.reviseEntity(lena.id, 1, { title: "Елена Сергеевна", body: "Директор по продажам" }, "Повышение");
  expect(await repo.searchNotes("босс")).toHaveLength(0);
  expect((await repo.searchNotes("директор"))[0].id).toBe(lena.id);
  expect(await repo.searchNotes("руководитель")).toHaveLength(0);
  await repo.setIndexTerms(lena.id, [], "model:deepseek-chat");
  expect(await repo.searchNotes("босс")).toHaveLength(0);
  await expect(repo.setIndexTerms(lena.id, ["a"], "anyone")).rejects.toThrow("invalid_index_terms_source");
  await expect(repo.setAliases("missing", ["Кто-то"])).rejects.toThrow("entity_not_found");
});

test("a long record is split into chunks; search returns each record once with the chunk that matched", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const notes = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const filler = "Обычный день без событий. ".repeat(30);
  const diary = await repo.createEntity({ collection_id: notes.id, domain: "notes", title: "Дневник",
    payload: { body: [filler, "Паспорт продлила в МФЦ на Ленина.", filler + "Ещё раз про паспорт."].join("\n\n") } });
  const chunks = await fake.getAllAsync<{ ord: number; text: string }>("SELECT ord, text FROM memory_chunks WHERE entity_id=? ORDER BY ord", [diary.id]);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.every(c => c.text.length <= 700)).toBe(true);
  expect(await repo.searchNotes("паспорт")).toHaveLength(1);
  const [hit] = await repo.searchMemory("Где я продлила паспорт?");
  expect(hit.entity.id).toBe(diary.id);
  expect(hit.chunk).toContain("МФЦ");
  // Editing to a short text removes the extra chunks.
  await repo.reviseEntity(diary.id, 1, { title: "Дневник", body: "Коротко." }, "Сократила");
  expect((await fake.getAllAsync("SELECT id FROM memory_chunks WHERE entity_id=?", [diary.id]))).toHaveLength(1);
  expect(await repo.searchNotes("паспорт")).toHaveLength(0);
});

test("searchMemory searches only the given sections and sensitivities", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const open = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const docs = await repo.createCollection({ name: "Документы", slug: "documents", sensitivity: "sensitive" });
  const visible = await repo.createEntity({ collection_id: open.id, domain: "notes", title: "Полис ОСАГО", payload: { body: "Продлить в мае" }, sensitivity: "standard" });
  await repo.createEntity({ collection_id: docs.id, domain: "notes", title: "Полис ОСАГО номер", payload: { body: "ХХХ 0123456789" }, sensitivity: "sensitive" });
  await repo.createEntity({ collection_id: open.id, domain: "notes", title: "Полис личный", payload: { body: "Номер полиса" }, sensitivity: "secret" });
  const hits = await repo.searchMemory("полис ОСАГО", { collectionIds: [open.id], sensitivities: ["standard", "inherit"] });
  expect(hits.map(h => h.entity.id)).toEqual([visible.id]);
  expect(await repo.searchMemory("полис", { collectionIds: [] })).toEqual([]);
});

test("an approved fact about someone is typed, dated and linked to that person; a new person gets a record in «Люди»", async () => {
  const { saveApprovedNote, searchApprovedNotes } = require("../../direct-agent/memory");
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const coffee = await saveApprovedNote("guest", { title: "Аня любит кофе", body: "Сестра Аня пьёт капучино", section: "preferences", kind: "preference", person: "Аня" }, repo);
  expect(await repo.entity(coffee)).toMatchObject({ kind: "preference" });
  const [anya] = await repo.entitiesByAlias("аня", "person");
  expect(anya).toMatchObject({ title: "Аня", kind: "person" });
  expect((await repo.relationsForEntity(coffee))).toMatchObject([{ source_entity_id: coffee, target_entity_id: anya.id, kind: "about" }]);
  // The second fact about her links to the same record.
  const birthday = await saveApprovedNote("guest", { title: "День рождения Ани", body: "3 мая", section: "dates", kind: "event", person: "аня", date: "2027-05-03" }, repo);
  expect((await repo.entity(birthday))!.payload.date).toBe("2027-05-03");
  expect((await repo.entity(birthday))!.valid_from).toBe("2027-05-03");
  expect((await repo.relationsForEntity(anya.id)).map(r => r.source_entity_id).sort()).toEqual([coffee, birthday].sort());
  expect((await repo.entities({ kind: "person" })).items).toHaveLength(1);
  // A person record keeps the name it was proposed with as a name to search by.
  const boss = await saveApprovedNote("guest", { title: "Руководитель", body: "Елена Сергеевна, директор", section: "people", kind: "person", person: "Елена Сергеевна" }, repo);
  expect(await repo.aliases(boss)).toEqual(["Елена Сергеевна"]);
  expect((await searchApprovedNotes("guest", "Что знаешь про Елену?", repo)).map((n: any) => n.id)).toContain(boss);
});

test("vectors: pending chunks, saved vectors, staleness on edit, and search by meaning fused with words", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const people = await repo.createCollection({ name: "Люди", slug: "people", sensitivity: "standard" });
  const docs = await repo.createCollection({ name: "Документы", slug: "documents", sensitivity: "sensitive" });
  const coffee = await repo.createEntity({ collection_id: people.id, domain: "notes", title: "Что любит Аня", payload: { body: "Обожает капучино" } });
  const roads = await repo.createEntity({ collection_id: people.id, domain: "notes", title: "Дорога", payload: { body: "Пробки на мосту" } });
  const polis = await repo.createEntity({ collection_id: docs.id, domain: "notes", title: "ОСАГО", payload: { body: "Полис до мая" }, sensitivity: "sensitive" });
  // A toy model: «угощение/кофе» lies along x, «дорога» along y, «страховка» along z.
  const embed = (text: string) => /кофе|капучино|угост/i.test(text) ? Float32Array.from([1, 0.1, 0]) : /Дорога|Пробки/.test(text) ? Float32Array.from([0, 1, 0]) : Float32Array.from([0, 0, 1]);
  const pending = await repo.pendingVectorChunks("toy", 50);
  expect(pending.map(p => p.text).sort()).toEqual(["ОСАГО\nПолис до мая", "Дорога\nПробки на мосту", "Что любит Аня\nОбожает капучино"].sort());
  expect(await repo.saveVectors("toy", pending.map(p => ({ chunkId: p.chunkId, vector: embed(p.text), hash: p.hash })))).toBe(3);
  expect(await repo.vectorStatus("toy")).toEqual({ done: 3, total: 3 });
  expect(await repo.pendingVectorChunks("toy")).toEqual([]);
  // A title change makes that chunk's vector stale.
  await repo.reviseEntity(roads.id, 1, { title: "Дорога на работу", body: "Пробки на мосту" }, "Уточнение");
  expect((await repo.pendingVectorChunks("toy")).map(p => p.text)).toEqual(["Дорога на работу\nПробки на мосту"]);
  // «Чем угостить Аню?» shares no word with «Обожает капучино»; the vector finds it.
  const question = { model: "toy", values: Float32Array.from([1, 0, 0]) };
  const hits = await repo.searchMemory("Чем угостить гостью?", { vector: question });
  expect(hits[0].entity.id).toBe(coffee.id);
  expect(hits[0].chunk).toBe("Обожает капучино");
  // Unrelated records stay out (below the similarity threshold), and filters still apply.
  expect(hits.map(h => h.entity.id)).not.toContain(roads.id);
  expect((await repo.searchMemory("страховка", { vector: { model: "toy", values: Float32Array.from([0, 0, 1]) }, collectionIds: [people.id] })).map(h => h.entity.id)).not.toContain(polis.id);
  // Without a vector the word search is unchanged.
  expect(await repo.searchMemory("Чем угостить гостью?")).toEqual([]);
});


test("file text and annotation are both searchable and vectorized; edits invalidate only changed chunks", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "scan.png", payload: { body: "Куплено для поездки", extracted_text: "Гарантия на холодильник до 2030 года" }, sensitivity: "standard" });
  expect((await repo.searchMemory("холодильник"))[0].entity.id).toBe(note.id);
  expect((await repo.searchMemory("поездки"))[0].entity.id).toBe(note.id);
  const chunks = await repo.pendingVectorChunks("test");
  expect(chunks.map(c => c.text).join(" ")).toContain("Гарантия");
  expect(chunks.map(c => c.text).join(" ")).toContain("Куплено");
  await repo.saveVectors("test", chunks.map(c => ({ chunkId: c.chunkId, hash: c.hash, vector: new Float32Array([1, 0]) })));
  await repo.reviseEntity(note.id, 1, { body: "Куплено для поездки", extracted_text: "Новая квитанция" }, "Исправление");
  expect(await repo.searchMemory("холодильник")).toEqual([]);
  expect((await repo.pendingVectorChunks("test")).length).toBeGreaterThan(0);
});
test("explicit approval makes an old private imported note visible; ordinary move does not", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const inbox = await repo.createCollection({ name: "Входящие", slug: "inbox", sensitivity: "sensitive" });
  const notes = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: inbox.id, domain: "notes", payload: { body: "Рецепт супа" }, sensitivity: "sensitive" });
  const moved = await repo.reviseEntity(note.id, 1, note.payload, "Перенос", notes.id);
  expect(moved.sensitivity).toBe("sensitive");
  const approved = await repo.reviseEntity(note.id, 2, note.payload, "Разрешён доступ", notes.id, "open");
  expect(approved.sensitivity).toBe("standard");
  await expect(repo.reviseEntity(note.id, 2, note.payload, "Устаревшее разрешение", notes.id, "open")).rejects.toThrow();
});

test('bulk move and trash are atomic, private notes stay private, undo survives repository recreation', async () => {
  const sql = new FakeSqlite(); const repo = new SqliteMemoryRepository(sql as never);
  const a = await repo.createCollection({ name: 'Личное', slug: 'private', sensitivity: 'sensitive' });
  const b = await repo.createCollection({ name: 'Заметки', slug: 'notes', sensitivity: 'standard' });
  const first = await repo.createEntity({ collection_id: a.id, domain: 'notes', payload: { body: 'Гарантия' } });
  const second = await repo.createEntity({ collection_id: a.id, domain: 'notes', payload: { body: 'Квитанция' } });
  await expect(repo.changeNotes('move', [first, { ...second, record_version: 99 }], b.id)).rejects.toThrow();
  expect((await repo.entity(first.id))?.collection_id).toBe(a.id);
  const token = await repo.changeNotes('move', [first, second], b.id);
  expect((await repo.entity(first.id))?.sensitivity).toBe('sensitive');
  await new SqliteMemoryRepository(sql as never).undoNotes(token);
  expect((await repo.entity(first.id))?.collection_id).toBe(a.id);
  const updated = [await repo.entity(first.id), await repo.entity(second.id)] as any;
  const deleted = await repo.changeNotes('trash', updated);
  expect(await repo.searchMemory('Гарантия')).toEqual([]);
  expect((await repo.searchNotes('', 50, 0, { status: 'trashed' })).length).toBe(2);
  await repo.undoNotes(deleted);
  expect((await repo.searchMemory('Гарантия')).length).toBe(1);
});
test('merge preserves originals, sources and contradictory text; undo restores ownership and refuses later edits', async () => {
  const sql = new FakeSqlite(); const repo = new SqliteMemoryRepository(sql as never);
  const col = await repo.createCollection({ name: 'Заметки', slug: 'notes', sensitivity: 'standard' });
  const a = await repo.createEntity({ collection_id: col.id, domain: 'notes', title: 'Первый', payload: { body: 'Цена 100', extracted_text: 'Чек 2026' } });
  const b = await repo.createEntity({ collection_id: col.id, domain: 'notes', title: 'Второй', payload: { body: 'Цена 200', source_url: 'https://example.org' }, sensitivity: 'sensitive' });
  await sql.runAsync('INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)', ['photo-a', a.id, 'a.png', 'image/png', 10, 'now']);
  await sql.runAsync('INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)', ['photo', b.id, 'photo.png', 'image/png', 10, 'now']);
  const token = await repo.changeNotes('merge', [a, b]);
  const merged = (await repo.entity(a.id))!;
  expect(merged.payload.body).toContain('Цена 100'); expect(merged.payload.body).toContain('Цена 200'); expect(merged.payload.body).toContain('Чек 2026');
  expect(merged.sensitivity).toBe('sensitive');
  expect((await sql.getFirstAsync<any>('SELECT entity_id FROM memory_attachments WHERE id=?', ['photo'])).entity_id).toBe(a.id);
  expect((await repo.entity(b.id))?.record_status).toBe('superseded');
  await repo.undoNotes(token);
  expect((await sql.getFirstAsync<any>('SELECT entity_id FROM memory_attachments WHERE id=?', ['photo'])).entity_id).toBe(b.id);
  expect((await repo.entity(b.id))?.record_status).toBe('active');
  const again = await repo.changeNotes('merge', [(await repo.entity(a.id))!, (await repo.entity(b.id))!]);
  const latest = (await repo.entity(a.id))!;
  await repo.reviseEntity(latest.id, latest.record_version, { body: 'Новая правка' }, 'После объединения');
  await expect(repo.undoNotes(again)).rejects.toThrow();
  expect((await repo.entity(a.id))?.payload.body).toBe('Новая правка');
});


test("semantic search rejects stale title vectors and late inference after edits", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const col = await repo.createCollection({ name: "Notes", slug: "notes" });
  const note = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "Coffee", payload: { body: "details" } });
  const [old] = await repo.pendingVectorChunks("toy");
  const vector = new Float32Array([1, 0]);
  await repo.saveVectors("toy", [{ ...old, vector }]);
  expect(await repo.vectorMatches("toy", vector)).toHaveLength(1);
  await repo.reviseEntity(note.id, 1, { title: "Road", body: "details" }, "rename");
  expect(await repo.vectorMatches("toy", vector)).toEqual([]);
  expect(await repo.saveVectors("toy", [{ ...old, vector }])).toBe(0);
  const [fresh] = await repo.pendingVectorChunks("toy");
  expect(await repo.saveVectors("toy", [{ ...fresh, vector: new Float32Array([NaN, 0]) }])).toBe(0);
  expect(await repo.saveVectors("toy", [{ ...fresh, vector }])).toBe(1);
  await repo.reviseEntity(note.id, 2, { title: "Road", body: "changed" }, "edit during inference");
  expect(await repo.saveVectors("toy", [{ ...fresh, vector }])).toBe(0);
  expect(await repo.vectorMatches("toy", vector)).toEqual([]);
});

test("semantic search follows move, trash, restore, merge, undo and permanent deletion", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const a = await repo.createCollection({ name: "A", slug: "a" });
  const b = await repo.createCollection({ name: "B", slug: "b" });
  const first = await repo.createEntity({ collection_id: a.id, domain: "notes", title: "First", payload: { body: "alpha" } });
  const second = await repo.createEntity({ collection_id: a.id, domain: "notes", title: "Second", payload: { body: "beta" } });
  const vector = new Float32Array([1, 0]);
  const index = async () => repo.saveVectors("toy", (await repo.pendingVectorChunks("toy")).map(c => ({ ...c, vector })));
  const ids = async (collectionIds?: string[]) => (await repo.vectorMatches("toy", vector, { collectionIds })).map(h => h.row.id);
  const selected = async (id: string) => (await repo.entity(id))!;
  await index();
  await repo.changeNotes("move", [await selected(first.id)], b.id);
  expect(await ids([a.id])).toEqual([second.id]);
  expect(await ids([b.id])).toEqual([first.id]);
  await repo.changeNotes("trash", [await selected(first.id)]);
  expect(await ids()).toEqual([second.id]);
  await repo.changeNotes("restore", [await selected(first.id)]);
  expect((await ids()).sort()).toEqual([first.id, second.id].sort());
  const merge = await repo.changeNotes("merge", [await selected(first.id), await selected(second.id)]);
  await index();
  expect(await ids()).toEqual([first.id]);
  await repo.undoNotes(merge);
  await index();
  expect((await ids()).sort()).toEqual([first.id, second.id].sort());
  await repo.changeNotes("trash", [await selected(first.id)]);
  await repo.purgeNotes([await selected(first.id)]);
  expect(await ids()).toEqual([second.id]);
});

test("collection counts exclude archived records", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const a = await repo.createCollection({ name: "Фото", slug: "photos" });
  const b = await repo.createCollection({ name: "Текст", slug: "text" });
  await repo.createEntity({ collection_id: a.id, domain: "notes", title: "Один", payload: { body: "A" } });
  const archived = await repo.createEntity({ collection_id: a.id, domain: "notes", title: "Архив", payload: { body: "B" } });
  await repo.setEntityStatus(archived.id, archived.record_version, "archived");
  await repo.createEntity({ collection_id: b.id, domain: "notes", title: "Два", payload: { body: "C" } });
  expect(await repo.collectionNoteCounts()).toEqual({ [a.id]: 1, [b.id]: 1 });
});

test('batch archive/unarchive preserve originals, rollback stale batches and support undo', async () => {
  const sql = new FakeSqlite(); const repo = new SqliteMemoryRepository(sql as never);
  const col = await repo.createCollection({ name: 'Заметки', slug: 'notes', sensitivity: 'standard' });
  const a = await repo.createEntity({ collection_id: col.id, domain: 'notes', title: 'Гарантия', payload: { body: 'Гарантия' } });
  const b = await repo.createEntity({ collection_id: col.id, domain: 'notes', title: 'Чек', payload: { body: 'Чек' } });
  await sql.runAsync('INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)', ['photo', a.id, 'photo.png', 'image/png', 10, 'now']);
  await expect(repo.changeNotes('archive', [a, { ...b, record_version: 99 }])).rejects.toThrow();
  expect((await repo.entity(a.id))?.record_status).toBe('active');
  const token = await repo.changeNotes('archive', [a, b]);
  expect(await repo.lastNoteOperation()).toBe(token);
  expect((await repo.searchNotes('', 50, 0, { status: 'archived' })).length).toBe(2);
  expect(await repo.searchMemory('Гарантия')).toEqual([]);
  expect((await repo.entity(a.id))?.payload).toEqual(a.payload);
  expect(await sql.getFirstAsync('SELECT entity_id FROM memory_attachments WHERE id=?', ['photo'])).toEqual({ entity_id: a.id });
  await repo.undoNotes(token);
  expect((await repo.entity(a.id))?.record_status).toBe('active');
  await repo.changeNotes('archive', [(await repo.entity(a.id))!, (await repo.entity(b.id))!]);
  const back = await repo.changeNotes('unarchive', [(await repo.entity(a.id))!, (await repo.entity(b.id))!]);
  expect((await repo.entity(a.id))?.record_status).toBe('active');
  await repo.undoNotes(back);
  expect((await repo.searchNotes('', 50, 0, { status: 'archived' })).length).toBe(2);
  await expect(repo.undoNotes(token)).rejects.toThrow();
});

test("search projection tracks allowlisted metadata, observations and attachment filenames", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "Объект",
    payload: { body: "Описание", city: "Ростов", private_token: "secretNeverIndex842",
      source_files: ["Warranty-77881.pdf"] }, sensitivity: "standard" });
  expect((await repo.searchMemory("Ростов")).map(v => v.entity.id)).toContain(note.id);
  expect((await repo.searchMemory("Warranty")).map(v => v.entity.id)).toContain(note.id);
  expect(await repo.searchMemory("secretNeverIndex842")).toEqual([]);
  const o = await repo.createObservation({ entity_id: note.id, kind: "event",
    payload: { text: "Поменял фильтры", hidden: "neverSearch554" }, occurred_at: "2025-10-10T10:00:00Z" });
  expect((await repo.searchMemory("фильтры")).map(v => v.entity.id)).toContain(note.id);
  await repo.reviseObservation(o.id, 1, { text: "Поменял свечи" }, "Исправление");
  expect(await repo.searchMemory("фильтры")).toEqual([]);
  expect((await repo.searchMemory("свечи")).map(v => v.entity.id)).toContain(note.id);
  expect(await repo.searchMemory("neverSearch554")).toEqual([]);
  await repo.createObservation({ entity_id: note.id, kind: "private",
    payload: { text: "секретноеисследование999" }, occurred_at: "2024-03-01T10:00:00Z", sensitivity: "secret" });
  expect(await repo.searchMemory("секретноеисследование999")).toEqual([]);
});

test("attachment metadata is searchable on create and append only after atomic commit", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const file = await repo.createEntity({ collection_id: col.id, domain: "notes", title: "Приложения",
    payload: { body: "Пустое описание" } }, async (tx, entityId) => {
    await tx.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
      ["receipt-a", entityId, "warranty2025.pdf", "application/pdf", 1, "2025-01-01"]);
  });
  expect((await repo.searchMemory("warranty2025")).map(v => v.entity.id)).toContain(file.id);
});


test("search requiring negation and year does not return affirmative or wrong-year records", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const col = await repo.createCollection({ name: "Факты", slug: "notes", sensitivity: "standard" });
  const positive = await repo.createEntity({ collection_id: col.id, domain: "notes",
    title: "Про кофе", payload: { body: "Любит кофе с 2025 года" } });
  const negative = await repo.createEntity({ collection_id: col.id, domain: "notes",
    title: "Про кофе", payload: { body: "Не любит кофе в 2025 году" } });
  const old = await repo.createEntity({ collection_id: col.id, domain: "notes",
    title: "Про кофе", payload: { body: "Не любит кофе в 2024 году" } });
  const found = await repo.searchMemory("Кто не любит кофе в 2025?");
  expect(found.map(h => h.entity.id)).toContain(negative.id);
  expect(found.map(h => h.entity.id)).not.toContain(positive.id);
  expect(found.map(h => h.entity.id)).not.toContain(old.id);
  expect(await repo.searchMemory("Кто не любит кофе в 2023?")).toEqual([]);
});

test("vector queue and progress page in SQL without materializing the full corpus", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  for (let i = 0; i < 5; i++) await repo.createEntity({
    collection_id: col.id, domain: "notes", title: "Файл " + i,
    payload: { body: "Данные разные " + i },
  });
  const spy = jest.spyOn(db, "getAllAsync");
  expect((await repo.pendingVectorChunks("model-a", 2))).toHaveLength(2);
  expect(spy.mock.calls.some(([sql, args]) => String(sql).includes("ORDER BY e.updated_at DESC,e.id,c.ord LIMIT ?") &&
    Array.isArray(args) && args[0] === "model-a")).toBe(true);
  expect(await repo.vectorStatus("model-a")).toEqual({ done: 0, total: 5 });
  expect(spy.mock.calls.filter(([sql]) => String(sql).includes("LEFT JOIN memory_vectors"))
    .every(([sql]) => String(sql).includes("LIMIT ?") && !String(sql).includes("OFFSET ?"))).toBe(true);
});


test("vector status resumes after SQL keyset cursor across 256 rows", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const col = await repo.createCollection({ name: "Большой корпус", slug: "notes", sensitivity: "standard" });
  for (let i = 0; i < 260; i++) {
    await repo.createEntity({ collection_id: col.id, domain: "notes",
      title: "Запись " + i, payload: { body: "Данные " + i } });
  }
  const spy = jest.spyOn(db, "getAllAsync");
  expect(await repo.vectorStatus("not-downloaded")).toEqual({ done: 0, total: 260 });
  const vec = spy.mock.calls.filter(([sql]) => String(sql).includes("LEFT JOIN memory_vectors"));
  expect(vec.length).toBeGreaterThanOrEqual(2);
  expect(vec.some(([sql, args]) => String(sql).includes("AND (e.id > ?") && Array.isArray(args) && args.length === 5)).toBe(true);
});

test("model-space manifest avoids old and cross-backend vectors without deleting originals", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const collection = await repo.createCollection({ name: "Личное", slug: "personal", sensitivity: "standard" });
  const note = await repo.createEntity({
    collection_id: collection.id, domain: "notes", title: "Машина", payload: { body: "Замена масла" },
  });
  const old = (await repo.pendingVectorChunks(VECTOR_MODEL))[0];
  const vector = new Float32Array(VECTOR_DIM);
  vector[0] = 1;
  // A vector from the old (unversioned) runtime is NOT an active-space result.
  expect(await repo.saveVectors(VECTOR_MODEL, [{ ...old, vector }])).toBe(1);
  const android = vectorSpaceKey("android"), ios = vectorSpaceKey("ios");
  expect(android).not.toBe(ios);
  expect(android).not.toBe(VECTOR_MODEL);
  expect(await repo.vectorMatches(android, vector)).toEqual([]);
  expect(await repo.vectorStatus(android)).toEqual({ done: 0, total: 1 });
  const [fresh] = await repo.pendingVectorChunks(android);
  expect(fresh.chunkId).toBe(old.chunkId);
  expect(await repo.saveVectors(android, [{ ...fresh, vector: new Float32Array([1, 0]) }])).toBe(0);
  expect(await repo.saveVectors(android, [{ ...fresh, vector }])).toBe(1);
  expect((await repo.vectorMatches(android, vector))[0].row.id).toBe(note.id);
  expect(await repo.vectorStatus(ios)).toEqual({ done: 0, total: 1 });
  expect(await repo.vectorMatches(ios, vector)).toEqual([]);
  expect(await repo.vectorMatches(android, new Float32Array([1, 0]))).toEqual([]);
  // Corruption: wrong declared dimension must become pending, not "done".
  await db.runAsync("UPDATE memory_vectors SET dim=128 WHERE chunk_id=? AND model=?", [fresh.chunkId, android]);
  expect(await repo.vectorMatches(android, vector)).toEqual([]);
  expect(await repo.vectorStatus(android)).toEqual({ done: 0, total: 1 });
  expect((await repo.pendingVectorChunks(android)).map(c => c.chunkId)).toEqual([fresh.chunkId]);
  expect(await repo.saveVectors(android, [{ ...fresh, vector }])).toBe(1);
  expect(await repo.vectorStatus(android)).toEqual({ done: 1, total: 1 });
  // The user-authored source never changed during derived-index repair.
  expect((await repo.entity(note.id))?.payload.body).toBe("Замена масла");
});

test("real SHA-256 model/tokenizer bytes identify incompatible vector spaces", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const collection = await repo.createCollection({ name: "Личное", slug: "personal", sensitivity: "standard" });
  await repo.createEntity({ collection_id: collection.id, domain: "notes",
    title: "Исходник", payload: { body: "Сохранённый разговор" } });
  const a = { model: "a".repeat(64), tokenizer: "b".repeat(64) };
  const b = { model: "a".repeat(64), tokenizer: "c".repeat(64) };
  const spaceA = vectorSpaceKey("android", a);
  const spaceB = vectorSpaceKey("android", b);
  expect(isCurrentVectorSpace(spaceA)).toBe(true);
  expect(spaceA).not.toBe(spaceB);
  expect(spaceA).not.toBe(vectorSpaceKey("ios", a));
  expect(isCurrentVectorSpace(spaceA + "junk")).toBe(false);
  expect(() => vectorSpaceKey("android", { model: "not-sha", tokenizer: b.tokenizer })).toThrow("invalid_vector_artifact_fingerprint");
  const item = (await repo.pendingVectorChunks(spaceA))[0];
  const vector = new Float32Array(VECTOR_DIM);
  vector[0] = 1;
  expect(await repo.saveVectors(spaceA, [{ ...item, vector }])).toBe(1);
  expect(await repo.vectorStatus(spaceA)).toEqual({ done: 1, total: 1 });
  expect(await repo.vectorStatus(spaceB)).toEqual({ done: 0, total: 1 });
  expect(await repo.vectorMatches(spaceB, vector)).toEqual([]);
  expect((await repo.pendingVectorChunks(spaceB)).map(x => x.chunkId)).toEqual([item.chunkId]);
  expect(await repo.saveVectors(spaceB, [{ ...item, vector: new Float32Array(12) }])).toBe(0);
  expect(await repo.saveVectors(spaceB, [{ ...item, vector }])).toBe(1);
  expect((await repo.vectorMatches(spaceB, vector)).length).toBe(1);
});


test("R1b: two independent user witnesses support the one canonical mother relationship",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const source=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Я",payload:{body:"Я"}});
  const target=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Ирина",payload:{body:"Ирина"}});
  const a=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Ирина — моя мама"}});
  const b=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Мою маму зовут Ирина"}});
  const req={sourceId:source.id,sourceVersion:1,targetId:target.id,targetVersion:1,
    kind:"has_mother" as const,evidenceId:a.id,evidenceVersion:1,
    evidenceQuote:"Ирина — моя мама",userConfirmed:true as const};
  const first=await repo.confirmUserRelationProof(req);
  const repeat=await repo.confirmUserRelationProof(req);
  const second=await repo.confirmUserRelationProof({...req,evidenceId:b.id,
    evidenceQuote:"Мою маму зовут Ирина"});
  expect(first.added).toBe(true);expect(repeat).toEqual({...first,added:false});
  expect(second.added).toBe(true);expect(second.relationId).toBe(first.relationId);
  const proofs=await repo.currentConfirmedRelationProofs({sourceId:source.id,kind:"has_mother"});
  expect(proofs.partial).toBe(false);expect(proofs.items).toHaveLength(2);
  expect(new Set(proofs.items.map(v=>v.evidenceEntityId))).toEqual(new Set([a.id,b.id]));
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))!.n).toBe(1);
  await repo.reviseEntity(a.id,1,{body:"Исправлено: это другой человек"},"Исправил источник");
  const surviving=await repo.currentConfirmedRelationProofs({sourceId:source.id,kind:"has_mother"});
  expect(surviving.items).toHaveLength(1);expect(surviving.items[0].evidenceEntityId).toBe(b.id);
  await repo.setEntityStatus(b.id,1,"archived");
  expect((await repo.currentConfirmedRelationProofs({sourceId:source.id})).items).toEqual([]);
});

test("R1b: privacy and stale versions stop confirmation without creating even a legacy relation",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const people=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const hidden=await repo.createCollection({name:"Закрыто",slug:"hidden",sensitivity:"secret"});
  const src=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",title:"Пользователь",payload:{}});
  const person=await repo.createEntity({collection_id:hidden.id,domain:"notes",kind:"person",title:"Доктор",payload:{}});
  const ev=await repo.createEntity({collection_id:people.id,domain:"notes",payload:{body:"Мой врач — доктор"}});
  const req={sourceId:src.id,sourceVersion:1,targetId:person.id,targetVersion:1,
    evidenceId:ev.id,evidenceVersion:1,evidenceQuote:"Мой врач — доктор",
    kind:"has_doctor" as const,userConfirmed:true as const};
  await expect(repo.confirmUserRelationProof(req)).rejects.toThrow("relational_source_not_available_or_stale");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))!.n).toBe(0);
  const visible=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",payload:{}});
  await expect(repo.confirmUserRelationProof({...req,targetId:visible.id,evidenceVersion:2}))
    .rejects.toThrow("relational_source_not_available_or_stale");
  await expect(repo.confirmUserRelationProof({...req,targetId:visible.id,evidenceQuote:"выдуманная цитата"}))
    .rejects.toThrow("relational_evidence_quote_not_found");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))!.n).toBe(0);
});

test("R1b: explicit user action cannot infer participation from a mention or malformed endpoints",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const col=await repo.createCollection({name:"Заметки",slug:"notes",sensitivity:"standard"});
  const person=await repo.createEntity({collection_id:col.id,domain:"notes",kind:"person",payload:{body:"Артём"}});
  const extra=await repo.createEntity({collection_id:col.id,domain:"notes",kind:"person",payload:{body:"Сергей"}});
  const conversation=await repo.createEntity({collection_id:col.id,domain:"notes",kind:"note",payload:{body:"Мы с Артёмом говорили о Сергее"}});
  const req={sourceId:conversation.id,sourceVersion:1,targetId:person.id,targetVersion:1,
    evidenceId:conversation.id,evidenceVersion:1,evidenceQuote:"Мы с Артёмом говорили о Сергее",
    kind:"participant_of" as const,userConfirmed:true as const};
  await expect(repo.confirmUserRelationProof({...req,userConfirmed:false as never}))
    .rejects.toThrow("relational_confirmation_invalid");
  await expect(repo.confirmUserRelationProof({...req,targetId:conversation.id}))
    .rejects.toThrow("relational_confirmation_invalid");
  await expect(repo.confirmUserRelationProof({...req,kind:"has_sister" as never}))
    .rejects.toThrow("relational_role_endpoints_invalid");
  const confirmed=await repo.confirmUserRelationProof(req);
  expect(confirmed.added).toBe(true);
  // The other person mentioned in the same quote is NOT a participant.
  expect((await repo.currentConfirmedRelationProofs({sourceId:conversation.id,kind:"participant_of"}))
    .items.map(x=>x.targetEntityId)).toEqual([person.id]);
  expect((await repo.currentConfirmedRelationProofs({sourceId:extra.id})).items).toEqual([]);
});


test("R1c: confirmed mother/participant paths find only the correct conversation and cite both witnesses",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди и записи",slug:"people",sensitivity:"standard"});
  const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Я",payload:{body:"Я"}});
  const mother=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Ирина",payload:{body:"Ирина"}});
  const namesake=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Ирина",payload:{body:"Другая Ирина"}});
  const family=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Ирина — моя мама"}});
  const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",title:"Созвон",payload:{body:"Позвонил маме Ирине"}});
  const mentioned=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",title:"Встреча",payload:{body:"Говорили с Петром об Ирине"}});
  const kin=await repo.confirmUserRelationProof({
    sourceId:owner.id,sourceVersion:1,targetId:mother.id,targetVersion:1,
    kind:"has_mother",evidenceId:family.id,evidenceVersion:1,
    evidenceQuote:"Ирина — моя мама",userConfirmed:true,
  });
  const participant=await repo.confirmUserRelationProof({
    sourceId:call.id,sourceVersion:1,targetId:mother.id,targetVersion:1,
    kind:"participant_of",evidenceId:call.id,evidenceVersion:1,
    evidenceQuote:"Позвонил маме Ирине",userConfirmed:true,
  });
  // A mentioned person and a namesake are not participants by mere text.
  const found=await repo.confirmedRelativeConversationPaths({ownerPersonId:owner.id,relationKind:"has_mother"});
  expect(found).toEqual({paths:[{
    conversationId:call.id,relativeId:mother.id,
    relationEvidenceId:kin.evidenceId,participantEvidenceId:participant.evidenceId,
  }],truncated:false});
  expect(found.paths.map(p=>p.conversationId)).not.toContain(mentioned.id);
  expect(found.paths.map(p=>p.relativeId)).not.toContain(namesake.id);
  expect(await repo.confirmedRelativeConversationPaths({ownerPersonId:owner.id,relationKind:"has_sister"}))
    .toEqual({paths:[],truncated:false});
  // A separate standard section/record edit invalidates the chain on read.
  await repo.reviseEntity(family.id,1,{body:"Исправление: не моя мама"},"Изменение источника");
  expect((await repo.confirmedRelativeConversationPaths({ownerPersonId:owner.id,relationKind:"has_mother"})).paths).toEqual([]);
});

test("R1c: one private intermediate proof blocks entire relation path without leaking names",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const self=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const sister=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const kin=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя сестра Вера"}});
  const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",payload:{body:"Беседа с Верой"}});
  await repo.confirmUserRelationProof({sourceId:self.id,sourceVersion:1,targetId:sister.id,targetVersion:1,
    kind:"has_sister",evidenceId:kin.id,evidenceVersion:1,evidenceQuote:"Моя сестра Вера",userConfirmed:true});
  await repo.confirmUserRelationProof({sourceId:call.id,sourceVersion:1,targetId:sister.id,targetVersion:1,
    kind:"participant_of",evidenceId:call.id,evidenceVersion:1,evidenceQuote:"Беседа с Верой",userConfirmed:true});
  expect((await repo.confirmedRelativeConversationPaths({ownerPersonId:self.id,relationKind:"has_sister"})).paths)
    .toHaveLength(1);
  await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[kin.id]);
  expect(await repo.confirmedRelativeConversationPaths({ownerPersonId:self.id,relationKind:"has_sister"}))
    .toEqual({paths:[],truncated:false});
});


test("R3a: one searchMemory route returns only confirmed mother conversation plus proof IDs",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const privateC=await repo.createCollection({name:"Личное",slug:"private",sensitivity:"secret"});
  const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Я",payload:{}});
  const mother=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Ирина",payload:{}});
  const namesake=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Ирина",payload:{}});
  const family=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя мама Ирина"}});
  const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",
    title:"Разговор с Ириной",payload:{body:"Мы созвонились с Ириной вчера"}});
  const other=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",
    title:"Встреча",payload:{body:"Поговорили об Ирине с Сергеем"}});
  const secret=await repo.createEntity({collection_id:privateC.id,domain:"notes",kind:"note",
    title:"Секретная запись",payload:{body:"Личные данные"}});
  const motherProof=await repo.confirmUserRelationProof({
    sourceId:owner.id,sourceVersion:1,targetId:mother.id,targetVersion:1,
    kind:"has_mother",evidenceId:family.id,evidenceVersion:1,
    evidenceQuote:"Моя мама Ирина",userConfirmed:true,
  });
  const talkProof=await repo.confirmUserRelationProof({
    sourceId:call.id,sourceVersion:1,targetId:mother.id,targetVersion:1,
    kind:"participant_of",evidenceId:call.id,evidenceVersion:1,
    evidenceQuote:"Мы созвонились с Ириной вчера",userConfirmed:true,
  });
  const q={ownerPersonId:owner.id,relationKind:"has_mother" as const};
  const hits=await repo.searchMemory("Найди разговор с моей мамой",{
    collectionIds:[c.id,privateC.id],sensitivities:["standard","inherit"],verifiedRelative:q,
  });
  expect(hits.map(h=>h.entity.id)).toEqual([call.id]);
  expect(hits[0].chunk).toContain("созвонились");
  expect(hits[0].proof).toEqual({relativeId:mother.id,
    relationEvidenceId:motherProof.evidenceId,
    participantEvidenceId:talkProof.evidenceId,truncated:false});
  expect(hits.map(h=>h.entity.id)).not.toContain(other.id);
  expect(hits.map(h=>h.entity.id)).not.toContain(secret.id);
  expect(hits.map(h=>h.entity.id)).not.toContain(namesake.id);
  expect(await repo.searchMemory("мама",{
    collectionIds:[privateC.id],verifiedRelative:q,
  })).toEqual([]);
  expect(await repo.searchMemory("мама",{
    collectionIds:[],verifiedRelative:q,
  })).toEqual([]);
  await repo.reviseEntity(family.id,1,{body:"Исправлено"}, "Редакция источника");
  expect(await repo.searchMemory("Найди разговор",{
    verifiedRelative:q,
  })).toEqual([]);
  // Without the strict typed graph filter, the ordinary text search remains
  // independent and may find mere mentions (which it must NOT call proof).
  const ordinary=await repo.searchMemory("Ирина");
  expect(ordinary.some(h=>h.entity.id===other.id)).toBe(true);
  expect(ordinary.every(h=>h.proof===undefined)).toBe(true);
});


test("R2a: retracting one confirmed witness removes only its proof path; CAS undo restores same canonical link",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Семья",slug:"people",sensitivity:"standard"});
  const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const sister=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const note=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"У меня есть сестра Марина"}});
  const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",payload:{body:"Говорил с Мариной по телефону"}});
  const p=await repo.confirmUserRelationProof({sourceId:owner.id,sourceVersion:1,
    targetId:sister.id,targetVersion:1,evidenceId:note.id,evidenceVersion:1,
    kind:"has_sister",evidenceQuote:"У меня есть сестра Марина",userConfirmed:true});
  await repo.confirmUserRelationProof({sourceId:call.id,sourceVersion:1,
    targetId:sister.id,targetVersion:1,evidenceId:call.id,evidenceVersion:1,
    kind:"participant_of",evidenceQuote:"Говорил с Мариной по телефону",userConfirmed:true});
  const q={verifiedRelative:{ownerPersonId:owner.id,relationKind:"has_sister" as const}};
  expect((await repo.searchMemory("с сестрой",q)).map(h=>h.entity.id)).toEqual([call.id]);
  const revoked=await repo.retractRelationWitness({evidenceId:p.evidenceId,expectedVersion:1,userConfirmed:true});
  expect(revoked).toMatchObject({state:"retracted",nextVersion:2});
  expect(await repo.searchMemory("с сестрой",q)).toEqual([]);
  await expect(repo.retractRelationWitness({evidenceId:p.evidenceId,expectedVersion:1,userConfirmed:true}))
    .rejects.toThrow("relational_review_stale");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))!.n).toBe(2);
  const undone=await repo.undoRelationRetraction({evidenceId:p.evidenceId,expectedVersion:2,
    actionId:revoked.actionId,userConfirmed:true});
  expect(undone).toMatchObject({state:"confirmed",nextVersion:3});
  expect((await repo.searchMemory("с сестрой",q)).map(h=>h.entity.id)).toEqual([call.id]);
  await expect(repo.undoRelationRetraction({evidenceId:p.evidenceId,expectedVersion:2,
    actionId:revoked.actionId,userConfirmed:true})).rejects.toThrow("relational_undo_stale");
  const history=await fake.getAllAsync<{action:string;undoes_id:string|null}>(
    "SELECT action,undoes_id FROM memory_review_actions WHERE relation_evidence_id=? ORDER BY expected_version",
    [p.evidenceId]);
  expect(history.map(x=>x.action)).toEqual(["retract","undo"]);
  expect(history[1].undoes_id).toBe(revoked.actionId);
});

test("R2a: after the source is edited/private, undo cannot revive stale or hidden relation evidence",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Семья",slug:"people",sensitivity:"standard"});
  const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const relative=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const note=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя мама Елена"}});
  const p=await repo.confirmUserRelationProof({sourceId:owner.id,sourceVersion:1,
    targetId:relative.id,targetVersion:1,evidenceId:note.id,evidenceVersion:1,
    kind:"has_mother",evidenceQuote:"Моя мама Елена",userConfirmed:true});
  const first=await repo.retractRelationWitness({evidenceId:p.evidenceId,expectedVersion:1,userConfirmed:true});
  await repo.reviseEntity(note.id,1,{body:"Уточнение: другая Елена"},"Исправлено");
  await expect(repo.undoRelationRetraction({evidenceId:p.evidenceId,expectedVersion:2,
    actionId:first.actionId,userConfirmed:true})).rejects.toThrow("relational_source_not_available_or_stale");
  expect((await fake.getFirstAsync<{state:string}>(
    "SELECT state FROM memory_relation_evidence WHERE id=?",[p.evidenceId]))?.state).toBe("retracted");
  expect((await fake.getFirstAsync<{n:number}>(
    "SELECT count(*) AS n FROM memory_review_actions WHERE relation_evidence_id=?",[p.evidenceId]))?.n).toBe(1);
});

test("R2a: relation review refuses non-user changes before any journal writes",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  await expect(repo.retractRelationWitness({evidenceId:"fictive",expectedVersion:1,userConfirmed:false as never}))
    .rejects.toThrow("relational_review_invalid");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(0);
});


test("R2a review history returns bounded retraction and undo actions, never private or edited source history",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 const c=await repo.createCollection({name:"Семья",slug:"people",sensitivity:"standard"});
 const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const ev=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Наташа моя сестра"}});
 const proof=await repo.confirmUserRelationProof({sourceId:a.id,sourceVersion:1,
   targetId:b.id,targetVersion:1,evidenceId:ev.id,evidenceVersion:1,
   kind:"has_sister",evidenceQuote:"Наташа моя сестра",userConfirmed:true});
 const empty=await repo.relationReviewHistory({evidenceId:proof.evidenceId});
 expect(empty.items).toEqual([]);expect(empty.currentState).toBe("confirmed");
 const retract=await repo.retractRelationWitness({evidenceId:proof.evidenceId,expectedVersion:1,userConfirmed:true});
 await repo.undoRelationRetraction({evidenceId:proof.evidenceId,expectedVersion:2,
   actionId:retract.actionId,userConfirmed:true});
 const full=await repo.relationReviewHistory({evidenceId:proof.evidenceId});
 expect(full.items.map(x=>x.action)).toEqual(["undo","retract"]);
 expect(full.decisionVersion).toBe(3);expect(full.currentState).toBe("confirmed");
 expect(full.items[0].undoesId).toBe(retract.actionId);
 const page=await repo.relationReviewHistory({evidenceId:proof.evidenceId,limit:1});
 expect(page.items).toHaveLength(1);expect(page.hasMore).toBe(true);
 await expect(repo.relationReviewHistory({evidenceId:proof.evidenceId,limit:0}))
   .rejects.toThrow("relational_review_limit_invalid");
 await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[ev.id]);
 await expect(repo.relationReviewHistory({evidenceId:proof.evidenceId}))
   .rejects.toThrow("relational_source_not_available_or_stale");
});


test("F1: verified relative search and review history read proof/source/ACL under ONE unlocked SQLCipher transaction",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
 const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const witness=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя мама Ирина"}});
 const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",payload:{body:"Говорил с Ириной"}});
 const p=await repo.confirmUserRelationProof({sourceId:a.id,sourceVersion:1,
   targetId:b.id,targetVersion:1,evidenceId:witness.id,evidenceVersion:1,
   kind:"has_mother",evidenceQuote:"Моя мама Ирина",userConfirmed:true});
 await repo.confirmUserRelationProof({sourceId:call.id,sourceVersion:1,
   targetId:b.id,targetVersion:1,evidenceId:call.id,evidenceVersion:1,
   kind:"participant_of",evidenceQuote:"Говорил с Ириной",userConfirmed:true});
 const events:string[]=[];
 const originalExec=fake.execAsync.bind(fake);
 const originalFirst=fake.getFirstAsync.bind(fake);
 const originalAll=fake.getAllAsync.bind(fake);
 (fake as any).execAsync=async(sql:string)=>{events.push(sql);return originalExec(sql)};
 (fake as any).getFirstAsync=async(sql:string,params?:unknown[])=>{
   events.push(sql);return originalFirst(sql,params as never);
 };
 (fake as any).getAllAsync=async(sql:string,params?:unknown[])=>{
   events.push(sql);return originalAll(sql,params as never);
 };
 const hits=await repo.searchMemory("найти разговор с мамой",{
   verifiedRelative:{ownerPersonId:a.id,relationKind:"has_mother"}});
 expect(hits.map(x=>x.entity.id)).toEqual([call.id]);
 const firstBegin=events.indexOf("BEGIN IMMEDIATE");
 const firstProof=events.findIndex(x=>x.includes("FROM memory_relations r")&&x.includes("memory_relation_evidence"));
 const noteRead=events.findIndex(x=>x.includes("SELECT e.* FROM memory_entities e"));
 const chunkRead=events.findIndex(x=>x.includes("SELECT text FROM memory_chunks"));
 const firstCommit=events.indexOf("COMMIT");
 expect(firstBegin).toBeGreaterThanOrEqual(0);
 expect(firstProof).toBeGreaterThan(firstBegin);
 expect(noteRead).toBeGreaterThan(firstProof);
 expect(chunkRead).toBeGreaterThan(noteRead);
 expect(firstCommit).toBeGreaterThan(chunkRead);
 events.length=0;
 await repo.relationReviewHistory({evidenceId:p.evidenceId});
 const before=events.indexOf("BEGIN IMMEDIATE");
 const acl=events.findIndex(x=>x.includes("SELECT e.id,e.kind,e.domain,e.record_version"));
 const journal=events.findIndex(x=>x.includes("FROM memory_review_actions WHERE target_kind='relation'"));
 const after=events.indexOf("COMMIT");
 expect(before).toBeGreaterThanOrEqual(0);
 expect(acl).toBeGreaterThan(before);
 expect(journal).toBeGreaterThan(acl);
 expect(after).toBeGreaterThan(journal);
 events.length=0;
 await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[witness.id]);
 await expect(repo.relationReviewHistory({evidenceId:p.evidenceId}))
   .rejects.toThrow("relational_source_not_available_or_stale");
 expect(events).toContain("ROLLBACK");
});


test("R2b1: stages exactly one source-quoted pending relation without writing canonical edges",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const people=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const notes=await repo.createCollection({name:"Разговоры",slug:"talks",sensitivity:"standard"});
  const owner=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",title:"Я",payload:{}});
  const irina=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",title:"Ирина",payload:{}});
  const namesake=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",title:"Ирина",payload:{}});
  const proof=await repo.createEntity({collection_id:notes.id,domain:"notes",payload:{body:"Моя мама Ирина"}});
  const request={sourceId:owner.id,sourceVersion:1,targetId:irina.id,targetVersion:1,
    kind:"has_mother" as const,evidenceId:proof.id,evidenceVersion:1,evidenceQuote:"Моя мама Ирина"};
  const once=await repo.stageRelationCandidate(request);
  expect(once).toMatchObject({added:true,status:"pending"});
  expect(await repo.stageRelationCandidate(request)).toMatchObject({
    proposalId:once.proposalId,added:false,status:"pending",
  });
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))?.n).toBe(0);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relation_evidence"))?.n).toBe(0);
  const page=await repo.relationCandidateInbox({collectionId:notes.id});
  expect(page.items).toHaveLength(1);
  expect(page.items[0]).toMatchObject({targetKind:"relation",proposalId:once.proposalId,
    sourceId:owner.id,targetId:irina.id,kind:"has_mother",evidenceQuote:"Моя мама Ирина"});
  expect(page.items[0].targetId).not.toBe(namesake.id);
  expect((await repo.relationCandidateInbox({collectionId:people.id})).items).toEqual([]);
  await expect(repo.stageRelationCandidate({...request,evidenceQuote:"Придуманная цитата"}))
    .rejects.toThrow("relational_evidence_quote_not_found");
  // The single existing confirmation writer supersedes an unresolved candidate.
  await repo.confirmUserRelationProof({...request,userConfirmed:true});
  expect((await repo.relationCandidateInbox({collectionId:notes.id})).items).toEqual([]);
  await expect(repo.stageRelationCandidate(request))
    .rejects.toThrow("relational_candidate_already_confirmed");
  await repo.reviseEntity(proof.id,1,{body:"Другое утверждение"},"Исправление");
  expect((await repo.relationCandidateInbox({collectionId:notes.id})).items).toEqual([]);
  await expect(repo.stageRelationCandidate(request)).rejects.toThrow(
    "relational_source_not_available_or_stale");
  expect((await fake.getFirstAsync<{n:number}>(
    "SELECT count(*) AS n FROM memory_review_proposals"))?.n).toBe(1);
});

test("R2b1: candidate inbox excludes private evidence and cannot reopen a rejected candidate",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const secret=await repo.createCollection({name:"Приватное",slug:"private",sensitivity:"secret"});
  const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const note=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя сестра Света"}});
  const candidate={sourceId:a.id,sourceVersion:1,targetId:b.id,targetVersion:1,
    kind:"has_sister" as const,evidenceId:note.id,evidenceVersion:1,evidenceQuote:"Моя сестра Света"};
  const staged=await repo.stageRelationCandidate(candidate);
  await fake.runAsync("UPDATE memory_review_proposals SET status='rejected' WHERE id=?",[staged.proposalId]);
  expect(await repo.stageRelationCandidate(candidate)).toMatchObject({
    proposalId:staged.proposalId,added:false,status:"rejected",
  });
  expect((await repo.relationCandidateInbox({collectionId:c.id})).items).toEqual([]);
  const hidden=await repo.createEntity({collection_id:secret.id,domain:"notes",payload:{body:"Моя сестра Света"}});
  await expect(repo.stageRelationCandidate({...candidate,evidenceId:hidden.id}))
    .rejects.toThrow("relational_source_not_available_or_stale");
  await expect(repo.relationCandidateInbox({collectionId:secret.id})).resolves.toMatchObject({items:[]});
});


test("R2b1: a new endpoint revision is a new proposal even if quoted source text is unchanged",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
 const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const person=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const source=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя коллега Мария"}});
 const input={sourceId:owner.id,sourceVersion:1,targetId:person.id,targetVersion:1,
   kind:"has_colleague" as const,evidenceId:source.id,evidenceVersion:1,
   evidenceQuote:"Моя коллега Мария"};
 const previous=await repo.stageRelationCandidate(input);
 await repo.reviseEntity(person.id,1,{title:"Мария Петрова"},"Уточнили личность");
 const changed=await repo.stageRelationCandidate({...input,targetVersion:2});
 expect(changed.added).toBe(true);
 expect(changed.proposalId).not.toBe(previous.proposalId);
 const inbox=await repo.relationCandidateInbox({collectionId:c.id});
 expect(inbox.items.map(x=>x.proposalId)).toEqual([changed.proposalId]);
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_review_proposals"))?.n).toBe(2);
});

test("F7: permanent purge of a trashed evidence note with retract→undo journal succeeds under real SQLite FKs",async()=>{
  const {purgeNotes}=require("../note-actions");
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  await fake.execAsync("PRAGMA foreign_keys=ON");
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const person=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const source=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя сестра Маша"}});
  // Pending hypotheses must also cascade safely when this source is
  // explicitly purged; they cannot cause a second undo FK obstruction.
  await repo.stageRelationCandidate({sourceId:owner.id,sourceVersion:1,
    targetId:person.id,targetVersion:1,evidenceId:source.id,evidenceVersion:1,
    kind:"has_sister",evidenceQuote:"Моя сестра Маша"});
  const proof=await repo.confirmUserRelationProof({sourceId:owner.id,sourceVersion:1,
    targetId:person.id,targetVersion:1,evidenceId:source.id,evidenceVersion:1,
    kind:"has_sister",evidenceQuote:"Моя сестра Маша",userConfirmed:true});
  const first=await repo.retractRelationWitness({evidenceId:proof.evidenceId,
    expectedVersion:1,userConfirmed:true});
  await repo.undoRelationRetraction({evidenceId:proof.evidenceId,
    expectedVersion:2,actionId:first.actionId,userConfirmed:true});
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(2);
  await fake.runAsync("UPDATE memory_entities SET record_status='trashed' WHERE id=?",[source.id]);
  await expect(fake.runAsync("DELETE FROM memory_entities WHERE id=?",[source.id]))
    .rejects.toThrow(/FOREIGN KEY constraint failed/);
  const another=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Another"}});
  await expect(purgeNotes(fake as never,[{id:source.id,record_version:1},
    {id:another.id,record_version:999}])).rejects.toThrow("stale_memory_version");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(2);
  await purgeNotes(fake as never,[{id:source.id,record_version:1}]);
  expect(await repo.entity(source.id)).toBeNull();
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(0);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relation_evidence"))?.n).toBe(0);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_proposals"))?.n).toBe(0);
  expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
  expect(await repo.entity(owner.id)).not.toBeNull();
  expect(await repo.entity(person.id)).not.toBeNull();
});

test("R2b2a: rejection and undo are one CAS decision history, not a confirmed relation",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  await fake.execAsync("PRAGMA foreign_keys=ON");
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Я",payload:{}});
  const one=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Мария",payload:{}});
  const sameName=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Мария",payload:{}});
  const evidence=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя коллега Мария"}});
  const input={sourceId:a.id,sourceVersion:1,targetId:one.id,targetVersion:1,
    kind:"has_colleague" as const,evidenceId:evidence.id,evidenceVersion:1,
    evidenceQuote:"Моя коллега Мария"};
  const p=await repo.stageRelationCandidate(input);
  await expect(repo.decideRelationCandidate({proposalId:p.proposalId,expectedVersion:1,
    choice:"reject",userConfirmed:false as never})).rejects.toThrow("relational_candidate_decision_invalid");
  const rejected=await repo.decideRelationCandidate({proposalId:p.proposalId,expectedVersion:1,
    choice:"reject",userConfirmed:true});
  expect(rejected).toMatchObject({status:"rejected",nextVersion:2});
  expect((await repo.relationCandidateInbox({collectionId:c.id})).items).toEqual([]);
  expect((await repo.stageRelationCandidate(input)).status).toBe("rejected");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))?.n).toBe(0);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relation_evidence"))?.n).toBe(0);
  const history=await repo.relationCandidateHistory({proposalId:p.proposalId});
  expect(history.items).toMatchObject([{action:"reject",beforeState:"pending",afterState:"rejected"}]);
  await expect(repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:1,actionId:rejected.actionId,userConfirmed:true}))
    .rejects.toThrow("relational_candidate_undo_stale");
  const undone=await repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:2,actionId:rejected.actionId,userConfirmed:true});
  expect(undone).toMatchObject({status:"pending",nextVersion:3});
  expect((await repo.relationCandidateInbox({collectionId:c.id})).items).toHaveLength(1);
  await expect(repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:3,actionId:rejected.actionId,userConfirmed:true}))
    .rejects.toThrow("relational_candidate_undo_stale");
  const after=await repo.relationCandidateHistory({proposalId:p.proposalId});
  expect(after.items.map(a=>a.action)).toEqual(["undo","reject"]);
  expect((after.items[0]).undoesId).toBe(rejected.actionId);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(2);
  const namesake=await repo.stageRelationCandidate({...input,targetId:sameName.id});
  expect(namesake.proposalId).not.toBe(p.proposalId);
  expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});

test("R2b2a: defer survives staging, stale source/private scope blocks decisions and undo",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const src=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Моя сестра Юля"}});
  const input={sourceId:a.id,sourceVersion:1,targetId:b.id,targetVersion:1,
    kind:"has_sister" as const,evidenceId:src.id,evidenceVersion:1,
    evidenceQuote:"Моя сестра Юля"};
  const p=await repo.stageRelationCandidate(input);
  const deferred=await repo.decideRelationCandidate({proposalId:p.proposalId,
    expectedVersion:1,choice:"defer",userConfirmed:true});
  expect((await repo.stageRelationCandidate(input)).status).toBe("deferred");
  expect((await repo.relationCandidateInbox({collectionId:c.id})).items[0]).toMatchObject({status:"deferred"});
  await expect(repo.decideRelationCandidate({proposalId:p.proposalId,
    expectedVersion:1,choice:"reject",userConfirmed:true}))
    .rejects.toThrow("relational_candidate_decision_stale");
  await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[src.id]);
  await expect(repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:2,actionId:deferred.actionId,userConfirmed:true}))
    .rejects.toThrow("relational_source_not_available_or_stale");
  await expect(repo.relationCandidateHistory({proposalId:p.proposalId}))
    .rejects.toThrow("relational_source_not_available_or_stale");
  expect((await repo.relationCandidateInbox({collectionId:c.id})).items).toEqual([]);
  expect((await fake.getFirstAsync<{r:string}>("SELECT status AS r FROM memory_review_proposals WHERE id=?", [p.proposalId]))?.r)
    .toBe("deferred");
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(1);
  await fake.runAsync("UPDATE memory_entities SET sensitivity='standard' WHERE id=?",[src.id]);
  const next=await repo.decideRelationCandidate({proposalId:p.proposalId,
    expectedVersion:2,choice:"reject",userConfirmed:true});
  await expect(repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:3,actionId:deferred.actionId,userConfirmed:true}))
    .rejects.toThrow("relational_candidate_undo_stale");
  expect(next.status).toBe("rejected");
});

test("R2b2a: hard purge removes candidate undo dependencies, but ordinary trash keeps them",async()=>{
  const {purgeNotes,changeNotes}=require("../note-actions");
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  await fake.execAsync("PRAGMA foreign_keys=ON");
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
  const proof=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Мой друг Артём"}});
  const p=await repo.stageRelationCandidate({sourceId:a.id,sourceVersion:1,
    targetId:b.id,targetVersion:1,evidenceId:proof.id,evidenceVersion:1,
    kind:"has_friend",evidenceQuote:"Мой друг Артём"});
  const choice=await repo.decideRelationCandidate({proposalId:p.proposalId,
    expectedVersion:1,choice:"reject",userConfirmed:true});
  await repo.undoRelationCandidateDecision({proposalId:p.proposalId,
    expectedVersion:2,actionId:choice.actionId,userConfirmed:true});
  await changeNotes(fake as never,"trash",[{id:proof.id,record_version:1}]);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(2);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_proposals"))?.n).toBe(1);
  await purgeNotes(fake as never,[{id:proof.id,record_version:2}]);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_actions"))?.n).toBe(0);
  expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_review_proposals"))?.n).toBe(0);
  expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});

test("R2b2b: accept uses the ONLY canonical confirmed-relation writer and one audit transaction",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 await fake.execAsync("PRAGMA foreign_keys=ON");
 const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
 const me=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Я",payload:{}});
 const lana=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Лана",payload:{}});
 const other=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Лана",payload:{}});
 const note=await repo.createEntity({collection_id:c.id,domain:"notes",
   payload:{body:"Лана моя коллега по проекту"}});
 const request={sourceId:me.id,sourceVersion:1,targetId:lana.id,targetVersion:1,
   evidenceId:note.id,evidenceVersion:1,evidenceQuote:"Лана моя коллега по проекту",
   kind:"has_colleague" as const};
 const staged=await repo.stageRelationCandidate(request);
 const action=await repo.decideRelationCandidate({proposalId:staged.proposalId,
   expectedVersion:1,choice:"accept",userConfirmed:true});
 expect(action).toMatchObject({status:"accepted",nextVersion:2});
 expect(action.confirmedEvidenceId).toBeTruthy();
 expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relations"))?.n).toBe(1);
 expect((await fake.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_relation_evidence"))?.n).toBe(1);
 const journal=await fake.getFirstAsync<{review_proposal_id:string;relation_evidence_id:string;action:string}>(
   "SELECT review_proposal_id,relation_evidence_id,action FROM memory_review_actions WHERE id=?",
   [action.actionId]);
 expect(journal).toMatchObject({review_proposal_id:staged.proposalId,
   relation_evidence_id:action.confirmedEvidenceId,action:"accept"});
 expect((await repo.relationCandidateInbox({collectionId:c.id})).items).toEqual([]);
 await expect(repo.stageRelationCandidate(request)).rejects.toThrow("relational_candidate_already_confirmed");
 // Candidate confirmation must never link another namesake by its title.
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_relations WHERE target_entity_id=?", [other.id]))?.n).toBe(0);
 const undone=await repo.undoRelationCandidateDecision({proposalId:staged.proposalId,
   expectedVersion:2,actionId:action.actionId,userConfirmed:true});
 expect(undone).toMatchObject({status:"pending",nextVersion:3,
   confirmedEvidenceId:action.confirmedEvidenceId});
 expect((await fake.getFirstAsync<{state:string}>(
   "SELECT state FROM memory_relation_evidence WHERE id=?",[action.confirmedEvidenceId]))?.state)
   .toBe("retracted");
 const redone=await repo.decideRelationCandidate({proposalId:staged.proposalId,
   expectedVersion:3,choice:"accept",userConfirmed:true});
 expect(redone).toMatchObject({status:"accepted",nextVersion:4,
   confirmedEvidenceId:action.confirmedEvidenceId});
 expect((await fake.getFirstAsync<{state:string;decision_version:number}>(
   "SELECT state,decision_version FROM memory_relation_evidence WHERE id=?",[action.confirmedEvidenceId])))
   .toMatchObject({state:"confirmed",decision_version:3});
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_relation_evidence"))?.n).toBe(1);
 await expect(repo.undoRelationCandidateDecision({proposalId:staged.proposalId,
   expectedVersion:4,actionId:action.actionId,userConfirmed:true}))
   .rejects.toThrow("relational_candidate_undo_stale");
 expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});

test("R2b2b: independent confirmation races candidate acceptance without a second proof or accepted journal",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 const c=await repo.createCollection({name:"Контакты",slug:"contacts",sensitivity:"standard"});
 const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const note=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Наш учитель Марина"}});
 const request={sourceId:a.id,sourceVersion:1,targetId:b.id,targetVersion:1,
   evidenceId:note.id,evidenceVersion:1,evidenceQuote:"Наш учитель Марина",kind:"has_teacher" as const};
 const p=await repo.stageRelationCandidate(request);
 const proof=await repo.confirmUserRelationProof({...request,userConfirmed:true});
 await expect(repo.decideRelationCandidate({proposalId:p.proposalId,expectedVersion:1,
   choice:"accept",userConfirmed:true})).rejects.toThrow("relational_candidate_already_confirmed");
 expect((await fake.getFirstAsync<{s:string}>(
   "SELECT status AS s FROM memory_review_proposals WHERE id=?", [p.proposalId]))?.s).toBe("pending");
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_review_actions WHERE review_proposal_id=?",[p.proposalId]))?.n).toBe(0);
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_relation_evidence WHERE id=?",[proof.evidenceId]))?.n).toBe(1);
});

test("R2b2c: accepted undo retracts ONLY selected witness, independent proof still confirms relation",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 await fake.execAsync("PRAGMA foreign_keys=ON");
 const c=await repo.createCollection({name:"Семья",slug:"family",sensitivity:"standard"});
 const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const n1=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Мой брат Виктор"}});
 const n2=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Виктор мой брат"}});
 const candidate={sourceId:a.id,sourceVersion:1,targetId:b.id,targetVersion:1,
   evidenceId:n1.id,evidenceVersion:1,evidenceQuote:"Мой брат Виктор",kind:"has_brother" as const};
 const staged=await repo.stageRelationCandidate(candidate);
 const action=await repo.decideRelationCandidate({proposalId:staged.proposalId,
   expectedVersion:1,choice:"accept",userConfirmed:true});
 const independent=await repo.confirmUserRelationProof({...candidate,evidenceId:n2.id,
   evidenceQuote:"Виктор мой брат",userConfirmed:true});
 const undone=await repo.undoRelationCandidateDecision({proposalId:staged.proposalId,
   expectedVersion:2,actionId:action.actionId,userConfirmed:true});
 expect(undone.status).toBe("pending");
 const proofs=await repo.currentConfirmedRelationProofs({sourceId:a.id,kind:"has_brother"});
 expect(proofs.items.map(p=>p.id)).toContain(independent.evidenceId);
 expect(proofs.items.map(p=>p.id)).not.toContain(action.confirmedEvidenceId);
 expect((await fake.getFirstAsync<{n:number}>(
   "SELECT count(*) AS n FROM memory_review_actions WHERE review_proposal_id=?",
   [staged.proposalId]))?.n).toBe(2);
 expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});

test("R2b2c: source edit and later witness retraction block accepted undo safely",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 const c=await repo.createCollection({name:"Работа",slug:"work",sensitivity:"standard"});
 const a=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const b=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const n=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"С Петром работаем вместе"}});
 const input={sourceId:a.id,sourceVersion:1,targetId:b.id,targetVersion:1,
   evidenceId:n.id,evidenceVersion:1,evidenceQuote:"С Петром работаем вместе",kind:"has_colleague" as const};
 const proposed=await repo.stageRelationCandidate(input);
 const accepted=await repo.decideRelationCandidate({proposalId:proposed.proposalId,
   expectedVersion:1,choice:"accept",userConfirmed:true});
 await repo.retractRelationWitness({evidenceId:accepted.confirmedEvidenceId!,
   expectedVersion:1,userConfirmed:true});
 await expect(repo.undoRelationCandidateDecision({proposalId:proposed.proposalId,
   expectedVersion:2,actionId:accepted.actionId,userConfirmed:true}))
   .rejects.toThrow("relational_candidate_undo_stale");
 expect((await fake.getFirstAsync<{s:string}>(
   "SELECT status AS s FROM memory_review_proposals WHERE id=?",[proposed.proposalId]))?.s)
   .toBe("accepted");
 await repo.reviseEntity(n.id,1,{body:"Удалено упоминание"}, "Исправление");
 await expect(repo.relationCandidateHistory({proposalId:proposed.proposalId}))
   .rejects.toThrow("relational_source_not_available_or_stale");
});

test("R3b1: relation→participant returns an actual stored audio original locator, never invented timecode",async()=>{
 const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
 await fake.execAsync("PRAGMA foreign_keys=ON");
 const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
 const owner=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",payload:{}});
 const sister=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Лиза",payload:{}});
 const namesake=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Лиза",payload:{}});
 const kin=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Лиза моя сестра"}});
 const call=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",
   title:"Запись разговора",payload:{body:"Мы разговаривали с Лизой"}});
 const mereMention=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"note",
   title:"Упоминание",payload:{body:"Говорили про Лизу"}});
 await repo.confirmUserRelationProof({sourceId:owner.id,sourceVersion:1,
   targetId:sister.id,targetVersion:1,kind:"has_sister",evidenceId:kin.id,
   evidenceVersion:1,evidenceQuote:"Лиза моя сестра",userConfirmed:true});
 await repo.confirmUserRelationProof({sourceId:call.id,sourceVersion:1,
   targetId:sister.id,targetVersion:1,kind:"participant_of",evidenceId:call.id,
   evidenceVersion:1,evidenceQuote:"Мы разговаривали с Лизой",userConfirmed:true});
 const now="2026-10-28T12:00:00.000Z";
 await fake.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
   ["good-audio",call.id,"разговор.m4a","audio/mp4",6,now]);
 await fake.runAsync("INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)",
   ["good-audio",0,Uint8Array.from([1,2,3]),"abc"]);
 await fake.runAsync("INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)",
   ["good-audio",1,Uint8Array.from([4,5,6]),"def"]);
 await fake.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
   ["incomplete",call.id,"missing.m4a","audio/mp4",20,now]);
 await fake.runAsync("INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)",
   ["incomplete",0,Uint8Array.from([1,2,3]),"abc"]);
 await fake.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
   ["mention-audio",mereMention.id,"не та беседа.m4a","audio/mp4",1,now]);
 await fake.runAsync("INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)",
   ["mention-audio",0,Uint8Array.from([7]),"xyz"]);
 const options={verifiedRelative:{ownerPersonId:owner.id,relationKind:"has_sister" as const}};
 const hits=await repo.searchMemory("Найди разговор с моей сестрой",options);
 expect(hits.map(h=>h.entity.id)).toEqual([call.id]);
 expect(hits[0].originals).toEqual([{
   attachmentId:"good-audio",recordId:call.id,recordVersion:1,
   name:"разговор.m4a",mime:"audio/mp4",size:6,kind:"audio",
   metadataOnly:true,originalPage:null,originalTime:null,
 }]);
 expect(hits[0].proof?.relativeId).toBe(sister.id);
 expect(hits[0].proof?.relativeId).not.toBe(namesake.id);
 const ordinary=await repo.searchMemory("Лизу");
 expect(ordinary.every(hit=>hit.originals===undefined && hit.proof===undefined)).toBe(true);
 await fake.runAsync("DELETE FROM memory_attachment_parts WHERE attachment_id='good-audio' AND ord=1");
 expect((await repo.searchMemory("с сестрой",options))[0]?.originals).toEqual([]);
 await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[kin.id]);
 expect(await repo.searchMemory("с сестрой",options)).toEqual([]);
 expect(await fake.getFirstAsync("PRAGMA foreign_key_check")).toBeNull();
});


test("R3c1/REL-03/SEC-06: a user-selected self person is stable, never inferred from two namesakes",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
  const me=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Мария",payload:{body:"Это я"}});
  const other=await repo.createEntity({collection_id:c.id,domain:"notes",kind:"person",title:"Мария",payload:{body:"Другая Мария"}});
  expect(await repo.profileSelfIdentity()).toEqual({personId:null,bindingVersion:0});
  await expect(repo.chooseProfileSelfIdentity({personId:me.id,expectedBindingVersion:0,expectedPersonVersion:1,userConfirmed:false as never}))
    .rejects.toThrow("profile_self_confirmation_invalid");
  expect(await repo.profileSelfIdentity()).toEqual({personId:null,bindingVersion:0});
  const selected=await repo.chooseProfileSelfIdentity({personId:me.id,expectedBindingVersion:0,expectedPersonVersion:1,userConfirmed:true});
  expect(selected).toEqual({personId:me.id,bindingVersion:1});
  expect((await repo.entitiesByAlias("Мария","person")).length).toBe(2);
  expect(await repo.profileSelfIdentity()).toEqual({personId:me.id,bindingVersion:1});
  await expect(repo.chooseProfileSelfIdentity({personId:other.id,expectedBindingVersion:0,expectedPersonVersion:1,userConfirmed:true}))
    .rejects.toBeInstanceOf(MemoryConflictError);
  expect(await repo.profileSelfIdentity()).toEqual({personId:me.id,bindingVersion:1});
  expect(await repo.chooseProfileSelfIdentity({personId:other.id,expectedBindingVersion:1,expectedPersonVersion:1,userConfirmed:true}))
    .toEqual({personId:other.id,bindingVersion:2});
  expect(await repo.chooseProfileSelfIdentity({personId:null,expectedBindingVersion:2,userConfirmed:true}))
    .toEqual({personId:null,bindingVersion:3});
  await expect(repo.chooseProfileSelfIdentity({personId:me.id,expectedBindingVersion:1,expectedPersonVersion:1,userConfirmed:true}))
    .rejects.toBeInstanceOf(MemoryConflictError);
  expect(await repo.profileSelfIdentity()).toEqual({personId:null,bindingVersion:3});
});

test("R3c1/SEC-06/BKP-07: confidential, archived or stale persons cannot be bound; deletion clears pointer with CAS",async()=>{
  const fake=new FakeSqlite(),repo=new SqliteMemoryRepository(fake as never);
  const open=await repo.createCollection({name:"Общие",slug:"people",sensitivity:"standard"});
  const secret=await repo.createCollection({name:"Секрет",slug:"secret",sensitivity:"secret"});
  const me=await repo.createEntity({collection_id:open.id,domain:"notes",kind:"person",title:"Данила",payload:{}});
  const hidden=await repo.createEntity({collection_id:secret.id,domain:"notes",kind:"person",title:"Данила",payload:{}});
  const note=await repo.createEntity({collection_id:open.id,domain:"notes",kind:"note",title:"Данила",payload:{}});
  const choice=(id:string,version=1)=>({personId:id,expectedPersonVersion:version,expectedBindingVersion:0,userConfirmed:true as const});
  await expect(repo.chooseProfileSelfIdentity(choice(hidden.id))).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.chooseProfileSelfIdentity(choice(note.id))).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.chooseProfileSelfIdentity(choice(me.id,2))).rejects.toBeInstanceOf(MemoryConflictError);
  await repo.setEntityStatus(me.id,1,"archived");
  await expect(repo.chooseProfileSelfIdentity(choice(me.id,2))).rejects.toBeInstanceOf(MemoryConflictError);
  await repo.setEntityStatus(me.id,2,"active");
  await repo.chooseProfileSelfIdentity({...choice(me.id,3)});
  await fake.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",[me.id]);
  expect(await repo.profileSelfIdentity()).toEqual({personId:null,bindingVersion:1});
  await fake.runAsync("DELETE FROM memory_entities WHERE id=?",[me.id]);
  expect(await repo.profileSelfIdentity()).toEqual({personId:null,bindingVersion:1});
  expect(await repo.chooseProfileSelfIdentity({personId:null,expectedBindingVersion:1,userConfirmed:true}))
    .toEqual({personId:null,bindingVersion:1});
});


/**
 * TIME-01/02/03/04/08, CAR-01, SEC-01:
 * use actual SQL schema and one canonical repository rather than a mock temporal
 * reader. These are bounded integration slices, NOT end-to-end chat answers,
 * historical authorization snapshots or physical C2 acceptance.
 */
const boundTime=(date:string,precision:"year"|"day"="day")=>({
  normalized:date,precision,raw:date,anchorDate:null,sourceTimeZone:null,
});
function candidateFromSource(source:{id:string;record_version:number},changes:Partial<import("../temporal-claims").TemporalClaimCandidate>={}):import("../temporal-claims").TemporalClaimCandidate {
  return {
    subjectId:"person-a",predicate:"employment",context:"primary",
    value:"Работа в А",kind:"state",modality:"asserted",negated:false,
    cardinality:"single",occurredOrStarted:boundTime("2021","year"),
    ended:null,endConfirmed:false,recordedAt:"2026-01-01T09:00:00.000Z",
    evidence:{entityId:source.id,recordVersion:source.record_version,
      quote:"С 2021 работаю в А",origin:"direct"},
    ...changes,
  };
}

test("TIME-01/02/08: actual SQL distinguishes valid time, recording cutoff and a backdated source",async()=>{
  const sql=new FakeSqlite(),repo=new SqliteMemoryRepository(sql as never);
  const col=await repo.createCollection({name:"Память",slug:"memory-work",sensitivity:"standard"});
  const a=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Старая работа",
    payload:{body:"С 2021 работаю в А"},sensitivity:"standard"});
  const b=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Новая работа",
    payload:{body:"С 2024 работаю в Б"},sensitivity:"standard"});
  // Synthetic historical installation: both originals existed in local
  // memory before their explicitly recorded knowledge timestamps.
  await sql.runAsync("UPDATE memory_entities SET created_at=? WHERE id=?",["2025-12-20T00:00:00.000Z",a.id]);
  await sql.runAsync("UPDATE memory_entities SET created_at=? WHERE id=?",["2026-08-01T00:00:00.000Z",b.id]);
  const old=await repo.stageTypedTemporalFact(candidateFromSource(a));
  const recent=await repo.stageTypedTemporalFact(candidateFromSource(b,{
    value:"Работа в Б",occurredOrStarted:boundTime("2024","year"),
    recordedAt:"2026-08-15T12:00:00.000Z",
    evidence:{entityId:b.id,recordVersion:b.record_version,quote:"С 2024 работаю в Б",origin:"direct"},
  }));
  expect(old.proposalIds).toHaveLength(0);
  expect(recent.proposalIds).toHaveLength(1);
  // A 2025 request about what was already RECORDED by mid-February must not
  // see the new evidence, even though that evidence describes 2024 validity.
  const knownBefore=await repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:col.id,predicate:"employment",context:"primary",
    validDate:"2025-07-01",knowledgeAt:"2026-02-15T00:00:00.000Z",
  });
  expect(knownBefore.items.map(x=>x.claim.value)).toEqual(["Работа в А"]);
  expect(knownBefore.knowledgeAt).toBe("2026-02-15T00:00:00.000Z");
  expect(knownBefore.verificationScope).toBe("current_source_candidates_only");
  // Counterexample: a recently imported record with a fabricated earlier
  // knowledge_recorded_at cannot appear in a past knowledge snapshot.
  const lateSource=await repo.createEntity({collection_id:col.id,domain:"notes",
    title:"Поздний импорт с задним числом",payload:{body:"Заявление об адресе"}});
  await repo.stageTypedTemporalFact(candidateFromSource(lateSource,{
    predicate:"residence",context:"actual",value:"Город Х",
    recordedAt:"2026-01-10T00:00:00.000Z",
    evidence:{entityId:lateSource.id,recordVersion:1,quote:"Заявление об адресе",origin:"direct"},
  }));
  const forgedPast=await repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:col.id,predicate:"residence",context:"actual",
    validDate:"2025-07-01",knowledgeAt:"2026-02-15T00:00:00.000Z",
  });
  expect(forgedPast.items).toEqual([]);
  const existsToday=await repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:col.id,predicate:"residence",context:"actual",
    validDate:"2025-07-01",
  });
  expect(existsToday.items).toHaveLength(1);
  const all=await repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:col.id,predicate:"employment",context:"primary",
    validDate:"2025-07-01",
  });
  expect(all.items.map(x=>x.claim.value)).toEqual(["Работа в Б","Работа в А"]);
  // Both still fit if the former job was not EXPLICITLY ended. A proposal to
  // review is never proof that only B is true/current.
  expect(all.items.every(x=>x.verification==="candidate_unconfirmed")).toBe(true);
  expect(all.items.every(x=>x.timeFit==="potentially_applicable")).toBe(true);
  const late=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Приказ из архива",
    payload:{body:"Работа в Д закончилась в 2019"},sensitivity:"standard"});
  const oldDocument=await repo.stageTypedTemporalFact(candidateFromSource(late,{
    value:"Историческая работа в Д",occurredOrStarted:boundTime("2019","year"),
    recordedAt:"2026-10-29T12:00:00.000Z",
    evidence:{entityId:late.id,recordVersion:1,quote:"Работа в Д закончилась в 2019",origin:"direct"},
  }));
  expect(oldDocument.proposalIds).toHaveLength(0);
  const history=await repo.temporalKnowledgeHistory({
    subjectId:"person-a",collectionId:col.id,mode:"all",limit:10,
  });
  expect(history.items.map(x=>x.claim.value)).toEqual([
    "Историческая работа в Д","Работа в Б","Город Х","Работа в А",
  ]);
  expect(history.items.every(x=>x.verification==="candidate_unconfirmed")).toBe(true);
  // Editing the source invalidates ONLY that exact evidence revision.
  await repo.reviseEntity(b.id,1,{body:"Исправлено вручную"},"Исправление источника");
  const afterCorrection=await repo.temporalKnowledgeHistory({
    subjectId:"person-a",collectionId:col.id,mode:"all",
  });
  expect(afterCorrection.items.map(x=>x.claim.value)).toEqual([
    "Историческая работа в Д","Город Х","Работа в А",
  ]);
});

test("CAR-01 and TIME-03/04: independent repairs and parallel/planned states survive real SQL search",async()=>{
  const repo=new SqliteMemoryRepository(new FakeSqlite() as never);
  const col=await repo.createCollection({name:"Авто и планы",slug:"car-and-plans",sensitivity:"standard"});
  const first=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Сервис-2025",payload:{body:"Свечи в 2025"}});
  const second=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Сервис-2023",payload:{body:"Свечи в 2023"}});
  const one=await repo.stageTypedTemporalFact(candidateFromSource(first,{
    kind:"event",subjectId:"car-1",predicate:"spark_plugs",context:"engine",
    cardinality:"multiple",value:"Заменены свечи в 2025",
    occurredOrStarted:boundTime("2025-05-02"),
    recordedAt:"2026-03-01T12:00:00.000Z",
    evidence:{entityId:first.id,recordVersion:1,quote:"Свечи в 2025",origin:"direct"},
  }));
  const two=await repo.stageTypedTemporalFact(candidateFromSource(second,{
    kind:"event",subjectId:"car-1",predicate:"spark_plugs",context:"engine",
    cardinality:"multiple",value:"Заменены свечи в 2023",
    occurredOrStarted:boundTime("2023-05-02"),
    recordedAt:"2026-10-29T12:00:00.000Z",
    evidence:{entityId:second.id,recordVersion:1,quote:"Свечи в 2023",origin:"direct"},
  }));
  expect(one.proposalIds).toHaveLength(0);
  expect(two.proposalIds).toHaveLength(0);
  const history=await repo.temporalKnowledgeHistory({
    subjectId:"car-1",collectionId:col.id,mode:"events",
  });
  expect(history.items.map(x=>x.claim.value)).toEqual([
    "Заменены свечи в 2023","Заменены свечи в 2025",
  ]);
  expect(history.items.map(x=>x.claim.occurredOrStarted?.normalized)).toEqual([
    "2023-05-02","2025-05-02",
  ]);
  // Explicit role and modality are source properties, not hints inferred
  // from a note's position in the memory library.
  const part=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Подработка"}});
  const planned=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"План работы"}});
  expect((await repo.stageTypedTemporalFact(candidateFromSource(part,{
    context:"secondary",cardinality:"multiple",value:"Подработка в В",
    evidence:{entityId:part.id,recordVersion:1,quote:"Подработка",origin:"direct"},
  }))).proposalIds).toHaveLength(0);
  expect((await repo.stageTypedTemporalFact(candidateFromSource(planned,{
    modality:"planned",value:"План перейти в Г",
    evidence:{entityId:planned.id,recordVersion:1,quote:"План работы",origin:"direct"},
  }))).proposalIds).toHaveLength(0);
  const states=await repo.temporalKnowledgeHistory({subjectId:"person-a",collectionId:col.id,mode:"states"});
  expect(states.items.map(x=>x.claim.modality)).toContain("planned");
  expect(states.items.map(x=>x.claim.context)).toContain("secondary");
});

test("SEC-01, TIME-08: temporal reader enforces current revision, active status and collection/item ACL",async()=>{
  const repo=new SqliteMemoryRepository(new FakeSqlite() as never);
  const standard=await repo.createCollection({name:"Заметки",slug:"temporal-standard",sensitivity:"standard"});
  const secret=await repo.createCollection({name:"Личное",slug:"temporal-secret",sensitivity:"secret"});
  const visible=await repo.createEntity({collection_id:standard.id,domain:"notes",
    payload:{body:"Живу в городе Б"},sensitivity:"standard"});
  const hidden=await repo.createEntity({collection_id:secret.id,domain:"notes",
    payload:{body:"Личная запись"},sensitivity:"secret"});
  const itemHidden=await repo.createEntity({collection_id:standard.id,domain:"notes",
    payload:{body:"Скрытая запись"},sensitivity:"sensitive"});
  const direct=(source:{id:string;record_version:number})=>candidateFromSource(source,{
    predicate:"residence",context:"actual",value:"Город Б",
    evidence:{entityId:source.id,recordVersion:source.record_version,
      quote:source.id===visible.id?"Живу в городе Б":source.id===hidden.id?"Личная запись":"Скрытая запись",origin:"direct"},
  });
  const ok=await repo.stageTypedTemporalFact(direct(visible));
  expect(ok.reviewScope).toBe("standard");
  expect((await repo.stageTypedTemporalFact(direct(hidden))).reviewScope).toBe("skipped_privacy");
  expect((await repo.stageTypedTemporalFact(direct(itemHidden))).reviewScope).toBe("skipped_privacy");
  const query={subjectId:"person-a",collectionId:standard.id,mode:"states" as const};
  expect((await repo.temporalKnowledgeHistory(query)).items).toHaveLength(1);
  await repo.setEntityStatus(visible.id,1,"archived");
  expect((await repo.temporalKnowledgeHistory(query)).items).toHaveLength(0);
  expect((await repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:standard.id,predicate:"residence",
    context:"actual",validDate:"2025-06-01",
  })).items).toHaveLength(0);
  await expect(repo.temporalCandidatesAtDate({
    subjectId:"person-a",collectionId:standard.id,predicate:"residence",
    context:"actual",validDate:"2025-02-30",
  })).rejects.toThrow("temporal_query_date_invalid");
});


test("TIME-01/08, SAVE-05: historical knowledge replays accepted end and undo without editing current source",async()=>{
  const sql=new FakeSqlite(),repo=new SqliteMemoryRepository(sql as never);
  const col=await repo.createCollection({name:"Работа",slug:"work-as-of",sensitivity:"standard"});
  const a=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Работа в А"}});
  const b=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Работа в Б"}});
  // Both sources were saved before the claimed knowledge timestamps.
  for(const id of [a.id,b.id])
    await sql.runAsync("UPDATE memory_entities SET created_at=? WHERE id=?",
      ["2025-12-01T00:00:00.000Z",id]);
  await repo.stageTypedTemporalFact(candidateFromSource(a,{
    value:"Работа в А",
    recordedAt:"2026-01-10T00:00:00.000Z",
    evidence:{entityId:a.id,recordVersion:1,quote:"Работа в А",origin:"direct"},
  }));
  const proposed=await repo.stageTypedTemporalFact(candidateFromSource(b,{
    value:"Работа в Б",occurredOrStarted:boundTime("2024","year"),
    recordedAt:"2026-02-10T00:00:00.000Z",
    evidence:{entityId:b.id,recordVersion:1,quote:"Работа в Б",origin:"direct"},
  }));
  expect(proposed.proposalIds).toHaveLength(1);
  const query={subjectId:"person-a",collectionId:col.id,predicate:"employment",context:"primary",
    validDate:"2025-07-01"};
  const before=await repo.temporalCandidatesAtDate({...query,knowledgeAt:"2026-03-01T00:00:00.000Z"});
  expect(before.items.map(x=>x.timeFit)).toEqual(["potentially_applicable","potentially_applicable"]);
  const accepted=await repo.decideTemporalChange({
    proposalId:proposed.proposalIds[0],expectedProposalVersion:1,
    expectedPreviousClaimVersion:1,expectedIncomingClaimVersion:1,
    choice:"accept",confirmedEnd:boundTime("2024-01-31"),
  });
  expect((await repo.temporalCandidatesAtDate(query)).items.map(x=>x.timeFit))
    .toEqual(["potentially_applicable","outside_date"]);
  // A current confirmation made in October cannot appear as if PersAI
  // already knew it in March. Preserve earlier open-state uncertainty.
  const historical=await repo.temporalCandidatesAtDate({...query,knowledgeAt:"2026-03-01T00:00:00.000Z"});
  expect(historical.items.map(x=>x.timeFit)).toEqual([
    "potentially_applicable","potentially_applicable",
  ]);
  expect(historical.items.every(x=>x.verification==="candidate_unconfirmed")).toBe(true);
  // Simulate a recorded June confirmation, then exercise real undo CAS;
  // an August query must still see the accepted end even after the undo.
  await sql.runAsync("UPDATE memory_temporal_decisions SET created_at=? WHERE id=?",
    ["2026-06-01T12:00:00.000Z",accepted.decisionId]);
  const undone=await repo.undoTemporalChange({
    proposalId:proposed.proposalIds[0],decisionId:accepted.decisionId,
    expectedProposalVersion:accepted.nextProposalVersion,
    expectedPreviousClaimVersion:2,expectedIncomingClaimVersion:1,
  });
  expect(undone.nextProposalVersion).toBe(3);
  expect((await repo.temporalCandidatesAtDate({...query,
    knowledgeAt:"2026-08-01T00:00:00.000Z"})).items.map(x=>x.timeFit))
    .toEqual(["potentially_applicable","outside_date"]);
  expect((await repo.temporalCandidatesAtDate({...query,
    knowledgeAt:"2026-03-01T00:00:00.000Z"})).items.map(x=>x.timeFit))
    .toEqual(["potentially_applicable","potentially_applicable"]);
  expect((await repo.temporalCandidatesAtDate(query)).items.map(x=>x.timeFit))
    .toEqual(["potentially_applicable","potentially_applicable"]);
  // No historical replay may override current ACL/revision checks.
  await repo.setEntityStatus(a.id,1,"archived");
  const hidden=await repo.temporalCandidatesAtDate({...query,
    knowledgeAt:"2026-08-01T00:00:00.000Z"});
  expect(hidden.items.map(x=>x.claim.value)).toEqual(["Работа в Б"]);
});

test("TIME-08/SEC-08: as-of source, ACL and decision replay share one unlocked snapshot",async()=>{
  const sql=new FakeSqlite(),repo=new SqliteMemoryRepository(sql as never);
  const col=await repo.createCollection({name:"События",slug:"asof-atomic",sensitivity:"standard"});
  const source=await repo.createEntity({collection_id:col.id,domain:"notes",
    payload:{body:"Работал в А"}});
  const candidate=candidateFromSource(source,{
    recordedAt:"2026-10-29T08:00:00.000Z",
    evidence:{entityId:source.id,recordVersion:1,quote:"Работал в А",origin:"direct"},
  });
  await repo.stageTypedTemporalFact(candidate);
  const baseline=sql.transactionStatements.length;
  const query={subjectId:"person-a",collectionId:col.id,
    predicate:"employment",context:"primary",validDate:"2025-07-01",
    knowledgeAt:"2099-10-29T10:00:00.000Z"};
  const page=await repo.temporalCandidatesAtDate(query);
  expect(page.items).toHaveLength(1);
  expect(page.verificationScope).toBe("current_source_candidates_only");
  expect(sql.transactionStatements.slice(baseline)).toEqual(["BEGIN IMMEDIATE","COMMIT"]);
  const before=sql.transactionStatements.length;
  await expect(repo.temporalCandidatesAtDate({...query,validDate:"2026-02-30"}))
    .rejects.toThrow("temporal_query_date_invalid");
  expect(sql.transactionStatements.slice(before)).toEqual(["BEGIN IMMEDIATE","ROLLBACK"]);
  // Validation failure must not poison the next read lease.
  expect((await repo.temporalCandidatesAtDate(query)).items).toHaveLength(1);
});


test("natural user difficulty does not force a literal negation into FTS evidence", async () => {
  const repo = new SqliteMemoryRepository(new FakeSqlite() as never);
  const col = await repo.createCollection({ name: "Вещи", slug: "home-tools", sensitivity: "standard" });
  const drill = await repo.createEntity({ collection_id: col.id, domain: "notes",
    title: "Шуруповёрт", payload: { body: "Шуруповёрт Бирма хранится в кладовке, стеллаж Б, нижняя полка." } });
  const hits = await repo.searchMemory("Не могу найти шуруповёрт. Куда положил?", {
    collectionIds: [col.id], sensitivities: ["standard", "inherit"],
  });
  expect(hits.map(hit => hit.entity.id)).toContain(drill.id);
});

test("C3: card saves type, names, user words and content as one entity version", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const c = await repo.createCollection({ name: "People", slug: "people", sensitivity: "standard" });
  const first = await repo.createEntity(
    { collection_id: c.id, domain: "notes", payload: { title: "Елизавета", body: "Сестра" } },
    undefined, { kind: "person", aliases: ["Лиза", " лиза ", "Лизавета"], userTerms: ["сестра", "семья"] });
  expect(first.kind).toBe("person");
  expect(first.record_version).toBe(1);
  expect(await repo.aliases(first.id)).toEqual(["Лиза", "Лизавета"]);
  expect((await repo.indexTerms(first.id)).find(x => x.source === "user")?.terms).toEqual(["сестра", "семья"]);
  const edited = await repo.reviseEntity(
    first.id, 1, { title: "Лиза", body: "Переехала" }, "Правка карточки", c.id, undefined, undefined,
    { kind: "fact", aliases: ["Лизонька"], userTerms: ["переезд"] });
  expect(edited.record_version).toBe(2);
  expect(edited.kind).toBe("fact");
  expect(await repo.aliases(first.id)).toEqual(["Лизонька"]);
  expect((await repo.indexTerms(first.id)).find(x => x.source === "user")?.terms).toEqual(["переезд"]);
  expect((await repo.revisions("entity", first.id)).map(x => x.version)).toEqual([2]);
  expect((await repo.entity(first.id))?.payload.body).toBe("Переехала");
  expect((await repo.searchNotes("Лизонька"))[0]?.id).toBe(first.id);
  expect(await repo.searchNotes("Лизавета")).toEqual([]);
});

test("C3: card edit rolls back everything when metadata SQL fails after entity UPDATE", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const c = await repo.createCollection({ name: "Notes", slug: "notes", sensitivity: "standard" });
  const old = await repo.createEntity(
    { collection_id: c.id, domain: "notes", payload: { title: "Старая", body: "Оригинал" } },
    undefined, { kind: "note", aliases: ["Первое имя"], userTerms: ["старое"] });
  fake.failOnAliasInsert = true;
  await expect(repo.reviseEntity(old.id, 1, { title: "Новая", body: "Изменение" },
    "Попытка изменить", c.id, undefined, undefined,
    { kind: "document", aliases: ["Новое имя"], userTerms: ["новое"] })).rejects.toThrow("injected_alias_failure");
  fake.failOnAliasInsert = false;
  const found = await repo.entity(old.id);
  expect(found?.record_version).toBe(1);
  expect(found?.kind).toBe("note");
  expect(found?.title).toBe("Старая");
  expect(found?.payload.body).toBe("Оригинал");
  expect(await repo.aliases(old.id)).toEqual(["Первое имя"]);
  expect((await repo.indexTerms(old.id)).find(x => x.source === "user")?.terms).toEqual(["старое"]);
  expect(await repo.revisions("entity", old.id)).toEqual([]);
  expect((await repo.searchNotes("Первое имя"))[0]?.id).toBe(old.id);
  expect(await repo.searchNotes("Новое имя")).toEqual([]);
  await expect(repo.reviseEntity(old.id, 2, { title: "Новая" }, "stale")).rejects.toBeInstanceOf(MemoryConflictError);
});

test("C3: invalid names and failed creation never leave a partial note", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const c = await repo.createCollection({ name: "Notes", slug: "notes", sensitivity: "standard" });
  const fields = { kind: "note" as const, aliases: ["z".repeat(81)], userTerms: ["foo"] };
  await expect(repo.createEntity({ collection_id: c.id, domain: "notes", payload: { title: "Не сохранять" } },
    undefined, fields)).rejects.toThrow("invalid_memory_alias");
  fake.failOnAliasInsert = true;
  await expect(repo.createEntity({ collection_id: c.id, domain: "notes", payload: { title: "Отмена" } },
    undefined, { kind: "note", aliases: ["ошибка"], userTerms: [] })).rejects.toThrow("injected_alias_failure");
  fake.failOnAliasInsert = false;
  expect((await repo.entities()).items).toEqual([]);
});

test("C3: card and batch archive share one durable notes journal and undo", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const c = await repo.createCollection({ name: "Documents", slug: "documents", sensitivity: "standard" });
  const n = await repo.createEntity({ collection_id: c.id, domain: "notes", title: "Гарантия", payload: { body: "До 2030" } });
  const archived = await repo.setEntityStatus(n.id, n.record_version, "archived");
  expect(archived.record_status).toBe("archived");
  expect(archived.record_version).toBe(n.record_version + 1);
  const token = await repo.lastNoteOperation();
  expect(token).toMatch(/^notes:archive:/);
  const revisions = await repo.revisions("entity", n.id);
  expect(revisions).toHaveLength(1);
  expect(revisions[0].reason).toBe(token);
  expect(noteHistoryLabel(token)).toBe("Перенос в архив");
  expect((await repo.searchNotes("гарантия"))).toHaveLength(0);
  await new SqliteMemoryRepository(db as never).undoNotes(token);
  expect((await repo.entity(n.id))?.record_status).toBe("active");
  expect((await repo.searchNotes("гарантия"))[0]?.id).toBe(n.id);
  expect(await repo.lastNoteOperation()).toBe("");
  expect(noteHistoryLabel("Отмена " + token)).toBe("Отмена: перенос в архив");
  await expect(repo.undoNotes(token)).rejects.toBeInstanceOf(MemoryConflictError);
  const current = (await repo.entity(n.id))!;
  const batch = await repo.changeNotes("archive", [{ id: n.id, record_version: current.record_version }]);
  expect(await repo.lastNoteOperation()).toBe(batch);
  const restored = await repo.setEntityStatus(n.id, current.record_version + 1, "active");
  expect(restored.record_status).toBe("active");
  expect(await repo.lastNoteOperation()).toMatch(/^notes:unarchive:/);
});

test("C3: archive CAS rejects stale and later edits prevent unsafe undo", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const c = await repo.createCollection({ name: "Notes", slug: "notes", sensitivity: "standard" });
  const n = await repo.createEntity({ collection_id: c.id, domain: "notes", payload: { body: "История" } });
  await expect(repo.setEntityStatus(n.id, 99, "archived")).rejects.toBeInstanceOf(MemoryConflictError);
  expect(await repo.lastNoteOperation()).toBe("");
  const archived = await repo.setEntityStatus(n.id, 1, "archived");
  const token = await repo.lastNoteOperation();
  await expect(repo.setEntityStatus(n.id, archived.record_version, "archived")).rejects.toThrow("Статус записи изменился");
  await repo.reviseEntity(n.id, archived.record_version, { body: "Исправленная история" }, "Поправка после архива");
  await expect(repo.undoNotes(token)).rejects.toBeInstanceOf(MemoryConflictError);
  expect((await repo.entity(n.id))?.record_status).toBe("archived");
  expect((await repo.entity(n.id))?.payload.body).toBe("Исправленная история");
});

test("C3-3: card and standalone edits preserve the same user metadata across FTS rebuild", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const c = await repo.createCollection({ name: "Рецепты", slug: "recipes", sensitivity: "standard" });
  const first = await repo.createEntity({
    collection_id: c.id, domain: "notes", title: "Завтрак", payload: { title: "Завтрак", body: "Приготовить утром" },
  }, undefined, { kind: "note", aliases: ["Быстрый омлет", " быстрый  омлет "], userTerms: ["яйца"] });
  expect(await repo.aliases(first.id)).toEqual(["Быстрый омлет"]);
  expect((await repo.indexTerms(first.id)).find(x => x.source === "user")?.terms).toEqual(["яйца"]);
  await repo.setIndexTerms(first.id, ["полезный"], "model:manual");
  expect((await repo.searchNotes("полезный"))[0]?.id).toBe(first.id);

  expect(await repo.setAliases(first.id, ["Глазунья", "глазунья", "Сытный завтрак"]))
    .toEqual(["Глазунья", "Сытный завтрак"]);
  await repo.setIndexTerms(first.id, ["перекус"], "user");
  expect((await repo.indexTerms(first.id)).find(x => x.source === "model:manual")?.terms)
    .toEqual(["полезный"]);
  await reindexAll(fake as never);
  expect((await repo.searchNotes("Глазунья"))[0]?.id).toBe(first.id);
  expect((await repo.searchNotes("перекус"))[0]?.id).toBe(first.id);
  expect(await repo.searchNotes("яйца")).toEqual([]);

  const edited = await repo.reviseEntity(first.id, first.record_version,
    { title: "Завтрак", body: "Приготовить утром" }, "Одна карточка", c.id, undefined, undefined,
    { kind: "note", aliases: ["Завтрак на скорую руку"], userTerms: ["быстро"] });
  expect(edited.record_version).toBe(2);
  await reindexAll(fake as never);
  expect((await repo.searchNotes("быстро"))[0]?.id).toBe(first.id);
  expect((await repo.searchNotes("Завтрак на скорую руку"))[0]?.id).toBe(first.id);
  expect(await repo.searchNotes("Глазунья")).toEqual([]);
  // Model enrichment belongs to its earlier record version; do not promote it.
  expect((await repo.indexTerms(first.id)).find(x => x.source === "model:manual")?.terms)
    .toEqual(["полезный"]);
  expect(await repo.searchNotes("полезный")).toEqual([]);
});

test("C3-3: standalone alias edit rolls back old names and FTS if insertion fails", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const c = await repo.createCollection({ name: "Люди", slug: "people", sensitivity: "standard" });
  const n = await repo.createEntity({ collection_id: c.id, domain: "notes",
    title: "Сосед", payload: { title: "Сосед", body: "Адрес" } },
    undefined, { kind: "person", aliases: ["Николай"], userTerms: ["соседство"] });
  fake.failOnAliasInsert = true;
  await expect(repo.setAliases(n.id, ["Коля"])).rejects.toThrow("injected_alias_failure");
  fake.failOnAliasInsert = false;
  expect(await repo.aliases(n.id)).toEqual(["Николай"]);
  expect((await repo.searchNotes("Николай"))[0]?.id).toBe(n.id);
  expect(await repo.searchNotes("Коля")).toEqual([]);
  expect((await repo.indexTerms(n.id)).find(x => x.source === "user")?.terms)
    .toEqual(["соседство"]);
});

test("MSG-6.C8: imported Share replay, original owners, provenance, tags and search survive merge then undo",async()=>{
  const db=new FakeSqlite(), repo=new SqliteMemoryRepository(db as never);
  const col=await repo.createCollection({name:"Импорт",slug:"incoming-msg6c8",sensitivity:"standard"});
  const main=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Главная",
    payload:{body:"Свой текст",tags:["важное"]}});
  const shared=await repo.createEntity({collection_id:col.id,domain:"notes",title:"Получено",
    payload:{body:"Оригинал Share",tags:["рецепты"],source_url:"https://t.me/test/123",
      source_text_coverage:"telegram_post_text_only"},source_ref:"android-share"});
  await db.runAsync("INSERT INTO memory_received_shares(fingerprint,entity_id) VALUES (?,?)",
    ["share-fingerprint-123",shared.id]);
  await db.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
    ["original-123",shared.id,"InvoiceOriginal2026.pdf","application/pdf",4,"2026-11-08T00:00:00Z"]);
  const token=await repo.changeNotes("merge",[main,shared]);
  const merged=(await repo.entity(main.id))!;
  expect(merged.record_status).toBe("active");
  expect(merged.payload.tags).toEqual(["важное","рецепты"]);
  expect((merged.payload.merged_sources as any[])[1]).toMatchObject({
    id:shared.id,source_ref:"android-share",collection_id:col.id,
    attachment_ids:["original-123"],payload:{source_url:"https://t.me/test/123"}});
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_received_shares WHERE fingerprint=?",
    ["share-fingerprint-123"]))?.entity_id).toBe(main.id);
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_attachments WHERE id=?",
    ["original-123"]))?.entity_id).toBe(main.id);
  expect((await repo.searchNotes("InvoiceOriginal2026")).map(x=>x.id)).toContain(main.id);
  expect((await repo.searchNotes("Оригинал")).map(x=>x.id)).toContain(main.id);
  await repo.undoNotes(token);
  const restored=(await repo.entity(shared.id))!;
  expect(restored.record_status).toBe("active");
  expect(restored.payload.source_url).toBe("https://t.me/test/123");
  expect((await repo.entity(main.id))?.payload.tags).toEqual(["важное"]);
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_received_shares WHERE fingerprint=?",
    ["share-fingerprint-123"]))?.entity_id).toBe(shared.id);
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_attachments WHERE id=?",
    ["original-123"]))?.entity_id).toBe(shared.id);
  expect((await repo.searchNotes("InvoiceOriginal2026")).map(x=>x.id)).toEqual([shared.id]);
});

test("MSG-6.C8: undo cannot steal a moved original or silently restore a missing Share receipt",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const c=await repo.createCollection({name:"Notes",slug:"notes-msg6c8"});
  const first=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"A"}});
  const second=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"B"}});
  const other=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Other"}});
  await db.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
    ["attachment-from-second",second.id,"source.jpg","image/jpeg",2,"now"]);
  await db.runAsync("INSERT INTO memory_received_shares(fingerprint,entity_id) VALUES (?,?)",
    ["second-receipt",second.id]);
  const token=await repo.changeNotes("merge",[first,second]);
  await db.runAsync("UPDATE memory_attachments SET entity_id=? WHERE id=?",
    [other.id,"attachment-from-second"]);
  await expect(repo.undoNotes(token)).rejects.toThrow("merge_undo_source_changed");
  expect((await repo.entity(second.id))?.record_status).toBe("superseded");
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_received_shares WHERE fingerprint='second-receipt'"))?.entity_id).toBe(first.id);
  await db.runAsync("UPDATE memory_attachments SET entity_id=? WHERE id=?",
    [first.id,"attachment-from-second"]);
  await db.runAsync("DELETE FROM memory_received_shares WHERE fingerprint=?",["second-receipt"]);
  await expect(repo.undoNotes(token)).rejects.toThrow("merge_undo_source_changed");
  expect((await repo.entity(second.id))?.record_status).toBe("superseded");
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_attachments WHERE id='attachment-from-second'"))?.entity_id).toBe(first.id);
});

test("MSG-6.C8: superseding a source with links, observations or temporal evidence is rejected before any write",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const c=await repo.createCollection({name:"Notes",slug:"guard-msg6c8"});
  const target=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Main"}});
  const linked=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"Person link"}});
  await db.runAsync("INSERT INTO memory_relations(id,source_entity_id,target_entity_id,kind,created_at) VALUES (?,?,?,?,?)",
    ["merge-rel",linked.id,target.id,"about","now"]);
  await expect(repo.changeNotes("merge",[target,linked])).rejects.toThrow("merge_source_has_links_review_required");
  expect((await repo.entity(linked.id))?.record_status).toBe("active");
  await db.runAsync("DELETE FROM memory_relations WHERE id=?",["merge-rel"]);
  await db.runAsync("INSERT INTO memory_observations(id,entity_id,kind,payload_json,occurred_at,created_at) VALUES (?,?,?,?,?,?)",
    ["obs",linked.id,"note",JSON.stringify({body:"linked fact"}),"now","now"]);
  await expect(repo.changeNotes("merge",[target,linked])).rejects.toThrow("merge_source_has_links_review_required");
  await db.runAsync("DELETE FROM memory_observations WHERE id=?",["obs"]);
  await db.runAsync("INSERT INTO memory_temporal_claims(id,entity_id,source_record_version,predicate,context,value,temporal_kind,modality,negated,cardinality,end_confirmed,knowledge_recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    ["claim",linked.id,1,"owns","family","house","state","asserted",0,"single",0,"now"]);
  await expect(repo.changeNotes("merge",[target,linked])).rejects.toThrow("merge_source_has_links_review_required");
  expect((await repo.entity(target.id))?.payload.body).toBe("Main");
});

test("MSG-6.C8: merging over 12 distinct tags aborts, without overwriting either note or Share ownership",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const c=await repo.createCollection({name:"Notes",slug:"tags-guard-msg6c8"});
  const first=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{
    body:"original",tags:["a","b","c","d","e","f","g"]}});
  const second=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{
    body:"source",tags:["h","i","j","k","l","m"]}});
  await db.runAsync("INSERT INTO memory_received_shares(fingerprint,entity_id) VALUES (?,?)",
    ["source-replay",second.id]);
  await expect(repo.changeNotes("merge",[first,second])).rejects.toThrow("merge_too_many_tags_review_required");
  expect((await repo.entity(first.id))?.record_version).toBe(1);
  expect((await repo.entity(second.id))?.record_status).toBe("active");
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_received_shares WHERE fingerprint='source-replay'"))?.entity_id).toBe(second.id);
});

test("MSG-6.C8: an older merge journal without Share receipts remains safely undoable after upgrade",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const col=await repo.createCollection({name:"Legacy",slug:"legacy-merge-msg6c8"});
  const main=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Main"}});
  const oldSource=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"Original"}});
  await db.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
    ["legacy-photo",oldSource.id,"legacy.jpg","image/jpeg",4,"now"]);
  const token=await repo.changeNotes("merge",[main,oldSource]);
  // Exactly the old journal shape: attachmentIds but no shareFingerprints,
  // and merged_sources had no immutable attachment_id field before C8.
  for(const id of [main.id,oldSource.id]){
    const revision=await db.getFirstAsync<any>("SELECT before_json FROM memory_revisions WHERE reason=? AND entity_id=?",
      [token,id]);
    const before=JSON.parse(revision.before_json);
    delete before.shareFingerprints;
    await db.runAsync("UPDATE memory_revisions SET before_json=? WHERE reason=? AND entity_id=?",
      [JSON.stringify(before),token,id]);
  }
  const raw=await db.getFirstAsync<any>("SELECT payload_json FROM memory_entities WHERE id=?",[main.id]);
  const payload=JSON.parse(raw.payload_json);
  for(const origin of payload.merged_sources) delete origin.attachment_ids;
  await db.runAsync("UPDATE memory_entities SET payload_json=? WHERE id=?",
    [JSON.stringify(payload),main.id]);
  await repo.undoNotes(token);
  expect((await repo.entity(oldSource.id))?.record_status).toBe("active");
  expect((await db.getFirstAsync<any>("SELECT entity_id FROM memory_attachments WHERE id='legacy-photo'"))?.entity_id)
    .toBe(oldSource.id);
});

test("MSG-6.C8: an incomplete new Share journal is not misclassified as legacy",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const col=await repo.createCollection({name:"Fresh",slug:"fresh-merge-msg6c8"});
  const a=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"A"}});
  const b=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"B"}});
  const token=await repo.changeNotes("merge",[a,b]);
  const r=await db.getFirstAsync<any>("SELECT before_json FROM memory_revisions WHERE reason=? AND entity_id=?",[token,b.id]);
  const before=JSON.parse(r.before_json); delete before.shareFingerprints;
  await db.runAsync("UPDATE memory_revisions SET before_json=? WHERE reason=? AND entity_id=?",
    [JSON.stringify(before),token,b.id]);
  await expect(repo.undoNotes(token)).rejects.toThrow("merge_undo_source_changed");
  expect((await repo.entity(b.id))?.record_status).toBe("superseded");
});

test("MSG-6.C8: user-owned aliases, manual search terms and protected sources cannot be silently superseded",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const col=await repo.createCollection({name:"Users",slug:"alias-guard-msg6c8"});
  const a=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"A"}});
  const b=await repo.createEntity({collection_id:col.id,domain:"notes",payload:{body:"B"}});
  await db.runAsync("INSERT INTO memory_aliases(entity_id,alias,normalized) VALUES (?,?,?)",
    [b.id,"Завещание","завещание"]);
  await expect(repo.changeNotes("merge",[a,b])).rejects.toThrow("merge_source_has_links_review_required");
  await db.runAsync("DELETE FROM memory_aliases WHERE entity_id=?",[b.id]);
  await db.runAsync("INSERT INTO memory_index_terms(entity_id,terms,source,created_at) VALUES (?,?,?,?)",
    [b.id,"страховка","user","now"]);
  await expect(repo.changeNotes("merge",[a,b])).rejects.toThrow("merge_source_has_links_review_required");
  await db.runAsync("DELETE FROM memory_index_terms WHERE entity_id=?",[b.id]);
  await db.runAsync("INSERT INTO memory_cleanup_preferences(entity_id,guard,version,updated_at) VALUES (?,?,?,?)",
    [b.id,"pinned",1,"now"]);
  await expect(repo.changeNotes("merge",[a,b])).rejects.toThrow("merge_source_has_links_review_required");
  expect((await repo.entity(b.id))?.record_status).toBe("active");
});


test("v19 collections support unlimited nesting, safe reparenting, and stable note IDs", async () => {
  const fake = new FakeSqlite();
  await fake.execAsync("PRAGMA foreign_keys=ON");
  const repo = new SqliteMemoryRepository(fake as never);
  const root = await repo.createCollection({name:"ИИ",slug:"ai",sensitivity:"standard"});
  const training = await repo.createCollection({name:"Обучение",slug:"training",parentId:root.id});
  const skills = await repo.createCollection({name:"Скиллы",slug:"skills",parentId:training.id});
  const note = await repo.createEntity({collection_id:skills.id,domain:"notes",title:"Курс",payload:{body:"Материал"}});
  expect((await repo.listCollections()).find(c=>c.id===skills.id)?.parent_id).toBe(training.id);
  await expect(repo.moveCollection(root.id,skills.id)).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.moveCollection(root.id,root.id)).rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.moveCollection(training.id,"missing")).rejects.toBeInstanceOf(MemoryAccessError);
  expect((await repo.listCollections()).find(c=>c.id===root.id)?.parent_id).toBeNull();
  await repo.moveCollection(skills.id,root.id);
  expect((await repo.listCollections()).find(c=>c.id===skills.id)?.parent_id).toBe(root.id);
  expect(await repo.entity(note.id)).toMatchObject({id:note.id,collection_id:skills.id,record_version:1});
});

test("a child cannot downgrade sensitivity by creating or moving under a protected parent", async () => {
  const fake = new FakeSqlite();
  const repo = new SqliteMemoryRepository(fake as never);
  const privateParent = await repo.createCollection({name:"Личное",slug:"private",sensitivity:"sensitive"});
  const publicParent = await repo.createCollection({name:"Обычное",slug:"public",sensitivity:"standard"});
  await expect(repo.createCollection({name:"Открытый",slug:"bad",sensitivity:"standard",parentId:privateParent.id}))
    .rejects.toBeInstanceOf(MemoryAccessError);
  const child = await repo.createCollection({name:"Личное 2",slug:"private-child",parentId:privateParent.id});
  expect(child.sensitivity).toBe("sensitive");
  await expect(repo.moveCollection(child.id,publicParent.id)).rejects.toBeInstanceOf(MemoryAccessError);
  expect((await repo.listCollections()).find(c=>c.id===child.id)?.parent_id).toBe(privateParent.id);
});


test("agent section-delete canonical writer refuses descendants, all note statuses and built-ins", async()=>{
  const db=new FakeSqlite();
  await db.execAsync("PRAGMA foreign_keys=ON");
  const repo=new SqliteMemoryRepository(db as never);
  const builtin=await repo.createCollection({name:"Заметки",slug:"notes",sensitivity:"standard"});
  const root=await repo.createCollection({name:"ИИ",slug:"section-ai",sensitivity:"standard"});
  const child=await repo.createCollection({name:"Обучение",slug:"section-training",parentId:root.id});
  await expect(repo.deleteEmptyCollection(root.id,root.created_at,null))
    .rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.deleteEmptyCollection(builtin.id,builtin.created_at,null))
    .rejects.toBeInstanceOf(MemoryAccessError);
  const note=await repo.createEntity({collection_id:child.id,domain:"notes",
    title:"Не удалять",payload:{body:"Нельзя потерять"}});
  await repo.setEntityStatus(note.id,note.record_version,"archived");
  await expect(repo.deleteEmptyCollection(child.id,child.created_at,root.id))
    .rejects.toBeInstanceOf(MemoryConflictError);
  expect((await repo.entity(note.id))?.title).toBe("Не удалять");
  await db.runAsync("DELETE FROM memory_entities WHERE id=?",[note.id]);
  await expect(repo.deleteEmptyCollection(child.id,child.created_at,null))
    .rejects.toBeInstanceOf(MemoryConflictError);
  await repo.deleteEmptyCollection(child.id,child.created_at,root.id);
  expect((await repo.listCollections()).some(c=>c.id===child.id)).toBe(false);
  await repo.deleteEmptyCollection(root.id,root.created_at,null);
  expect((await repo.listCollections()).some(c=>c.id===root.id)).toBe(false);
});

test("new sections reject duplicate sibling labels but permit equal names in separate parents",async()=>{
  const db=new FakeSqlite();
  const repo=new SqliteMemoryRepository(db as never);
  const a=await repo.createCollection({name:"ИИ",slug:"section-ai",sensitivity:"standard"});
  const b=await repo.createCollection({name:"Работа",slug:"section-work",sensitivity:"standard"});
  await repo.createCollection({name:"Обучение",slug:"section-learning",parentId:a.id});
  await expect(repo.createCollection({name:"обучение",slug:"section-duplicate",parentId:a.id}))
    .rejects.toBeInstanceOf(MemoryConflictError);
  await expect(repo.createCollection({name:"ии",slug:"section-duplicate-root"}))
    .rejects.toBeInstanceOf(MemoryConflictError);
  const other=await repo.createCollection({name:"Обучение",slug:"section-work-learning",
    parentId:b.id});
  expect(other.parent_id).toBe(b.id);
});

test("literal identifiers survive lexical cutoffs and vector fusion, hints cannot witness facts",async()=>{
  const repo=new SqliteMemoryRepository(new FakeSqlite() as never);
  const c=await repo.createCollection({name:"Склад",slug:"notes",sensitivity:"standard"});
  const add=(body:string)=>repo.createEntity({collection_id:c.id,domain:"notes",title:"Осмотр",payload:{body}});
  const target=await add("Материал. ".repeat(1700)+"Партия ЖР-0042, диаметр 31 мм.");
  const other=await add("Партия ЖР-0042-Б, диаметр 27 мм.");
  const sample=await add("Партия ЖР-042, диаметр 19 мм.");
  for(let i=0;i<42;i++)await add("Диаметр ЖР-0042-"+i);
  await repo.setIndexTerms(other.id,["ЖР-0042","2030","не","поступила"],"model:manual");
  const vec=Float32Array.of(1,0);
  const chunks=await repo.pendingVectorChunks("test",200);
  await repo.saveVectors("test",chunks.map(row=>({...row,vector:vec})));
  const find=async(q:string)=>repo.searchMemory(q,{limit:5,vector:{model:"test",values:vec}});
  const hits=await find("Какой диаметр у ЖР-0042?");
  expect(hits.map(h=>h.entity.id)).toEqual([target.id]);
  expect(hits[0].chunk).toContain("31 мм");
  expect(await find("Диаметр ЖР-0043")).toEqual([]);
  expect(await find("Какая партия не поступила в 2030?")).toEqual([]);
  expect((await find("Сравни ЖР-042 и ЖР-0042")).map(h=>h.entity.id).sort()).toEqual([target.id,sample.id].sort());
});

test("equivalent FTS steps reuse one query, retain both weights and never cache across calls",async()=>{
  const db=new FakeSqlite(),repo=new SqliteMemoryRepository(db as never);
  const c=await repo.createCollection({name:"Сад",slug:"garden",sensitivity:"standard"});
  const note=await repo.createEntity({collection_id:c.id,domain:"notes",title:"Участок",payload:{body:"Клён"}});
  const reads=jest.spyOn(db,"getAllAsync");
  const search=()=>repo.searchMemory("Клён",{collectionIds:[c.id]});
  expect(await search()).toMatchObject([{entity:{id:note.id},score:6,chunk:"Клён"}]);
  expect(reads.mock.calls.filter(([sql])=>sql.includes("MATCH ?"))).toHaveLength(1);
  await repo.setEntityStatus(note.id,note.record_version,"archived");
  expect(await search()).toEqual([]);
});

test("an interrupted purge rolls back the batch including the text index", async () => {
  const db = new FakeSqlite();
  const repo = new SqliteMemoryRepository(db as never);
  const col = await repo.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
  const note = await repo.createEntity({ collection_id: col.id, domain: "notes", payload: { body: "Кентавр" } });
  const snapshot = await repo.purgeSnapshot("all");
  const run = db.runAsync.bind(db);
  let interrupted = false;
  jest.spyOn(db, "runAsync").mockImplementation(async (sql, params) => {
    const result = await run(sql, params);
    if (sql.startsWith("DELETE FROM memory_entities")) interrupted = true;
    return result;
  });
  await expect(repo.purgeNotes(snapshot.items, "all", () => {
    if (interrupted) throw new Error("application_locked");
  })).rejects.toThrow("application_locked");
  expect(db.transactionStatements.at(-1)).toBe("ROLLBACK");
  expect((await repo.searchNotes("Кентавр")).map(row => row.id)).toEqual([note.id]);
});
