import {countAllowedNotes,listAllowedNotes,findAllowedDuplicateCandidates,createCatalogGuard} from "../agent-catalog";
import {noteSourcePassage} from "../../screens/noteSourcePassage";
import {inspectCorrection} from "../../direct-agent/note-correction";
import {NodeSqlite} from "../../../eval/evaluate";
import {SCHEMA_SQL} from "../storage";
import {SqliteMemoryRepository} from "../repository";
import {memoryText,reindexAll} from "../search-index";
import {readApprovedNote,searchApprovedNotes,saveApprovedNote} from "../../direct-agent/memory";
import {createArticleReadCoverage} from "../../direct-agent/article-read-coverage";

jest.mock("expo-crypto",()=>({CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
  randomUUID:()=>require("node:crypto").randomUUID()}));

test("X006: project only the permitted ranges across direct, derived and rebuilt reads",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Дом",slug:"house",sensitivity:"standard"});
    const marker="ОТЗЫВ5931",keep="Портовая",body="🧭 "+marker+" · "+keep+" 8";
    const original={body,extracted_text:"Копия "+marker,source_url:"https://example.test/"+marker,city:marker};
    const m=await repo.createEntity({collection_id:c.id,domain:"notes",title:marker,payload:original},
      undefined,{kind:"note",aliases:[marker],userTerms:[marker]});
    const independent=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:marker}});
    const find=async(q:string)=>(await searchApprovedNotes("eval",q,repo)).map(n=>n.id).sort();
    expect(await find(marker)).toEqual([m.id,independent.id].sort());
    const from=body.indexOf(marker);
    const spans=[{field:"body" as const,startChar:from,endChar:from+marker.length},
      {field:"extracted_text" as const,startChar:6,endChar:6+marker.length}];
    const {decisionId}=await repo.withdrawPassages([{id:m.id,version:1,collectionId:c.id,
      spans:spans.map(s=>({...s,original:marker}))}],()=>true);
    const rule={format:1,decisionId,members:1,version:2,spans};
    const payload={...original,persai_passage_use:rule};
    for(const repeat of [false,true]){
      if(repeat)await reindexAll(db as never);
      expect(await find(marker)).toEqual([independent.id]);
      expect(await find(keep)).toEqual([m.id]);
      const snippets=await searchApprovedNotes("eval",keep,repo);
      const read=await readApprovedNote("eval",m.id,2,0,500,repo);
      expect(JSON.stringify([read,snippets])).not.toContain(marker);
      expect(read.content.indexOf(keep)).toBe(body.indexOf(keep));
      expect(read.origin.original).toBe("partial");
      expect(read.origin.textRanges?.every(r=>r.endChar<=from || r.startChar>=from+marker.length)).toBe(true);
      const coverage=createArticleReadCoverage(),handle={id:m.id,version:2};
      coverage.record(handle,read);
      const entry=coverage.summary([handle]).entries[0];
      expect(entry.status).toBe("partial_saved_note");
      expect(entry.verifiedChars).toBeGreaterThan(0);
      expect(entry.verifiedChars).toBeLessThan(read.totalChars);
      expect(entry.ranges.some(r=>r.startChar<=from && r.endChar>from)).toBe(false);
      expect((await repo.entity(m.id))?.payload).toEqual(payload);
      expect(memoryText(payload)).not.toContain(marker);
    }
    const read=()=>readApprovedNote("eval",m.id,2,0,500,repo);
    for(const delta of [{body:body.replace(marker,"a".repeat(marker.length))},{persai_passage_use:null},
      {persai_passage_use:{...rule,format:99}},{persai_passage_use:{...rule,spans:[]}}]){
      await db.runAsync("UPDATE memory_entities SET payload_json=? WHERE id=?",[JSON.stringify({...payload,...delta}),m.id]);
      await expect(read()).rejects.toThrow("memory_read_not_available");
    }
    await db.runAsync("UPDATE memory_entities SET payload_json=? WHERE id=?",[JSON.stringify(payload),m.id]);
    await db.runAsync("DELETE FROM memory_revisions WHERE entity_id=?",[m.id]);
    await expect(read()).rejects.toThrow("memory_read_not_available");
    expect(await repo.noteSourcesCurrent([{id:m.id,version:2}])).toBe(false);
    await reindexAll(db as never);
    expect(await find(keep)).toEqual([]);
  }finally{db.close();}
});

