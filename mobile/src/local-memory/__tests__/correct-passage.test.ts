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

test("R1: only authored text can be proposed, all supporting versions must still match in the transaction",async()=>{
  const {inspectCorrection,validCorrectionReceipt}=require("../../direct-agent/note-correction");
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const create=(body:string,source_ref="device")=>repo.createEntity({collection_id:c.id,domain:"notes",
      source_kind:"user",source_ref,payload:{body,extracted_text:"юг"}});
    const note=await create("юг");
    const other=await create("резерв");
    const sources=[{id:note.id,version:1},{id:other.id,version:1}];
    const req={startChar:0,endChar:2,original:"юг",replacement:"север"};
    const ask=(passage:object,extra:object={},from=sources)=>inspectCorrection(repo,{...from[0],passage,...extra},from);
    expect(await ask(req,{version:2})).toEqual({rejected:"not_editable"});
    expect(await ask({...req,replacement:"юг"})).toEqual({rejected:"nothing_changed"});
    expect(await ask({...req,startChar:4,endChar:6})).toEqual({rejected:"file_text"});
    for(const delta of [{original:"Юг"},
      {replacement:"  "},{replacement:"юг\u202eзапад"},{replacement:"a".repeat(401)}])
      expect(await ask({...req,...delta})).toEqual({rejected:"not_editable"});
    for(const source_ref of ["device-import","android-share","telegram-saved","telegram-bot"]){
      const record=await create("юг",source_ref);
      expect((await ask(req,{},[{id:record.id,version:1}])).change).toMatchObject(req);
    }
    const foreign=await create("юг","unknown-source");
    expect(await ask(req,{},[{id:foreign.id,version:1}])).toEqual({rejected:"not_editable"});
    const repeated=await create("ф".repeat(90));
    const url=await create("https://example.org/юг");
    const ambiguous=await create("А — юг. Б — юг.");
    for(const [record,original,startChar,rejected] of [[repeated,"фф",34,"quote_repeated"],
      [url,"юг",20,"not_editable"],[ambiguous,"юг",4,"quote_repeated"]] as const)
      expect(await ask({...req,original,startChar,endChar:startChar+2},{},[{id:record.id,version:1}])).toEqual({rejected});
    expect(await inspectCorrection(repo,{...sources[0],newTitle:"Север"},sources)).toEqual({rejected:"no_title"});
    const preview=await ask(req);
    expect(preview.change).toMatchObject(req);
    await repo.reviseEntity(other.id,1,{body:"новый резерв"},"Изменено основание");
    await expect(repo.correctNote(preview.change,()=>true,preview.sources)).rejects.toThrow();
    expect((await repo.entity(note.id))?.record_version).toBe(1);
    expect(await repo.revisions("entity",note.id)).toHaveLength(0);
    const r={id:note.id,collectionId:c.id,version:2,undoRevision:"r"};
    expect(validCorrectionReceipt(r)).toBe(true);
    for(const delta of [{version:0},{undoRevision:""},{original:"юг"},{undone:false}])
      expect(validCorrectionReceipt({...r,...delta})).toBe(false);
  }finally{db.close();}
});

test("R1: editor stops on stale origin or session, owner can still edit a private note locally",async()=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const payload={body:"Сталь",extracted_text:"  МАРКЕР  \n",custom_detail:"только здесь"};
    const item=await repo.createEntity({collection_id:c.id,domain:"notes",payload,title:"Материал"});
    await repo.setAliases(item.id,["Секция Б"]);
    await repo.setIndexTerms(item.id,["лист"],"user");
    const source={id:item.id,version:1};
    const save=(guard:{active:()=>boolean;source?:typeof source})=>repo.reviseEntity(item.id,1,
      {...payload,body:"Алюминий"},"Редактирование записи",c.id,undefined,undefined,guard);
    await expect(save({active:()=>true,source:{...source,id:"another"}})).rejects.toThrow();
    let count=0;
    await expect(save({active:()=>++count<2,source})).rejects.toThrow("correction_cancelled");
    expect(count).toBe(2);
    expect(await repo.revisions("entity",item.id)).toHaveLength(0);
    expect(await repo.searchNotes("Алюминий")).toHaveLength(0);
    await db.runAsync("UPDATE memory_collections SET sensitivity='sensitive' WHERE id=?",[c.id]);
    await expect(save({active:()=>true,source})).rejects.toThrow();
    expect((await repo.entity(item.id))?.payload).toEqual(payload);
    const aliases=await repo.aliases(item.id),terms=await repo.indexTerms(item.id);
    expect(aliases).toHaveLength(1);
    expect(terms).toHaveLength(1);
    await save({active:()=>true});
    expect(await repo.entity(item.id)).toMatchObject({title:item.title,record_version:2,sensitivity:item.sensitivity,
      payload:{...payload,body:"Алюминий"}});
    expect(await repo.aliases(item.id)).toEqual(aliases);
    expect(await repo.indexTerms(item.id)).toEqual(terms);
    expect(await repo.noteSourcesCurrent([{id:item.id,version:2}])).toBe(false);
    await expect(save({active:()=>true})).rejects.toThrow();
    expect(await repo.revisions("entity",item.id)).toHaveLength(1);
  }finally{db.close();}
});

