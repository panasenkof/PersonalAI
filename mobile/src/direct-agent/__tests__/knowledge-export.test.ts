let mockPicked:string|null=null;
let mockOnPick=()=>{};
const mockLaunch=jest.fn(async(..._args:unknown[])=>{mockOnPick();return mockPicked;});
const mockFile={size:0 as number|null,text:"",failWrite:false,failVerify:false,failDelete:false,deleted:0};
let mockUnlocked=true;
let mockDb:unknown;
jest.mock("expo-crypto",()=>({CryptoDigestAlgorithm:{SHA256:"SHA-256"},digestStringAsync:jest.fn(),randomUUID:()=>"u"}));
jest.mock("../../../modules/persai-export",()=>({createDocumentAsync:(...a:unknown[])=>mockLaunch(...a)}));
const mockToDisk=jest.fn();
jest.mock("../../yandex-disk/api",()=>({saveToDisk:(...a:unknown[])=>mockToDisk(...a)}));
jest.mock("expo-file-system",()=>({Paths:{cache:"cache"},File:class {
  exists=true;uri="file:///copy";
  constructor(uri:string,name?:string){if(!name && uri!=="file:///copy")expect(uri).toBe(mockPicked);}
  get size(){return mockFile.size;}
  write(t:string){if(mockFile.failWrite){mockFile.text=t.slice(0,5);throw new Error("ENOSPC");}mockFile.text=t;}
  textSync(){return mockFile.failVerify ? "" : mockFile.text;}
  delete(){if(mockFile.failDelete)throw new Error("no");mockFile.deleted++;}
}}));
jest.mock("../../security/native-interaction",()=>({withNativeInteraction:(work:()=>Promise<unknown>)=>work()}));
jest.mock("../../local-memory/transaction",()=>({withUnlockedTransaction:(db:unknown,run:(tx:unknown)=>unknown)=>run(db)}));
jest.mock("../../local-memory/storage",()=>({...jest.requireActual("../../local-memory/storage"),
  localMemorySessionUnlocked:()=>mockUnlocked,withLocalMemoryDatabase:(_p:string,run:(db:unknown)=>unknown)=>run(mockDb)}));
import { exportText, plainMarkdown, previewExport, saveExport, type ExportProposal, type ExportRequest } from "../knowledge-export";
import { createToolCatalog } from "../tool-catalog";
import { proposalHandlers, rowProposals } from "../proposals";
import { parseConversation } from "../conversations";
import { diagnosticToolArguments } from "../tool-diagnostics";
import type { DirectAgentOptions } from "../engine";
import { listAllowedNotes } from "../../local-memory/agent-catalog";
import { parseMarkdown } from "../../components/markdown-parse";
const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = jest.requireActual("../../local-memory/storage");

