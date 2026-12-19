/** Opt-in X006 baseline. Measure leaks, never require them to persist.
 * Both fixtures use the same direct text edit. The distinction between
 * "fix typo" and "stop using this fact in M and D" is absent from that API. */
import {writeFileSync} from "node:fs";
import {NodeSqlite} from "./evaluate";
import {LOCAL_MEMORY_SCHEMA_VERSION,SCHEMA_SQL} from "../src/local-memory/storage";
import {SqliteMemoryRepository} from "../src/local-memory/repository";
import {insertEntity} from "../src/local-memory/repository/entities";
import {reindexAll} from "../src/local-memory/search-index";
import {readApprovedNote,searchApprovedNotes,verifyNoteSources} from "../src/direct-agent/memory";

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));

test("X006: distinguish a correction, an OCR witness, a related account and an independent match",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  const marker="МЕТКА581042",keep="Портовая 8";
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const p=await repo.createCollection({name:"Личные",slug:"closed",sensitivity:"sensitive"});
    const body=marker+" · "+keep;
    const rows=[
      ["M","Офис",{body,extracted_text:"Копия со скана "+marker}],
      ["D","Пересказ",{body:"Свяжись с офисом по коду "+marker}],
      ["I","Другой человек",{body:"Участник "+marker}],
      ["H","Личное",{body:"Контроль "+marker}],
    ] as const;
    for(const [id,title,payload] of rows)
      await insertEntity(db as never,{domain:"notes",collection_id:id==="H"?p.id:c.id,
        sensitivity:"inherit",source_kind:"user",source_ref:"device",title,payload},undefined,undefined,id);
    const find=async()=>(await searchApprovedNotes("eval",marker,repo)).map(n=>n.id).sort();
    const before=await find();
    expect(before).toEqual(["D","I","M"]);
    await expect(readApprovedNote("eval","H",1,0,500,repo)).rejects.toThrow();
    await repo.correctNote({id:"M",version:1,collectionId:c.id,startChar:0,endChar:marker.length,
      original:marker,replacement:"номер изменён",left:"",right:body.slice(marker.length)},()=>true);
    await expect(verifyNoteSources("eval",[{id:"M",version:1}],repo)).rejects.toThrow();
    const found=await find();
    await reindexAll(db as never);
    const rebuilt=await find();
    const current=await readApprovedNote("eval","M",2,0,500,repo);
    expect(current.content).toContain(keep);
    expect(rebuilt).toContain("I");
    expect(rebuilt).not.toContain("H");
    const journal=(await repo.revisions("entity","M"))[0];
    const linked=await repo.revisions("entity","D");
    let canAddressPassage=true;
    await db.execAsync("SAVEPOINT probe");
    try{
      await db.runAsync("INSERT INTO memory_review_actions "+
        "(id,target_kind,action,expected_version,before_state,after_state,actor_kind,created_at) "+
        "VALUES ('probe','passage','retract',2,'{}','{}','user','2026-01-01T00:00:00.000Z')");
    }catch(error){
      if(!String(error).includes("CHECK constraint failed"))throw error;
      canAddressPassage=false;
    }finally{await db.execAsync("ROLLBACK TO probe; RELEASE probe");}
    const report={schema:LOCAL_MEMORY_SCHEMA_VERSION,before,found,rebuilt,retainedAddress:current.content.includes(keep),
      remainingInOCR:current.content.includes(marker),revision:journal.version,linkedRevisions:linked.length,
      canAddressPassage,independent:rebuilt.includes("I"),private:rebuilt.includes("H")};
    const out=process.env.PIA_WITHDRAWAL_REPORT;
    if(out)writeFileSync(out,JSON.stringify(report,null,2)+"\n");
  }finally{db.close();}
});