test("unknown format, malformed UTF-16 boundaries and overlapping masks never grant a projection",()=>{
  const {projectPassages}=require("../passage-use");
  const span={field:"body",startChar:0,endChar:2};
  const use={format:1,decisionId:"decision-01",members:2,version:3,spans:[span]};
  const view=(delta:object)=>projectPassages({body:"🧭 адрес",extracted_text:"старое",persai_passage_use:{...use,...delta}},3);
  expect(view({})).toEqual({body:"██ адрес",extracted_text:"██████"});
  for(const delta of [{version:2},{format:2},{members:0},{members:25},{decisionId:""},{hidden:"secret"},
    {spans:[span,span]},{spans:[{...span,startChar:1}]},{spans:[{...span,endChar:1}]},
    {spans:[{...span,endChar:300}]},{spans:[{...span,field:"title"}]}])
    expect(view(delta)).toBeNull();
});

test.each(["офис","фонд"])("X006: one atomic withdrawal and full-group Undo after reload (%s)",async subject=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  const marker="ЗНАК173095",keep="Портовая";
  try{
    const c=await repo.createCollection({name:"Дом",slug:"house",sensitivity:"standard"});
    const note=async(body:string)=>repo.createEntity({collection_id:c.id,domain:"notes",title:subject,payload:{body}});
    const m=await note(marker+" · "+keep),d=await note("Копия "+marker),i=await note(marker);
    const targets=[m,d].map(row=>{
      const startChar=String(row.payload.body).indexOf(marker);
      return {id:row.id,version:1,collectionId:c.id,spans:[{field:"body" as const,startChar,
        endChar:startChar+marker.length,original:marker}]};
    });
    const check=async(v:number)=>{
      for(const row of [m,d]){
        expect((await repo.entity(row.id))?.record_version).toBe(v);
        expect(await repo.revisions("entity",row.id)).toHaveLength(v-1);
      }
    };
    const active=()=>true;
    await expect(repo.withdrawPassages([targets[0],targets[0]],active)).rejects.toThrow();
    await expect(repo.withdrawPassages([targets[0],{...targets[1],version:5}],active)).rejects.toThrow();
    await expect(repo.withdrawPassages([{...targets[0],spans:[{...targets[0].spans[0],original:"подмена"}]}],active)).rejects.toThrow();
    await db.execAsync("CREATE TRIGGER stop_index BEFORE INSERT ON memory_chunks WHEN NEW.entity_id='"+d.id+
      "' BEGIN SELECT RAISE(ABORT,'index_interrupted'); END");
    await expect(repo.withdrawPassages(targets,active)).rejects.toThrow("index_interrupted");
    await db.execAsync("DROP TRIGGER stop_index");
    await check(1);
    expect(await repo.searchNotes(marker)).toHaveLength(3);
    const current=()=>db.sqlite.prepare("SELECT count(*) n FROM memory_revisions").get()!.n===0;
    await expect(repo.withdrawPassages(targets,current)).rejects.toThrow();
    await check(1);
    const receipt=await repo.withdrawPassages(targets,active);
    expect(JSON.stringify(receipt)).not.toContain(marker);
    await check(2);
    expect((await repo.searchNotes(marker)).map(n=>n.id)).toEqual([i.id]);
    expect(await repo.searchNotes(keep)).toHaveLength(1);
    expect((await repo.entity(m.id))?.payload.body).toBe(m.payload.body);
    await expect(repo.withdrawPassages(targets,active)).rejects.toThrow();
    await expect(repo.reviseEntity(m.id,2,m.payload,"Стереть решение")).rejects.toThrow();
    await expect(repo.undoWithdrawal({...receipt,records:receipt.records.slice(1)},active)).rejects.toThrow();
    await db.runAsync("UPDATE memory_collections SET sensitivity='secret' WHERE id=?",[c.id]);
    await expect(repo.undoWithdrawal(receipt,active)).rejects.toThrow();
    await db.runAsync("UPDATE memory_collections SET sensitivity='standard' WHERE id=?",[c.id]);
    await check(2);
    await new SqliteMemoryRepository(db as never).undoWithdrawal(receipt,active);
    await check(3);
    expect(await repo.searchNotes(marker)).toHaveLength(3);
    await expect(repo.undoWithdrawal(receipt,active)).rejects.toThrow();
    const again=await repo.withdrawPassages(targets.map(t=>({...t,version:3})),active);
    await repo.setEntityStatus(d.id,4,"archived");
    await expect(repo.undoWithdrawal(again,active)).rejects.toThrow();
    expect((await repo.entity(m.id))?.record_version).toBe(4);
  }finally{db.close();}
});