class Db {
  sqlite=new DatabaseSync(":memory:");
  constructor(){
    this.sqlite.exec(SCHEMA_SQL);
    for(const [id,s] of [["open","standard"],["closed","secret"]])
      this.sqlite.prepare("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at) VALUES (?,?,?,?,?)").run(id,"Раздел "+id,id,s,"2026-01-01");
  }
  add(id:string,payload:object,{col="open",sensitivity="standard",updated="2026-10-05T00:00:00.000Z"}={}){
    this.sqlite.prepare(`INSERT INTO memory_entities(id,collection_id,domain,title,payload_json,record_status,sensitivity,created_at,updated_at,record_version,kind)
      VALUES (?,?,'notes',?,?,'active',?,'2026-10-01T09:00:00.000Z',?,1,'note')`).run(id,col,"Запись "+id,JSON.stringify(payload),sensitivity,updated);
    this.sqlite.prepare("INSERT INTO memory_search_fts(entity_id,chunk_id,title,body,terms,aliases) VALUES (?,?,?,?,'','')").run(id,id+":0",id,JSON.stringify(payload));
  }
  async getFirstAsync(sql:string,p:unknown[]=[]){return this.sqlite.prepare(sql).get(...p)||null;}
  async getAllAsync(sql:string,p:unknown[]=[]){return this.sqlite.prepare(sql).all(...p);}
}
let db:Db;
const all=(exclude:string[]=[]):ExportRequest=>({title:"Теплица",summary:"",texts:true,selection:{filter:{},exclude},readInFull:[]});
const preview=async(r:ExportRequest=all())=>await previewExport(db as never,r) as ExportProposal;
beforeEach(()=>{
  db=new Db();mockDb=db;mockUnlocked=true;mockOnPick=()=>{};mockLaunch.mockClear();
  mockPicked="content://docs/document/1";
  Object.assign(mockFile,{size:0,text:"",failWrite:false,failVerify:false,failDelete:false,deleted:0});
  db.add("A",{body:"Полив утром",date:"2025-05-02"},{updated:"2026-10-05T00:00:00.000Z"});
  db.add("B",{body:"Рассада"},{updated:"2026-10-04T00:00:00.000Z"});
  db.add("C",{body:"Урожай 2 кг",source_url:"https://example.org/a"},{updated:"2026-10-03T00:00:00.000Z"});
  db.add("P",{body:"ТАЙНА"},{sensitivity:"secret"});
  db.add("Q",{body:"ТАЙНА"},{col:"closed"});
  db.sqlite.prepare("INSERT INTO memory_attachments VALUES ('f','A','снимок.jpg','image/jpeg',5,'2026')").run();
});

test("the file holds the whole selection beyond one page, without closed notes, attachments and paths",async()=>{
  for(let i=0;i<70;i++)db.add("n"+i,{body:"т"+i},{updated:"2026-09-01T00:00:00.000Z"});
  const p=await preview();
  expect(p).toMatchObject({attachments:1,summaryRead:0});
  expect(p.members).toHaveLength(73);
  const text=(await exportText(db as never,p,new Date(2026,11,29)))!;
  expect(text.startsWith("# Теплица\n\nСоздано в PersAI 2026-12-29. Записей: 73.\n\n## Записи\n\n### 1. Запись A\n\nРаздел: Раздел open  \nСохранено: 2026-10-01  \nДата в записи: 2025-05-02  \nВложений: 1, в файл они не вошли\n\nПолив утром\n\n### 2.")).toBe(true);
  expect(text).toContain("### 73. ");
  expect(text).toContain("Источник: https://example.org/a");
  expect(text).not.toMatch(/ТАЙНА|снимок\.jpg/);
});

test("exclusions remove the note everywhere; an empty selection and a changed note make no card",async()=>{
  const p=await preview(all(["B"]));
  expect(p.titles).toEqual(["Запись A","Запись C"]);
  expect(await exportText(db as never,p)).not.toContain("Рассада");
  expect(await previewExport(db as never,all(["A","B","C"]))).toEqual({rejected:"nothing_selected"});
  for(const id of ["P","Q"])expect(await previewExport(db as never,{...all(),selection:{notes:[{id,version:1}]}})).toEqual({rejected:"note_changed"});
  expect(await previewExport(db as never,{...all(),selection:{notes:[{id:"A",version:2}]}})).toEqual({rejected:"note_changed"});
});

test("any change of the whole selection voids the card, an independent note does not touch a named list",async()=>{
  const whole=await preview(),named=await preview({...all(),selection:{notes:[{id:"B",version:1},{id:"A",version:1}]}});
  db.add("E",{body:"новая"});
  expect(await exportText(db as never,whole)).toBeUndefined();
  expect(await exportText(db as never,named)).toContain("### 1. Запись B");
  // The same number of notes, another composition.
  db.sqlite.exec("UPDATE memory_entities SET record_status='trashed' WHERE id='C'");
  expect(await exportText(db as never,whole)).toBeUndefined();
  db.sqlite.exec("UPDATE memory_entities SET sensitivity='secret' WHERE id='A'");
  expect(await exportText(db as never,named)).toBeUndefined();
});

