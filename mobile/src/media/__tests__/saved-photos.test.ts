import { savedPhotos, savedPhotoCounts } from "../saved-photos";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../../local-memory/storage";
import { materializeAttachment } from "../attachments";
import { readChatAttachments } from "../pickChatAttachments";

jest.mock("../../local-memory/storage",()=>({withLocalMemoryDatabase:jest.fn(),localMemorySessionUnlocked:jest.fn(()=>true)}));
jest.mock("expo-crypto",()=>({
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  randomUUID:()=>require("node:crypto").randomUUID(),
  digestStringAsync:async(_a:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));
jest.mock("../attachments",()=>({materializeAttachment:jest.fn(async()=>"file:///preview")}));
jest.mock("../pickChatAttachments",()=>({readChatAttachments:jest.fn(async([f])=>[{id:f.name}])}));
const mockDeleted=jest.fn();
jest.mock("expo-file-system",()=>({File:class{exists=true;delete(){mockDeleted();}}}));

const row=(id:string)=>({id,entity_id:"trip",name:id+".jpg",mime:"image/jpeg",size:10,note_title:"Поездка",note_version:4});
const getAllAsync=jest.fn();
beforeEach(()=>{
  jest.clearAllMocks();
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  (withLocalMemoryDatabase as jest.Mock).mockImplementation((_p,run)=>run({getAllAsync}));
});

test("the first three photos, the rest named; originals are reread by version and removed",async()=>{
  getAllAsync.mockResolvedValue(["a","b","c","d"].map(row));
  const saved=(await savedPhotos("p","trip",undefined,new AbortController().signal))!;
  expect(saved).toMatchObject({title:"Поездка",total:4,ids:["a","b","c"],otherIds:["d"]});
  expect(materializeAttachment).not.toHaveBeenCalled();
  expect(await saved.read()).toHaveLength(3);
  expect((materializeAttachment as jest.Mock).mock.calls[0][3]).toMatchObject({recordId:"trip",recordVersion:4,attachmentId:"a"});
  expect(mockDeleted).toHaveBeenCalledTimes(3);
  // Only an open note in an open section is ever selected.
  expect(getAllAsync.mock.calls[0][0]).toContain("e.sensitivity='standard'");
  expect(getAllAsync.mock.calls[0][0]).toContain("c.sensitivity='standard'");
});

test("one chosen photo; an unknown one or a closed note gives nothing",async()=>{
  getAllAsync.mockResolvedValue(["a","b"].map(row));
  const signal=new AbortController().signal;
  expect(await savedPhotos("p","trip","b",signal)).toMatchObject({ids:["b"],otherIds:["a"]});
  expect(await savedPhotos("p","trip","x",signal)).toBeUndefined();
  getAllAsync.mockResolvedValue([]);
  expect(await savedPhotos("p","trip",undefined,signal)).toBeUndefined();
  expect(await savedPhotoCounts("p",[])).toEqual(new Map());
});

test("a lock before the read gives no pixels and leaves no copy",async()=>{
  getAllAsync.mockResolvedValue([row("a")]);
  const saved=(await savedPhotos("p","trip",undefined,new AbortController().signal))!;
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
  await expect(saved.read()).rejects.toThrow("application_locked");
  expect(readChatAttachments).not.toHaveBeenCalled();
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  (readChatAttachments as jest.Mock).mockRejectedValueOnce(new Error("broken"));
  await expect(saved.read()).rejects.toThrow("broken");
  expect(mockDeleted).toHaveBeenCalledTimes(1);
});

test("real SQLite: closed notes, closed sections, nested closed sections, trash and other files stay out",async()=>{
  const {SCHEMA_SQL}=jest.requireActual("../../local-memory/storage");
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=OFF;"+SCHEMA_SQL);
  const {SqliteMemoryRepository}=require("../../local-memory/repository");
  const adapter={
    getFirstAsync:async(sql:string,p:unknown[]=[])=>db.prepare(sql).get(...p as [])??null,
    getAllAsync:async(sql:string,p:unknown[]=[])=>db.prepare(sql).all(...p as []),
    runAsync:async(sql:string,p:unknown[]=[])=>({changes:Number(db.prepare(sql).run(...p as []).changes)}),
    execAsync:async(sql:string)=>{db.exec(sql);},
  };
  const repo=new SqliteMemoryRepository(adapter);
  const open=await repo.createCollection({name:"Заметки",slug:"notes",sensitivity:"standard"});
  const closed=await repo.createCollection({name:"Документы",slug:"documents",sensitivity:"sensitive"});
  const nested=await repo.createCollection({name:"Внутри",slug:"nested",sensitivity:"standard"});
  // Old profiles may hold an open section under a closed one.
  db.prepare("UPDATE memory_collections SET parent_id=? WHERE id=?").run(closed.id,nested.id);
  const add=async(name:string,collection_id:string,sensitivity:string,mime="image/jpeg")=>{
    const e=await repo.createEntity({collection_id,domain:"notes",title:name,payload:{body:name},sensitivity});
    db.prepare("INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)")
      .run("file-"+name,e.id,name,mime,3,"now");
    return e.id as string;
  };
  const ids={
    ok:await add("ok",open.id,"standard"), closedNote:await add("private",open.id,"sensitive"),
    closedSection:await add("section",closed.id,"standard"), nested:await add("nested",nested.id,"standard"),
    pdf:await add("pdf",open.id,"standard","application/pdf"), trashed:await add("trash",open.id,"standard"),
  };
  db.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run(ids.trashed);
  (withLocalMemoryDatabase as jest.Mock).mockImplementation((_p,run)=>run(adapter));
  expect(await savedPhotoCounts("p",Object.values(ids))).toEqual(new Map([[ids.ok,1]]));
  const signal=new AbortController().signal;
  for(const [name,id] of Object.entries(ids))
    expect([name,Boolean(await savedPhotos("p",id,undefined,signal))]).toEqual([name,name==="ok"]);
  db.close();
});