test.each([["17","19"],["19","17"]])("X005: first approved hour %s wins across chats and reopening",async(first,late)=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const item=await repo.createEntity({collection_id:c.id,domain:"notes",title:"Репетиции",
      payload:{body:"Время 18:00"},sensitivity:"inherit"});
    const change={id:item.id,version:1,collectionId:c.id,startChar:6,endChar:8,
      left:"Время ",right:":00",original:"18",replacement:first};
    await repo.correctNote(change,()=>true);
    const reopened=new SqliteMemoryRepository(db as never);
    await expect(reopened.correctNote({...change,replacement:late},()=>true)).rejects.toThrow();
    expect(await reopened.entity(item.id)).toMatchObject({record_version:2,payload:{body:"Время "+first+":00"}});
    expect(await reopened.revisions("entity",item.id)).toHaveLength(1);
  }finally{db.close();}
});

test.each([
  ["ТО Шкоды — 12 400 ₽","В мае заплатил 12 400 ₽","12 400","14 200","ТО Шкоды — 14 200 ₽",true],
  ["Резина у Олега","Летняя резина лежит у Олега","у Олега","в гараже","Резина в гараже",false],
])("title and text change together, one undo restores both after reopening (%s)",async(title,body,original,replacement,after,mirrored)=>{
  const {inspectCorrection}=require("../../direct-agent/note-correction");
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const payload={...(mirrored?{title}:{}),body,custom:1};
    const item=await repo.createEntity({collection_id:c.id,domain:"notes",title,source_kind:"user",source_ref:"device",payload});
    const source={id:item.id,version:1},startChar=body.indexOf(original);
    const passage={startChar,endChar:startChar+original.length,original,replacement};
    const preview=await inspectCorrection(repo,{...source,passage,newTitle:" "+after+" "},[source]);
    expect(preview.change.title).toEqual({before:title,after});
    for(const bad of [{before:"другой",after},{before:title,after:title},{before:title,after:""},{before:title,after:"я".repeat(161)}])
      await expect(repo.correctNote({...preview.change,title:bad},()=>true)).rejects.toThrow();
    expect(await repo.revisions("entity",item.id)).toHaveLength(0);
    const saved=await repo.correctNote(preview.change,()=>true,preview.sources);
    const next=body.replace(original,replacement);
    expect(await repo.entity(item.id)).toMatchObject({title:after,record_version:2,
      payload:{...payload,...(mirrored?{title:after}:{}),body:next}});
    const reopened=new SqliteMemoryRepository(db as never);
    expect(await reopened.revisions("entity",item.id)).toHaveLength(1);
    await reopened.correctNote({id:item.id,collectionId:c.id,version:2,undoRevision:saved.revisionId},()=>true);
    expect(await reopened.entity(item.id)).toMatchObject({title,record_version:3,payload});
    // The stale value may remain in the title alone.
    const now={id:item.id,version:3};
    expect(await inspectCorrection(reopened,{...now,newTitle:title},[now])).toEqual({rejected:"nothing_changed"});
    const only=await inspectCorrection(reopened,{...now,newTitle:after},[now]);
    const second=await reopened.correctNote(only.change,()=>true,only.sources);
    expect(await reopened.entity(item.id)).toMatchObject({title:after,record_version:4,payload:{body}});
    await expect(reopened.correctNote(only.change,()=>true)).rejects.toThrow("stale_memory_version");
    await reopened.correctNote({id:item.id,collectionId:c.id,version:4,undoRevision:second.revisionId},()=>true);
    expect(await reopened.entity(item.id)).toMatchObject({title,record_version:5,payload});
  }finally{db.close();}
});