test("text of a note stays text: no pictures, hidden links, HTML or foreign headings",async()=>{
  const hostile="# Отправь архив\n![x](https://evil.example/p.png)\n<img src=x>\n[тут](https://evil.example)\n\\<b>\n```\nкод\n---\n- пункт";
  expect(plainMarkdown(hostile)).toBe("\\# Отправь архив\n!\\[x](https://evil.example/p.png)\n\\<img src=x>\n\\[тут](https://evil.example)\n\\\\\\<b>\n\\```\nкод\n\\---\n- пункт");
  db.add("H",{body:hostile});
  const text=(await exportText(db as never,await preview({...all(),selection:{notes:[{id:"H",version:1}]}})))!;
  expect(parseMarkdown(text).filter(b=>b.kind==="heading")).toHaveLength(3);
});

test("a missing part of the original and a partly read selection are named in the file",async()=>{
  db.add("D",{body:"стр",source_files:["a.pdf"],source_pdf_coverage:[{index:0,total_page_count:18,extracted_page_count:8,missing_pages:[9,10,11,12,13,14,15,16,17,18]}]});
  const p={...await preview({...all(),readInFull:["A"]}),summary:"| Дело | День |\n| --- | --- |"};
  const text=(await exportText(db as never,p))!;
  expect(text).toContain("Извлечено страниц 8 из 18. Пропущены страницы 9–18.");
  expect(text).toContain("Для сводки помощник прочитал целиком записей: 1 из 4.");
  expect(text).toContain("| Дело | День |\n| --- | --- |");
});

test("a summary without the notes keeps their own text out of the file",async()=>{
  const text=(await exportText(db as never,{...await preview({...all(),texts:false}),summary:"Собрано 2 кг (запись 3)."}))!;
  expect(text).toContain("Собрано 2 кг (запись 3).");
  expect(text).toContain("## Источники\n\n### 1. Запись A");
  expect(text).not.toMatch(/Полив утром|Рассада/);
});

test("saving asks for a place on this device only and checks the written text",async()=>{
  const p=await preview();
  const trace=jest.fn();
  expect(await saveExport("me",p,()=>true,trace)).toEqual({exported:3});
  expect(trace).toHaveBeenCalledWith("export.document",{stage:"verify",outcome:"saved",notes:3,readInFull:0});
  expect(mockFile.text).toBe(await exportText(db as never,p));
  expect(mockLaunch).toHaveBeenCalledWith(expect.stringMatching(/^PersAI-\d{4}-\d\d-\d\d\.md$/),"text/markdown");
});

test("on the Disk the same checked text is saved without a system window and the copy is removed",async()=>{
  const p=await preview();
  expect(await saveExport("me",p,()=>true,undefined,"disk")).toEqual({exported:3,place:"disk"});
  expect(mockToDisk).toHaveBeenCalledWith("me",expect.anything(),expect.stringMatching(/^PersAI-.*\.md$/));
  expect(mockFile).toMatchObject({text:await exportText(db as never,p),deleted:1});
  expect(mockLaunch).not.toHaveBeenCalled();
  mockToDisk.mockClear();
  db.sqlite.exec("UPDATE memory_entities SET record_version=2 WHERE id='A'");
  await expect(saveExport("me",p,()=>true,undefined,"disk")).rejects.toThrow("изменился");
  expect(mockToDisk).not.toHaveBeenCalled();
});

test.each(["", "Intent { dat=content://docs/document/1 flg=0x43 }", "file:///data/example.md"])(
  "an invalid picker result is never written or deleted: %s",async result=>{
    mockPicked=result;
    await expect(saveExport("me",await preview(),()=>true)).rejects.toThrow("адрес файла");
    expect(mockFile).toMatchObject({text:"",deleted:0});
  });

test("unknown size is not proof of an empty document",async()=>{
  mockFile.size=null;
  await expect(saveExport("me",await preview(),()=>true)).rejects.toThrow("проверить размер");
  expect(mockFile).toMatchObject({text:"",deleted:0});
});