test("X006: a restricted source cannot support URL counts, unprojected metadata or correction context",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never),sql=db as never;
  try{
    const c=await repo.createCollection({name:"Дом",slug:"house",sensitivity:"standard"});
    const marker="ОТЗЫВ5931",keep="Портовая",body=marker+" "+keep;
    const source_url="https://example.test/"+marker;
    const base={collection_id:c.id,domain:"notes",source_kind:"user",source_ref:"device"};
    const {id}=await repo.createEntity({...base,title:marker,payload:{body,source_url}});
    const other=await repo.createEntity({...base,title:"Свободный",payload:{body:"Прочее",source_url}});
    const event=await repo.createObservation({entity_id:id,kind:"event",payload:{text:marker},occurred_at:"2025-10-10T10:00:00Z"});
    const witness={id:event.id,version:1,field:"text" as const,startChar:0,endChar:marker.length};
    expect(await repo.noteSourcesCurrent([{id,version:1,event:witness}])).toBe(true);
    const guard=createCatalogGuard();
    expect((await countAllowedNotes(sql,{},guard)).count).toBe(2);
    expect((await findAllowedDuplicateCandidates(sql,"same_url")).groups).toHaveLength(1);
    const preview=(version:number)=>inspectCorrection(repo,{id,version,startChar:marker.length+1,endChar:body.length,
      original:keep,replacement:"Лесная"},[{id,version}]);
    expect((await preview(1))?.change.left).toContain(marker);
    const undo=await repo.withdrawPassages([{id,version:1,collectionId:c.id,
      spans:[{field:"body",original:marker,startChar:0,endChar:marker.length}]}],()=>true);
    await expect(guard.verify(sql)).rejects.toThrow("catalog_changed");
    expect(await preview(2)).toBeUndefined();
    expect(await repo.noteSourcesCurrent([{id,version:2,event:witness}])).toBe(false);
    expect(await repo.noteSourcesCurrent([{id,version:2}])).toBe(true);
    const note=await repo.entity(id);
    const open=(startChar:number,endChar:number)=>noteSourcePassage("eval",repo,note,{id,version:2,range:{startChar,endChar}});
    await expect(open(marker.length+1,body.length)).resolves.toBe(keep);
    await expect(open(1,body.length)).rejects.toThrow("Фрагмент изменился");
    expect((await countAllowedNotes(sql)).count).toBe(1);
    expect((await listAllowedNotes(sql,{linkedOnly:true})).records).toEqual([
      expect.objectContaining({id:other.id,duplicateCount:0})]);
    expect((await findAllowedDuplicateCandidates(sql,"same_url")).groups).toEqual([]);
    await repo.undoWithdrawal(undo,()=>true);
    expect((await countAllowedNotes(sql)).count).toBe(2);
    expect((await findAllowedDuplicateCandidates(sql,"same_url")).groups).toHaveLength(1);
  }finally{db.close();}
});

test.each([true,false])("X006: a merge cannot detach a restriction, primary=%s",async primary=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Дом",slug:"house",sensitivity:"standard"});
    const note=(title:string)=>repo.createEntity({collection_id:c.id,domain:"notes",title,payload:{body:title}});
    const a=await note("Личный маркер"),b=await note("Прочее");
    const undo=await repo.withdrawPassages([{id:a.id,collectionId:c.id,version:1,
      spans:[{field:"body",original:"Личный",startChar:0,endChar:6}]}],()=>true);
    const selected=[{id:a.id,record_version:2},b];
    await expect(repo.changeNotes("merge",primary?selected:selected.reverse())).rejects.toThrow("merge_source_has_links_review_required");
    expect((await repo.entity(b.id))?.record_version).toBe(1);
    await repo.undoWithdrawal(undo,()=>true);
    await repo.changeNotes("merge",[{id:a.id,record_version:3},b]);
    expect((await repo.entity(a.id))?.payload.body).toContain("Прочее");
  }finally{db.close();}
});

test.each([true,false])("X006: refuse inferred identity without creating a new namesake, explicit alias=%s",async alias=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const people=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
    const person=await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",
      title:"Ирина",payload:{body:"Личный маркер"}});
    if(alias)await repo.setAliases(person.id,["Ира"]);
    await repo.withdrawPassages([{id:person.id,collectionId:people.id,version:1,
      spans:[{field:"body",original:"Личный",startChar:0,endChar:6}]}],()=>true);
    // A broad title phrase can fill the FTS page without an exact name.
    for(let i=0;i<52;i++)await repo.createEntity({collection_id:people.id,domain:"notes",kind:"person",
      title:(alias?"Ира":"Ирина")+" "+i,payload:{body:"Другой человек"}});
    await db.runAsync("UPDATE memory_entities SET updated_at='2000-01-01' WHERE id=?",[person.id]);
    await expect(saveApprovedNote("eval",{title:"Встреча",body:"В субботу",person:alias?"Ира":"ирина"},repo))
      .rejects.toThrow("без связи");
    expect(db.sqlite.prepare("SELECT count(*) n FROM memory_entities WHERE collection_id=?").get(people.id)?.n).toBe(53);
    expect(await repo.searchNotes("субботу")).toHaveLength(0);
  }finally{db.close();}
});
