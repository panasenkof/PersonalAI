import { SqliteMemoryRepository } from "../repository";
import { SCHEMA_SQL } from "../storage";
import { saveExtractionRun } from "../extractions";
import { listApprovedSourceSegments, readApprovedSourceSegment, searchApprovedSourceSegments } from "../source-retrieval";

jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  randomUUID: () => require("node:crypto").randomUUID(),
  digestStringAsync: async (_a: string, s: string) =>
    require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));
const { DatabaseSync } = require("node:sqlite");
class TestDb {
  sqlite = new DatabaseSync(":memory:");
  constructor() { this.sqlite.exec("PRAGMA foreign_keys=ON;" + SCHEMA_SQL); }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T|null> {
    return this.sqlite.prepare(sql).get(...params) as T ?? null;
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }
  async runAsync(sql: string, params: unknown[] = []): Promise<{changes:number}> {
    return { changes: Number(this.sqlite.prepare(sql).run(...params).changes) };
  }
  async execAsync(sql: string): Promise<void> { this.sqlite.exec(sql); }
  close() { this.sqlite.close(); }
}
async function fixture(sensitivity: "standard"|"sensitive" = "standard",
                       recordSensitivity: "standard"|"sensitive" = "standard") {
  const db = new TestDb(), repo = new SqliteMemoryRepository(db as never);
  const section = await repo.createCollection({
    name: sensitivity === "standard" ? "Notes" : "Documents",
    slug: sensitivity === "standard" ? "notes" : "documents", sensitivity,
  });
  const entity = await repo.createEntity({
    collection_id: section.id, domain:"notes", title:"Письмо",
    payload:{body:"Текст заметки"}, sensitivity:recordSensitivity,
  });
  await db.runAsync("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)",
    ["a1",entity.id,"scan.pdf","application/pdf",3,"now"]);
  const bytes=new Uint8Array([1,2,3]);
  const sha=require("node:crypto").createHash("sha256").update(bytes).digest("hex");
  await db.runAsync("INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)",
    ["a1",0,bytes,sha]);
  const run=await saveExtractionRun(db as never,{
    attachmentId:"a1",producerKind:"pdf",producerId:"pdf-text-v1",
    producerRevision:"1.0",coverage:"partial",status:"partial",language:"ru",
    segments:[
      {text:"Важная информация со страницы три.",location:{kind:"page",page:3}},
      {text:"Нет координат. ",location:{kind:"unknown"}},
    ],
  });
  return {db,repo,entity,run};
}

test("source list gives small previews, explicit metadata, no original bytes or full document",async()=>{
  const {db,entity}=await fixture();
  try {
    const list=await listApprovedSourceSegments(db as never,entity.id,1);
    expect(list).toMatchObject({scope:"standard_active_notes",metadataOnly:true,
      recordVersion:1,hasMore:false});
    expect(list.segments).toHaveLength(2);
    expect(list.segments[0]).toMatchObject({
      attachmentId:"a1",attachmentName:"scan.pdf",producerKind:"pdf",
      status:"partial",coverage:"partial",location:{kind:"page",page:3},
      locationConfidence:"producer_reported",sourceCheck:"part_manifest_revision",
    });
    expect(list.segments[1].location).toEqual({kind:"unknown"});
    expect(JSON.stringify(list)).not.toContain("010203");
  } finally {db.close();}
});

test("exact scoped segment read has truthful source locator, bounded cursor and rejects wrong IDs",async()=>{
  const {db,entity,run}=await fixture();
  try {
    const list=await listApprovedSourceSegments(db as never,entity.id,1);
    const seg=list.segments[0];
    const first=await readApprovedSourceSegment(db as never,entity.id,1,"a1",run,
      seg.segmentId,0,11);
    expect(first).toMatchObject({recordVersion:1,attachmentId:"a1",
      content:"Важная инфо",offset:0,hasMore:true,
      location:{kind:"page",page:3},locationConfidence:"producer_reported"});
    const second=await readApprovedSourceSegment(db as never,entity.id,1,"a1",run,
      seg.segmentId,first.nextOffset,3000);
    expect(first.content+second.content).toBe("Важная информация со страницы три.");
    expect(second.hasMore).toBe(false);
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a2",run,seg.segmentId))
      .rejects.toThrow("source_segment_not_found");
    await expect(readApprovedSourceSegment(db as never,"another",1,"a1",run,seg.segmentId))
      .rejects.toThrow("memory_source_not_available_or_stale");
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1","wrong",seg.segmentId))
      .rejects.toThrow("source_segment_not_found");
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1",run,seg.segmentId,-1))
      .rejects.toThrow("invalid_source_read_range");
    await expect(listApprovedSourceSegments(db as never,entity.id,1,31))
      .rejects.toThrow("invalid_source_list_limit");
  } finally {db.close();}
});