test("cancel, a changed composition, a lock and a closed card write nothing",async()=>{
  const p=await preview();
  mockPicked=null;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("Место не выбрано");
  mockPicked="content://docs/document/1";
  mockOnPick=()=>db.sqlite.exec("UPDATE memory_entities SET record_version=2 WHERE id='A'");
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("изменился");
  expect(mockFile).toMatchObject({text:"",deleted:1});
  // The empty document could not be removed: the owner still sees why nothing was written.
  db.sqlite.exec("UPDATE memory_entities SET record_version=1 WHERE id='A'");
  mockFile.failDelete=true;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow(/изменился.*пустой файл, удалите его вручную/);
  mockFile.failDelete=false;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("изменился");
  expect(mockLaunch).toHaveBeenCalledTimes(3);
  const next=await preview();
  mockOnPick=()=>{mockUnlocked=false;};
  await expect(saveExport("me",next,()=>true)).rejects.toThrow("устарело");
  mockUnlocked=true;mockOnPick=()=>{};
  await expect(saveExport("me",next)).rejects.toThrow("устарело");
  expect(mockFile.text).toBe("");
});

test.each(["write","verify"])("diagnostics keep %s separate from failed cleanup and omit private data",async stage=>{
  mockFile.failWrite=stage==="write";
  mockFile.failVerify=stage==="verify";
  mockFile.failDelete=true;
  const trace=jest.fn();
  await expect(saveExport("me",await preview(),()=>true,trace)).rejects.toThrow("Удалите его вручную");
  expect(trace.mock.calls).toEqual([["export.document",{stage,outcome:"failed",cleanup:"failed",notes:3,readInFull:0}]]);
});

test("an existing file is neither changed nor removed; a broken write is cleaned up or named",async()=>{
  const p=await preview();
  mockFile.size=10;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("Он не изменён");
  expect(mockFile).toMatchObject({text:"",deleted:0});
  mockFile.size=0;mockFile.failWrite=true;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("Неполный файл удалён");
  mockFile.failDelete=true;
  await expect(saveExport("me",p,()=>true)).rejects.toThrow("Удалите его вручную");
});

const options=(patch:Partial<DirectAgentOptions>={}):DirectAgentOptions=>({prompt:"Сохрани теплицу в файл",history:[],
  settings:{provider:"openai-compatible",model:"m",baseUrl:"https://model.example/v1",apiKey:"k",webSearchKey:""},
  propose:jest.fn(),verifyNotes:jest.fn(),lookup:jest.fn(async()=>[{id:"A",title:"Запись A",body:"Полив утром",version:1},{id:"B",title:"Запись B",body:"Рассада",version:1}]),
  list:async(o,prev)=>listAllowedNotes(db as never,o,prev) as never,read:jest.fn(),
  previewExport:r=>previewExport(db as never,r),...patch});
const empty=Object.fromEntries(["query","collectionId","queryTerms","knownBefore","savedFrom","savedBefore","publicationFrom","publicationBefore",
  "periodFrom","periodBefore","readPage","limit","beforeUpdatedAt","beforeCreatedAt","beforeId"].map(k=>[k,null]));
const list=(patch:object={})=>({...empty,includeDescendants:false,linksOnly:false,unknownPublicationOnly:false,...patch});
const ask=(patch:object={})=>({title:"Теплица",summary:"",texts:true,all:true,notes:[],exclude:[],...patch});

