import {NodeSqlite} from "../../../eval/evaluate";
import {SCHEMA_SQL} from "../storage";
import {SqliteMemoryRepository} from "../repository";
import {readProfileTexts,saveProfileText} from "../profile-texts";
import {applyCorrection,inspectCorrection,type CorrectionProposal} from "../../direct-agent/note-correction";
import {searchApprovedNotes} from "../../direct-agent/memory";

let mockDb:NodeSqlite;
jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID()}));
jest.mock("../storage",()=>({...jest.requireActual("../storage"),localMemorySessionUnlocked:()=>true,
  withLocalMemoryDatabase:async(_profile:string,work:(db:unknown)=>unknown)=>work(mockDb)}));

const repo=()=>new SqliteMemoryRepository(mockDb as never);
const about=async()=>(await readProfileTexts(repo()))[0];
const rewrite=(version:number,text:string)=>inspectCorrection(repo(),{id:"profile-about",version,rewrite:text},[]);
beforeEach(()=>{mockDb=new NodeSqlite(SCHEMA_SQL);});
afterEach(()=>mockDb.close());

test("the owner's text is an ordinary note with a constant id and its own history",async()=>{
  expect(await readProfileTexts(repo())).toMatchObject([{key:"about",version:0,state:"empty",text:""},
    {key:"instructions",version:0,state:"empty"}]);
  await saveProfileText("p","profile-about",0,"  Анна\r\nТверь \n");
  expect(await about()).toMatchObject({version:1,state:"open",text:"Анна\nТверь"});
  // A second first edit cannot replace what has been written meanwhile.
  await expect(saveProfileText("p","profile-about",0,"Другое")).rejects.toThrow("stale_memory_version");
  await saveProfileText("p","profile-about",1,"Анна, Тула");
  await expect(saveProfileText("p","profile-about",1,"Поздно")).rejects.toThrow("stale_memory_version");
  await expect(saveProfileText("p","profile-about",2,"я".repeat(2001))).rejects.toThrow("profile_text_too_long");
  expect(await about()).toMatchObject({version:2,text:"Анна, Тула"});
  expect(await repo().revisions("entity","profile-about")).toHaveLength(1);
  await saveProfileText("p","profile-about",2,"");
  expect(await about()).toMatchObject({version:3,state:"empty"});
});

test("a private, trashed, over-long or closed text is never offered as open",async()=>{
  await saveProfileText("p","profile-about",0,"Анна");
  const set=(sql:string)=>mockDb.runAsync(sql+" WHERE id='profile-about'",[]);
  await set("UPDATE memory_entities SET sensitivity='sensitive'");
  expect((await about()).state).toBe("closed");
  expect(await rewrite(1,"Новое")).toEqual({rejected:"text_closed"});
  await set("UPDATE memory_entities SET sensitivity='inherit',record_status='archived'");
  expect((await about()).state).toBe("removed");
  await set("UPDATE memory_entities SET record_status='active'");
  await mockDb.runAsync("UPDATE memory_collections SET sensitivity='sensitive' WHERE slug='about'",[]);
  expect((await about()).state).toBe("closed");
  await mockDb.runAsync("UPDATE memory_collections SET sensitivity='standard' WHERE slug='about'",[]);
  await repo().reviseEntity("profile-about",1,{body:"я".repeat(2001)},"Изменено вручную");
  expect((await about()).state).toBe("too_long");
  expect(await rewrite(2,"Новое")).toEqual({rejected:"text_closed"});
});

test("the model's card fills an empty text, replaces it as a whole and can be undone",async()=>{
  const first=await rewrite(0,"Зовут Анна.\nГород Тверь.") as CorrectionProposal;
  expect(first).toMatchObject({title:"Обо мне",sources:[],change:{version:0,rewrite:{before:"",after:"Зовут Анна.\nГород Тверь."}}});
  // A card alone changes nothing.
  expect((await about()).version).toBe(0);
  const saved=await applyCorrection("p",first,()=>true);
  expect(await about()).toMatchObject({version:2,text:"Зовут Анна.\nГород Тверь."});
  expect(await applyCorrection("p",saved,()=>true)).toMatchObject({undone:true});
  expect(await about()).toMatchObject({version:3,state:"empty"});
  await expect(applyCorrection("p",first,()=>true)).rejects.toThrow("stale_memory_version");

  await saveProfileText("p","profile-about",3,"Город Тверь");
  expect(await rewrite(3,"Город Тула")).toEqual({rejected:"text_changed"});
  expect(await rewrite(4,"Город Тверь ")).toEqual({rejected:"nothing_changed"});
  const second=await rewrite(4,"Город Тула") as CorrectionProposal;
  await saveProfileText("p","profile-about",4,"Город Орёл");
  await expect(applyCorrection("p",second,()=>true)).rejects.toThrow("stale_memory_version");
  expect((await about()).text).toBe("Город Орёл");
  expect(await inspectCorrection(repo(),{id:"other",version:1,rewrite:"x"},[])).toEqual({rejected:"not_editable"});
});

test("the text is not a search result: the model already has it, and its edit must not close an answer",async()=>{
  await saveProfileText("p","profile-about",0,"Живу в Твери");
  const notes=(await repo().listCollections()).find(c=>c.slug==="notes")!;
  const other=await repo().createEntity({collection_id:notes.id,domain:"notes",title:"Поездка",payload:{body:"Дорога в Твери"}});
  expect((await searchApprovedNotes("p","Твери",repo())).map(n=>n.id)).toEqual([other.id]);
});
