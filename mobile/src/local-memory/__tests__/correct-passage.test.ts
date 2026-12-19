import {NodeSqlite} from "../../../eval/evaluate";
import {SCHEMA_SQL} from "../storage";
import {SqliteMemoryRepository} from "../repository";

jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID()}));

test.each([["теплица","плёнка","стекло"],["склад","север","запад"]])(
  "R1: correct only the reviewed occurrence and undo from history after reopening (%s)",async(subject,old,next)=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const body="🧭 "+subject+" A — "+old+"; Б — "+old+".";
    const payload={body,extracted_text:"Копия "+old,source_files:["source.pdf"],custom:{tag:"наследие"}};
    const item=await repo.createEntity({collection_id:c.id,domain:"notes",title:subject,payload,sensitivity:"inherit"});
    const startChar=body.lastIndexOf(old),endChar=startChar+old.length;
    const patch={id:item.id,version:1,collectionId:c.id,startChar,endChar,original:old,replacement:next,
      left:body.slice(Math.max(0,startChar-24),startChar),right:body.slice(endChar,endChar+24)};
    for(const delta of [{field:"extracted_text"},{undoRevision:"forged"},{original:next},{replacement:old},{left:"другое"},{right:""},{collectionId:"missing"},
      {startChar:body.indexOf(old),endChar:body.indexOf(old)+old.length},{startChar:1},{endChar:9999}]){
      await expect(repo.correctNote({...patch,...delta},()=>true)).rejects.toThrow();
    }
    expect(await repo.revisions("entity",item.id)).toHaveLength(0);
    const attempts=await Promise.allSettled([repo.correctNote(patch,()=>true),repo.correctNote(patch,()=>true)]);
    expect(attempts.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const reopened=new SqliteMemoryRepository(db as never);
    expect(await reopened.entity(item.id)).toMatchObject({record_version:2,collection_id:c.id,sensitivity:"inherit",
      payload:{...payload,body:body.slice(0,startChar)+next+"."}});
    expect((await reopened.searchNotes(next)).map(n=>n.id)).toEqual([item.id]);
    const history=await reopened.revisions("entity",item.id);
    expect(history).toHaveLength(1);
    const undo={id:item.id,collectionId:c.id,version:2,undoRevision:history[0].id};
    await db.runAsync("UPDATE memory_collections SET sensitivity='sensitive' WHERE id=?",[c.id]);
    await expect(reopened.correctNote(undo,()=>true)).rejects.toThrow();
    await db.runAsync("UPDATE memory_collections SET sensitivity='standard' WHERE id=?",[c.id]);
    await expect(reopened.correctNote({...undo,undoRevision:"other"},()=>true)).rejects.toThrow();
    await reopened.correctNote(undo,()=>true);
    expect(await reopened.entity(item.id)).toMatchObject({record_version:3,payload});
    expect(await reopened.searchNotes(next)).toHaveLength(0);
    await expect(reopened.correctNote(undo,()=>true)).rejects.toThrow();
    expect(await reopened.revisions("entity",item.id)).toHaveLength(2);
  }finally{db.close();}
});

test("R1: revoke a parent, cancel after indexing, or race a manual edit without a stale commit",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const p=await repo.createCollection({name:"Группа",slug:"group",sensitivity:"standard"});
    await db.runAsync("UPDATE memory_collections SET parent_id=? WHERE id=?",[p.id,c.id]);
    const item=await repo.createEntity({collection_id:c.id,domain:"notes",payload:{body:"ошибка"}});
    const patch={id:item.id,version:1,collectionId:c.id,startChar:0,endChar:6,
      original:"ошибка",replacement:"правка",left:"",right:""};
    await db.runAsync("UPDATE memory_collections SET sensitivity='secret' WHERE id=?",[p.id]);
    await expect(repo.correctNote(patch,()=>true)).rejects.toThrow();
    await db.runAsync("UPDATE memory_collections SET sensitivity='standard' WHERE id=?",[p.id]);
    await expect(repo.correctNote(patch,()=>false)).rejects.toThrow();
    const version=()=>db.sqlite.prepare("SELECT record_version v FROM memory_entities WHERE id=?").get(item.id)!.v;
    let cancelled=false;
    await expect(repo.correctNote(patch,()=>{cancelled=version()===2;return !cancelled;})).rejects.toThrow();
    expect(cancelled).toBe(true);
    expect(await repo.revisions("entity",item.id)).toHaveLength(0);
    expect(await repo.searchNotes("правка")).toHaveLength(0);
    expect(await repo.entity(item.id)).toMatchObject({record_version:1,payload:{body:"ошибка"}});
    await repo.reviseEntity(item.id,1,{body:"новее"},"Изменено вручную");
    await expect(repo.correctNote(patch,()=>true)).rejects.toThrow();
    expect(await repo.entity(item.id)).toMatchObject({record_version:2,payload:{body:"новее"}});
  }finally{db.close();}
});