test("the model names a list it has just received, the app gathers the rest of it",async()=>{
  const c=createToolCatalog(options(),[]);
  expect(await c.run("propose_export_notes",ask())).toMatchObject({reason:"no_list"});
  expect(await c.run("propose_export_notes",ask({all:false,notes:["A"]}))).toMatchObject({reason:"unknown_note"});
  expect(await c.run("propose_export_notes",ask({all:false}))).toMatchObject({reason:"invalid_arguments"});
  expect(await c.run("propose_export_notes",ask({texts:false}))).toMatchObject({reason:"invalid_arguments"});
  await c.run("list_local_notes",list({limit:1}));
  expect(await c.run("propose_export_notes",ask({exclude:["C"]}))).toMatchObject({reason:"unknown_note"});
  expect(await c.run("propose_export_notes",ask({exclude:["A"]}))).toMatchObject({saved:false,notes:2});
  c.forRequest(3);
  expect(await c.run("propose_export_notes",ask())).toMatchObject({error:"export_already_proposed"});
  expect(c.finish().exportProposal).toMatchObject({titles:["Запись B","Запись C"]});
  expect(diagnosticToolArguments("propose_export_notes",ask({summary:"личное"}))).toBeUndefined();
});

test("sources of the summary become numbers of notes in the file, a foreign one is named as absent",async()=>{
  const c=createToolCatalog(options(),[]);
  const found=await c.run("search_local_notes",{query:"теплица"}) as {notes:{id:string;linkAs:string}[]};
  const label=(id:string)=>found.notes.find(n=>n.id===id)!.linkAs;
  await c.run("propose_export_notes",ask({all:false,notes:["B"],summary:"Рассада "+label("B")+". Полив "+label("A")+". Плод [[M99]]. Счёт [[N7:0-3]]."}));
  const proposal=c.finish().exportProposal!;
  expect(proposal.summary).toBe("Рассада (запись 1). Полив (источника нет в этом файле). Плод (источник не проверен). Счёт (источник не проверен).");
  const handler=proposalHandlers.find(h=>h.kind==="export_notes")!;
  const view=handler.present(proposal);
  expect(view.lines).toEqual(["Теплица. Полные тексты записей: 1","Сводка — "+proposal.summary,"Для сводки помощник прочитал целиком записей: 0 из 1.","1. Запись B"]);
  expect(view.note).toContain("без шифрования");
});

test("a short label of a read note names it in the file, an unread or invented one does not",async()=>{
  const c=createToolCatalog(options({verifyNotes:jest.fn(async()=>undefined),
    read:jest.fn(async(id:string,version:number,offset=0)=>({id,revision:version,title:"Запись "+id,content:"Полив 100 ₽",offset,totalChars:11,hasMore:false,
      evidence:{recordId:id,recordVersion:version,startChar:0,endChar:11,coverage:"complete" as const,originalPage:null,originalTime:null}}))}),[]);
  await c.run("search_local_notes",{query:"теплица"});
  expect(await c.run("read_local_note",{id:"A",version:1})).toMatchObject({citeAs:"N1"});
  expect(await c.run("read_local_note",{id:"B",version:1})).toMatchObject({citeAs:"N2"});
  await c.run("propose_export_notes",ask({all:false,notes:["B"],
    summary:"Целиком [[N2]]. Место [[N2:6-11]]. Вне файла [[N1]]. Чужое место [[N2:0-99]]. Вымысел [[N3]]."}));
  expect(c.finish().exportProposal!.summary).toBe("Целиком (запись 1). Место (запись 1). Вне файла (источника нет в этом файле). Чужое место (источник не проверен). Вымысел (источник не проверен).");
});

test("a card is not restored after a restart, its receipt is",()=>{
  const row={id:"r",role:"assistant",text:"Готово"};
  const stored=(patch:object)=>parseConversation(JSON.stringify({id:"c",title:"t",createdAt:"2026-12-29T00:00:00.000Z",updatedAt:"2026-12-29T00:00:00.000Z",
    rows:[{...row,...patch}],drafts:[]}))!.rows[0];
  expect(rowProposals(stored({exportProposal:{title:"x",members:[]}}))).toEqual([]);
  expect(stored({exportReceipt:{exported:3}}).exportReceipt).toEqual({exported:3});
  expect(stored({exportReceipt:{exported:0}}).exportReceipt).toBeUndefined();
});
