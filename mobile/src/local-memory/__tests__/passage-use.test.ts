import {NodeSqlite} from "../../../eval/evaluate";
import {SCHEMA_SQL} from "../storage";
import {SqliteMemoryRepository} from "../repository";
import {memoryText,reindexAll} from "../search-index";
import {readApprovedNote,searchApprovedNotes} from "../../direct-agent/memory";
import {createArticleReadCoverage} from "../../direct-agent/article-read-coverage";

jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID()}));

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
    // Fixture for the reader, no action exposed. Bind to the exact journal snapshot.
    const rule={format:1,decisionId:"decision-01",members:1,version:2,
      spans:[{field:"body",startChar:from,endChar:from+marker.length},
        {field:"extracted_text",startChar:6,endChar:6+marker.length}]};
    const payload={...original,persai_passage_use:rule};
    await repo.reviseEntity(m.id,1,payload,"Отозвано использование фрагментов");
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