test.each([["sensitive","standard"],["standard","sensitive"]])(
  "protected %s collection / %s record is hidden even when source IDs are known",
  async (collection,recordSensitivity) => {
    const {db,entity,run}=await fixture(collection as "standard"|"sensitive",
      recordSensitivity as "standard"|"sensitive");
    try {
      const segment=(await db.getFirstAsync<{id:string}>(
        "SELECT id FROM memory_extraction_segments WHERE extraction_id=?", [run]))!.id;
      await expect(listApprovedSourceSegments(db as never,entity.id,1))
        .rejects.toThrow("memory_source_not_available_or_stale");
      await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1",run,segment))
        .rejects.toThrow("memory_source_not_available_or_stale");
    } finally {db.close();}
  },
);

test("archive and revision invalidates old source list/read cursors without removing originals",async()=>{
  const {db,repo,entity,run}=await fixture();
  try{
    const id=(await db.getFirstAsync<{id:string}>(
      "SELECT id FROM memory_extraction_segments WHERE extraction_id=?", [run]))!.id;
    const revised=await repo.reviseEntity(entity.id,1,{...entity.payload,body:"Изменили заметку"},"User correction");
    await expect(listApprovedSourceSegments(db as never,entity.id,1))
      .rejects.toThrow("memory_source_not_available_or_stale");
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1",run,id))
      .rejects.toThrow("memory_source_not_available_or_stale");
    expect((await listApprovedSourceSegments(db as never,entity.id,revised.record_version)).segments).toHaveLength(2);
    await repo.setEntityStatus(entity.id,revised.record_version,"archived");
    await expect(listApprovedSourceSegments(db as never,entity.id,revised.record_version))
      .rejects.toThrow("memory_source_not_available_or_stale");
    expect((await db.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_attachments"))!.n).toBe(1);
  } finally {db.close();}
});

test("source revision mismatch fails closed, no stale PDF page or source preview is shown",async()=>{
  const {db,entity,run}=await fixture();
  try {
    const id=(await db.getFirstAsync<{id:string}>(
      "SELECT id FROM memory_extraction_segments WHERE extraction_id=?", [run]))!.id;
    await db.runAsync("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=?",
      ["f".repeat(64),"a1"]);
    expect((await listApprovedSourceSegments(db as never,entity.id,1)).segments).toEqual([]);
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1",run,id))
      .rejects.toThrow("stale_extraction_source_version");
  } finally {db.close();}
});

test("FTS source-only search finds exact extracted text absent from the note body",async()=>{
  const {db,entity,run}=await fixture();
  try {
    const searched=await searchApprovedSourceSegments(db as never,"информация");
    expect(searched).toMatchObject({scope:"standard_active_notes",
      matchMode:"exact_fts_phrase",hasMore:false});
    expect(searched.segments).toHaveLength(1);
    expect(searched.segments[0]).toMatchObject({
      recordId:entity.id,recordVersion:1,attachmentId:"a1",
      extractionId:run,location:{kind:"page",page:3},
      locationConfidence:"producer_reported",sourceCheck:"part_manifest_revision",
    });
    const exact=await readApprovedSourceSegment(db as never,entity.id,1,"a1",run,
      searched.segments[0].segmentId);
    expect(exact.content).toContain("информация со страницы три");
    expect((await searchApprovedSourceSegments(db as never,"неизвестный")).segments).toEqual([]);
    expect((await searchApprovedSourceSegments(db as never,'"` OR *')).segments).toEqual([]);
    await expect(searchApprovedSourceSegments(db as never,"x".repeat(121)))
      .rejects.toThrow("invalid_source_search_query");
  }finally{db.close();}
});

test.each([["sensitive","standard"],["standard","sensitive"]])(
  "FTS never leaks %s section or %s record to the assistant",
  async (section,status)=>{
    const {db}=await fixture(section as "sensitive"|"standard",
      status as "sensitive"|"standard");
    try{expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);}
    finally{db.close();}
  },
);

test("FTS query ignores archived, deleted and invalidated original revisions",async()=>{
  const {db,repo,entity}=await fixture();
  try{
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toHaveLength(1);
    await db.runAsync("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=?",
      ["c".repeat(64),"a1"]);
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
    await db.runAsync("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id=?",
      [require("node:crypto").createHash("sha256").update(new Uint8Array([1,2,3])).digest("hex"),"a1"]);
    await repo.setEntityStatus(entity.id,1,"archived");
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
  }finally{db.close();}
});

test("transactional FTS triggers update, delete, and cascade with source segments",async()=>{
  const {db,repo,entity,run}=await fixture();
  try {
    const segment=(await db.getFirstAsync<{id:string}>(
      "SELECT id FROM memory_extraction_segments WHERE extraction_id=? LIMIT 1",[run]))!.id;
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toHaveLength(1);
    await db.runAsync("UPDATE memory_extraction_segments SET text=? WHERE id=?",
      ["Исправленная новая формулировка",segment]);
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
    expect((await searchApprovedSourceSegments(db as never,"формулировка")).segments).toHaveLength(1);
    await db.runAsync("DELETE FROM memory_extraction_segments WHERE id=?",[segment]);
    expect((await searchApprovedSourceSegments(db as never,"формулировка")).segments).toEqual([]);
    expect((await db.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_extraction_fts"))!.n).toBe(1);
    await db.runAsync("DELETE FROM memory_entities WHERE id=?",[entity.id]);
    expect((await db.getFirstAsync<{n:number}>("SELECT count(*) AS n FROM memory_extraction_fts"))!.n).toBe(0);
  } finally {db.close();}
});


test("C3 source ACL: found segment never grants access after collection reclassification", async () => {
  const {db,entity,run}=await fixture();
  try {
    const found=await searchApprovedSourceSegments(db as never,"информация");
    expect(found.segments).toHaveLength(1);
    const segment=found.segments[0];
    expect(segment.recordId).toBe(entity.id);
    await db.runAsync("UPDATE memory_collections SET sensitivity='secret' WHERE id=?",
      [entity.collection_id]);
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
    await expect(listApprovedSourceSegments(db as never,segment.recordId,segment.recordVersion))
      .rejects.toThrow("memory_source_not_available_or_stale");
    await expect(readApprovedSourceSegment(db as never,segment.recordId,segment.recordVersion,
      segment.attachmentId,run,segment.segmentId))
      .rejects.toThrow("memory_source_not_available_or_stale");

    // Both record and collection classifications must pass independently.
    await db.runAsync("UPDATE memory_collections SET sensitivity='standard' WHERE id=?",
      [entity.collection_id]);
    await db.runAsync("UPDATE memory_entities SET sensitivity='secret' WHERE id=?",
      [entity.id]);
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
    await expect(listApprovedSourceSegments(db as never,entity.id,1))
      .rejects.toThrow("memory_source_not_available_or_stale");
    await expect(readApprovedSourceSegment(db as never,entity.id,1,
      "a1",run,segment.segmentId))
      .rejects.toThrow("memory_source_not_available_or_stale");
  }finally{db.close();}
});

test("C3 source ACL: stale search results cannot bypass revised note version",async()=>{
  const {db,entity,repo,run}=await fixture();
  try {
    const original=(await searchApprovedSourceSegments(db as never,"информация")).segments[0];
    expect(original.recordVersion).toBe(1);
    const updated=await repo.reviseEntity(entity.id,1,
      {...entity.payload,body:"Новое описание"},"Изменение источника");
    expect(updated.record_version).toBe(2);
    const refreshed=(await searchApprovedSourceSegments(db as never,"информация")).segments[0];
    expect(refreshed.recordVersion).toBe(2);
    await expect(readApprovedSourceSegment(db as never,original.recordId,
      original.recordVersion,original.attachmentId,run,original.segmentId))
      .rejects.toThrow("memory_source_not_available_or_stale");
    expect((await readApprovedSourceSegment(db as never,refreshed.recordId,
      refreshed.recordVersion,refreshed.attachmentId,run,refreshed.segmentId)).content)
      .toContain("информация со страницы");
  }finally{db.close();}
});

test("FTS attachment search continues past 80 candidates without duplicate or hidden segments",async()=>{
  const {db}=await fixture();
  try {
    const segments=Array.from({length:96},(_,i)=>({
      text:"маркер источника "+String(i).padStart(3,"0"),location:{kind:"unknown" as const},
    }));
    await saveExtractionRun(db as never,{
      attachmentId:"a1",producerKind:"pdf",producerId:"pdf-text-v1",
      producerRevision:"2.0",coverage:"partial",status:"partial",language:"ru",segments,
    });
    const seen=new Set<string>();
    let offset=0,turns=0;
    for(;;) {
      const page=await searchApprovedSourceSegments(db as never,"маркер",8,offset);
      expect(page.segments.length).toBeLessThanOrEqual(8);
      for (const row of page.segments) {
        expect(seen.has(row.segmentId)).toBe(false);
        seen.add(row.segmentId);
      }
      turns++;
      if (!page.hasMore) break;
      expect(page.nextOffset).toBeGreaterThan(offset);
      offset=page.nextOffset!;
      expect(turns).toBeLessThan(20);
    }
    expect(seen.size).toBe(96);
    expect(turns).toBe(12);
    await expect(searchApprovedSourceSegments(db as never,"маркер",8,-1))
      .rejects.toThrow("invalid_source_search_cursor");
  } finally { db.close(); }
});

test("SEC-01: an ordinary child under Documents loses all model segment access",async()=>{
  const {db,entity,run}=await fixture();
  try {
    const {segments}=await listApprovedSourceSegments(db as never,entity.id,1);
    db.sqlite.exec("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at) VALUES('private','private','documents','standard','now'); UPDATE memory_collections SET parent_id='private' WHERE slug='notes'");
    await expect(listApprovedSourceSegments(db as never,entity.id,1)).rejects.toThrow();
    await expect(readApprovedSourceSegment(db as never,entity.id,1,"a1",run,segments[0].segmentId,0,10)).rejects.toThrow();
    expect((await searchApprovedSourceSegments(db as never,"информация")).segments).toEqual([]);
  } finally {db.close();}
});

test("a segment dependency includes the exact run, attachment, manifest and note revision",async()=>{
  const {db,repo,entity,run}=await fixture();
  try {
    const [s]=(await listApprovedSourceSegments(db as never,entity.id,1)).segments;
    const segment={attachmentId:"a1",extractionId:run,segmentId:s.segmentId,sourceVersion:s.sourceVersion};
    const ref={id:entity.id,version:1,segment};
    expect(await repo.noteSourcesCurrent([ref])).toBe(true);
    for(const delta of [{attachmentId:"other"},{extractionId:"new"},{segmentId:"s"},{sourceVersion:"f".repeat(64)}]){
      expect(await repo.noteSourcesCurrent([{...ref,segment:{...segment,...delta}}])).toBe(false);
    }
    await db.runAsync("UPDATE memory_attachment_parts SET sha256=? WHERE attachment_id='a1'",["b".repeat(64)]);
    expect(await repo.noteSourcesCurrent([{id:entity.id,version:1}])).toBe(true);
    expect(await repo.noteSourcesCurrent([ref])).toBe(false);
  } finally {db.close();}
});

test("X006: an original is still local, its search, preview, citation and direct read lose eligibility",async()=>{
  const {db,repo,entity,run}=await fixture();
  try{
    const id=entity.id,sql=db as never;
    const [s]=(await listApprovedSourceSegments(sql,id,1)).segments;
    const segment={attachmentId:"a1",extractionId:run,segmentId:s.segmentId,sourceVersion:s.sourceVersion};
    const undo=await repo.withdrawPassages([{id,version:1,collectionId:entity.collection_id,
      spans:[{field:"body",original:"Текст",startChar:0,endChar:5}]}],()=>true);
    expect(await repo.noteSourcesCurrent([{id,version:2}])).toBe(true);
    expect(await repo.noteSourcesCurrent([{id,version:2,segment}])).toBe(false);
    expect((await searchApprovedSourceSegments(sql,"информация")).segments).toEqual([]);
    for(const v of [1,2]){
      await expect(listApprovedSourceSegments(sql,id,v)).rejects.toThrow("memory_source_not_available_or_stale");
      await expect(readApprovedSourceSegment(sql,id,v,"a1",run,s.segmentId)).rejects.toThrow("memory_source_not_available_or_stale");
    }
    await repo.undoWithdrawal(undo,()=>true);
    expect(await repo.noteSourcesCurrent([{id,version:3,segment}])).toBe(true);
    expect((await listApprovedSourceSegments(sql,id,3)).segments).toHaveLength(2);
  }finally{db.close();}
});