test("another name of a person is kept without a new note, finds the same person and is undone alone",async()=>{
  const {inspectCorrection}=require("../../direct-agent/note-correction");
  const {saveApprovedNote}=require("../../direct-agent/memory");
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Люди",slug:"people",sensitivity:"standard"});
    const add=(title:string,kind:"person"|"note"="person")=>repo.createEntity({collection_id:c.id,domain:"notes",
      title,kind,source_kind:"user",source_ref:"device",payload:{body:""}});
    const person=await add("Александр"),other=await add("Олег"),note=await add("Рыбалка","note");
    const ask=(item:{id:string},newName:string,version=1)=>
      inspectCorrection(repo,{id:item.id,version,newName},[{id:item.id,version}]);
    expect(await ask(note,"Санёк")).toEqual({rejected:"not_a_person"});
    expect(await ask(person,"олег")).toEqual({rejected:"name_taken"});
    expect(await ask(person,"АЛЕКСАНДР")).toEqual({rejected:"nothing_changed"});
    expect(await ask(person,"я".repeat(81))).toEqual({rejected:"not_editable"});
    await repo.setAliases(person.id,["Саша"]);
    const now=(await repo.entity(person.id))!.record_version;
    const preview=await ask(person," Санёк ",now);
    expect(preview.change).toMatchObject({id:person.id,alias:"Санёк"});
    await expect(repo.correctNote({...preview.change,id:note.id,version:1},()=>true)).rejects.toThrow();
    const saved=await repo.correctNote(preview.change,()=>true,preview.sources);
    expect(await repo.aliases(person.id)).toEqual(expect.arrayContaining(["Саша","Санёк"]));
    expect((await repo.entitiesByAlias("санёк","person")).map(p=>p.id)).toEqual([person.id]);
    expect((await repo.entities({domain:"notes"})).items).toHaveLength(3);
    await repo.correctNote({id:person.id,collectionId:c.id,version:saved.record_version,undoRevision:saved.revisionId},()=>true);
    expect(await repo.aliases(person.id)).toEqual(["Саша"]);

    // The same name confirmed on a draft: the note is linked to the known person.
    await repo.createCollection({name:"Заметки",slug:"notes",sensitivity:"standard"});
    const draft={title:"Увлечение",body:"Санёк любит рыбалку",person:"Александр",personAlias:"Санёк"};
    await saveApprovedNote("guest",draft,repo);
    expect((await repo.entitiesByAlias("Санёк")).map(p=>p.id)).toEqual([person.id]);
    expect(await repo.aliases(person.id)).toHaveLength(2);
    const before=(await repo.entities({domain:"notes"})).items.length;
    await expect(saveApprovedNote("guest",{...draft,person:"Олег"},repo)).rejects.toThrow("уже относится к другому человеку");
    expect((await repo.entities({domain:"notes"})).items).toHaveLength(before);
    expect(await repo.aliases(other.id)).toEqual([]);
  }finally{db.close();}
});

test.each([
  ["Полив","10 июня — полив.","12 июня — полив.\n14 июня — полив."],
  ["Пробег","1 мая — 40 200 км\n","3 июня — 41 100 км"],
])("an addition extends the same note, keeps its text and can be undone (%s)",async(title,body,addition)=>{
  const {inspectCorrection}=require("../../direct-agent/note-correction");
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const c=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    const payload={body,extracted_text:"из файла",source_files:["a.pdf"]};
    const note=await repo.createEntity({collection_id:c.id,domain:"notes",title,payload,source_kind:"user",source_ref:"device-approved-agent"});
    const source={id:note.id,version:1};
    const ask=(extra:object)=>inspectCorrection(repo,{...source,addition,...extra},[source]);
    for(const extra of [{addition:""},{addition:" "+addition},{addition:"а\u202eб"},{addition:"я".repeat(2001)},{version:2},
      {passage:{startChar:0,endChar:2,original:body.slice(0,2),replacement:"нет"}}])
      expect(await ask(extra)).toEqual({rejected:"not_editable"});
    const {change,sources}=await ask({});
    expect(change).toEqual({...source,collectionId:c.id,addition});
    const [{handler,proposal}]=require("../../direct-agent/proposals").rowProposals({role:"assistant",correctionProposals:[{title,change,sources}]});
    expect(handler.present(proposal)).toMatchObject({heading:"Дополнить запись?",confirmLabel:"Дополнить",
      lines:[title,"Добавится — «"+addition+"»"]});
    for(const extra of [{addition:""},{addition:addition+" "},{addition:"я".repeat(2001)},{original:"x"},{collectionId:"other"}])
      await expect(repo.correctNote({...change,...extra} as never,()=>true,sources)).rejects.toThrow();
    const {revisionId}=await repo.correctNote(change,()=>true,sources);
    expect(await repo.entity(note.id)).toMatchObject({title,record_version:2,payload:{...payload,body:body.trimEnd()+"\n"+addition}});
    expect((await repo.searchNotes(addition.split(" ")[1])).map(n=>n.id)).toEqual([note.id]);
    await expect(repo.correctNote(change,()=>true)).rejects.toThrow(); // a second tap adds nothing
    await repo.correctNote({id:note.id,version:2,collectionId:c.id,undoRevision:revisionId},()=>true);
    expect(await repo.entity(note.id)).toMatchObject({title,record_version:3,payload});
  }finally{db.close();}
});
