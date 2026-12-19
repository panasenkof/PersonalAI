import { selectSavedAiArticles,savedArticleToolIntent } from "../../direct-agent/article-selection";
import * as calendar from "../temporal-claims";
import { standardCollectionIds } from "../sections";
import { countAllowedNotes, listAllowedNotes, createCatalogGuard } from "../agent-catalog";
jest.mock("expo-crypto",()=>({
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_algorithm:string,text:string)=>
    require("node:crypto").createHash("sha256").update(text).digest("hex"),
}));
const { DatabaseSync } = require("node:sqlite");
const { SCHEMA_SQL } = require("../storage");
class Db {
  sqlite = new DatabaseSync(":memory:");
  constructor() {
    this.sqlite.exec(SCHEMA_SQL);
    for (const [id, sensitivity] of [["c-standard", "standard"], ["c-secret", "secret"]]) {
      this.sqlite.prepare("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at) VALUES (?,?,?,?,?)")
        .run(id, id, id, sensitivity, "2026-01-01");
    }
  }
  add(id: string, col: string, status: string, sensitivity: string, title: string, updated: string) {
    this.sqlite.prepare(`INSERT INTO memory_entities(
      id,collection_id,domain,title,payload_json,record_status,sensitivity,created_at,updated_at,record_version,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, col, "notes", title, JSON.stringify({ body: title }), status, sensitivity,
        "2025-01-01", updated, 1, "note");
    this.sqlite.prepare("INSERT INTO memory_search_fts(entity_id,chunk_id,title,body,terms,aliases) VALUES (?,?,?,?,?,?)")
      .run(id, id + ":0", title, title, "", "");
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T|null> {
    return (this.sqlite.prepare(sql).get(...params) as T) || null;
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }
}
test("exact filtered count excludes private, secret, archived and trashed data", async () => {
  const db = new Db();
  db.add("a", "c-standard", "active", "standard", "Квитанция январь", "2026-10-05T00:00:00Z");
  db.add("b", "c-standard", "active", "inherit", "Квитанция март", "2026-10-04T00:00:00Z");
  db.add("c", "c-standard", "active", "sensitive", "Квитанция секрет", "2026-10-03T00:00:00Z");
  db.add("d", "c-secret", "active", "standard", "Квитанция тайна", "2026-10-02T00:00:00Z");
  db.add("e", "c-standard", "archived", "standard", "Квитанция архив", "2026-10-01T00:00:00Z");
  expect(await countAllowedNotes(db as never)).toEqual({
    count: 2, scope: "standard_active_notes", matchMode: "all_allowed",
  });
  expect(await countAllowedNotes(db as never, { query: "Квитанция" })).toEqual({
    count: 2, scope: "standard_active_notes", matchMode: "exact_fts_phrase",
  });
  expect((await listAllowedNotes(db as never)).records.map(v => v.id)).toEqual(["a", "b"]);
  await expect(countAllowedNotes(db as never, { collectionId: "c-secret" })).rejects.toThrow("catalog_scope_unavailable");
});

test("nested collections count direct or subtree explicitly without leaking protected nodes", async () => {
  const db = new Db();
  for (const [id, parent, sensitivity] of [
    ["child-standard", "c-standard", "standard"],
    ["grandchild-standard", "child-standard", "standard"],
    ["child-private", "c-standard", "secret"],
  ] as string[][]) {
    db.sqlite.prepare("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at,parent_id) VALUES(?,?,?,?,?,?)")
      .run(id,id,id,sensitivity,"2026-11-01",parent);
  }
  db.add("root", "c-standard", "active", "inherit", "Заметка корень", "2026-11-01");
  db.add("child", "child-standard", "active", "inherit", "Заметка ребёнок", "2026-11-02");
  db.add("grandchild", "grandchild-standard", "active", "inherit", "Заметка потомок", "2026-11-03");
  db.add("secret", "child-private", "active", "standard", "Тайная заметка", "2026-11-03");

  expect(await countAllowedNotes(db as never,{collectionId:"c-standard"}))
    .toMatchObject({count:1,collectionScope:"direct",collectionId:"c-standard"});
  expect(await countAllowedNotes(db as never,{collectionId:"c-standard",includeDescendants:true}))
    .toMatchObject({count:3,collectionScope:"subtree",collectionId:"c-standard"});
  expect(await countAllowedNotes(db as never,{collectionId:"child-standard",includeDescendants:true}))
    .toMatchObject({count:2,collectionScope:"subtree"});
  await expect(countAllowedNotes(db as never,{includeDescendants:true}))
    .rejects.toThrow("invalid_catalog_scope");
  await expect(countAllowedNotes(db as never,{collectionId:"not-found"}))
    .rejects.toThrow("catalog_scope_unavailable");
});

test("list is keyset-paged, no bodies leave SQLCipher and count ignores cursor", async () => {
  const db = new Db();
  for (let i = 0; i < 5; i++) db.add(String(i), "c-standard", "active", "standard",
    "Рецепт " + i, "2026-10-0" + (i+1) + "T00:00:00Z");
  const first = await listAllowedNotes(db as never, { limit: 2 });
  expect(first.records.map(x => x.id)).toEqual(["4","3"]);
  expect(first.contentIncluded).toBe(false);
  expect(JSON.stringify(first)).not.toContain("payload_json");
  expect(first.nextCursor).toBeDefined();
  const next = await listAllowedNotes(db as never, { limit: 2, ...first.nextCursor });
  expect(next.records.map(x => x.id)).toEqual(["2","1"]);
  expect((await countAllowedNotes(db as never)).count).toBe(5);
  await expect(listAllowedNotes(db as never, { limit: 100 })).rejects.toThrow("invalid_catalog_limit");
  await expect(listAllowedNotes(db as never, { beforeId: "1" })).rejects.toThrow("invalid_catalog_cursor");
});

test("stage 9A searches only dated active standard saved links with an exact scoped count", async () => {
  const db = new Db();
  for (const [id,col,status,sensitivity,title,created,source] of [
    ["a","c-standard","active","inherit","Нейросети сегодня","2026-11-06T10:00:00.000Z","https://example.org/a"],
    ["b","c-standard","active","standard","Искусственный интеллект вчера","2026-11-04T10:00:00.000Z","https://example.org/b"],
    ["c","c-standard","active","standard","Нейросети старые","2026-10-25T10:00:00.000Z","https://example.org/c"],
    ["d","c-secret","active","standard","Нейросети тайна","2026-11-06T10:00:00.000Z","https://example.org/d"],
    ["e","c-standard","active","sensitive","Нейросети секрет","2026-11-06T10:00:00.000Z","https://example.org/e"],
    ["f","c-standard","trashed","standard","Нейросети мусор","2026-11-06T10:00:00.000Z","https://example.org/f"],
    ["g","c-standard","active","standard","Нейросети без ссылки","2026-11-06T10:00:00.000Z",""],
    ["h","c-standard","active","standard","Ремонт автомобиля","2026-11-06T10:00:00.000Z","https://example.org/h"],
  ] as string[][]) {
    db.add(id,col,status,sensitivity,title,"2026-11-06T11:00:00.000Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,payload_json=? WHERE id=?")
      .run(created,JSON.stringify({body:title,...(source?{source_url:source}:{})}),id);
  }
  const filters = {queryTerms:["ИИ","AI","нейросети","искусственный интеллект"],
    savedFrom:"2026-10-31T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z",
    linkedOnly:true,sortBySaved:true};
  expect(await countAllowedNotes(db as never,filters)).toMatchObject({count:2,matchMode:"one_of_fts_phrases"});
  const page=await listAllowedNotes(db as never,{...filters,limit:8});
  expect(page.records.map(x=>x.id)).toEqual(["a","b"]);
  expect(page.records[0].createdAt).toBe("2026-11-06T10:00:00.000Z");
  expect(JSON.stringify(page)).not.toContain("payload_json");
});

test("bounded OR-FTS rejects unsafe query terms and inconsistent date windows", async () => {
  const db = new Db();
  await expect(listAllowedNotes(db as never,{queryTerms:[]})).rejects.toThrow("invalid_catalog_query_terms");
  await expect(listAllowedNotes(db as never,{queryTerms:["neural", " "]})).rejects.toThrow("invalid_catalog_query_terms");
  await expect(listAllowedNotes(db as never,{query:"AI",queryTerms:["ИИ"]})).rejects.toThrow("invalid_catalog_query_terms");
  await expect(listAllowedNotes(db as never,{savedFrom:"2026-11-07T00:00:00.000Z",savedBefore:"2026-11-06T00:00:00.000Z"})).rejects.toThrow("invalid_catalog_date_window");
});

test("stage 9A2: saved-date paging handles tied timestamps without duplicates or omissions", async () => {
  const db = new Db();
  for (let i = 0; i < 23; i++) {
    db.add("p" + String(i).padStart(2,"0"), "c-standard", "active", "standard",
      "Нейросети " + i, "2026-11-06T13:00:00.000Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,payload_json=? WHERE id=?")
      .run(i < 14 ? "2026-11-05T12:00:00.000Z" : "2026-11-04T12:00:00.000Z",
        JSON.stringify({body:"Нейросети",source_url:"https://example.org/" + i}),
        "p" + String(i).padStart(2,"0"));
  }
  const filters = {queryTerms:["нейросети"], linkedOnly:true,sortBySaved:true,
    savedFrom:"2026-11-01T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z"};
  const seen: string[] = [];
  let cursor: {beforeCreatedAt:string;beforeId:string}|undefined;
  for (let pageNum=0;pageNum<4;pageNum++) {
    const page=await listAllowedNotes(db as never,{...filters,...cursor,limit:8});
    seen.push(...page.records.map(x=>x.id));
    if (!page.hasMore) { expect(page.nextCursor).toBeUndefined(); break; }
    expect(page.nextCursor?.beforeCreatedAt).toBeDefined();
    cursor=page.nextCursor as {beforeCreatedAt:string;beforeId:string};
  }
  expect(seen).toHaveLength(23);
  expect(new Set(seen).size).toBe(23);
  expect((await countAllowedNotes(db as never,filters)).count).toBe(23);
  await expect(listAllowedNotes(db as never,{...filters,beforeCreatedAt:"bad",beforeId:"p00"}))
    .rejects.toThrow("invalid_catalog_saved_cursor");
  await expect(listAllowedNotes(db as never,{...filters,beforeId:"p00"}))
    .rejects.toThrow("invalid_catalog_saved_cursor");
  await expect(listAllowedNotes(db as never,{beforeCreatedAt:"2026-11-05T12:00:00.000Z",beforeId:"p00"}))
    .rejects.toThrow("invalid_catalog_cursor");
});

test("stage 9A3 arbitrary-topic phrase is scoped and excludes other subjects",async()=>{
  const db=new Db();
  for(const [id,col,title] of [
    ["car","c-standard","Ремонт автомобиля — замена масла"],
    ["unrelated","c-standard","Модели ИИ для телефона"],
    ["secret","c-secret","Ремонт автомобиля тайный"],
  ] as string[][]){
    db.add(id,col,"active","standard",title,"2026-11-06T10:00:00.000Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,payload_json=? WHERE id=?")
      .run("2026-11-06T10:00:00.000Z",JSON.stringify({body:title,source_url:"https://example.org/"+id}),id);
  }
  const opts={queryTerms:["Ремонт автомобиля"],savedFrom:"2026-11-01T00:00:00.000Z",
    savedBefore:"2026-11-07T00:00:00.000Z",linkedOnly:true,sortBySaved:true};
  expect((await countAllowedNotes(db as never,opts)).count).toBe(1);
  expect((await listAllowedNotes(db as never,{...opts,limit:8})).records.map(x=>x.id)).toEqual(["car"]);
});

test("9A4 exact-link duplicate candidates count only accessible active notes",async()=>{
  const db=new Db();
  for(const [id,col,status,sens,url] of [
    ["a","c-standard","active","standard","https://example.org/article?ref=1"],
    ["b","c-standard","active","inherit","https://example.org/article?ref=1"],
    ["c","c-standard","active","standard","https://example.org/article?ref=2"],
    ["s","c-secret","active","standard","https://example.org/article?ref=1"],
    ["p","c-standard","active","sensitive","https://example.org/article?ref=1"],
    ["t","c-standard","trashed","standard","https://example.org/article?ref=1"],
  ] as string[][]) {
    db.add(id,col,status,sens,"Нейросети "+id,"2026-11-06T12:00:00.000Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,payload_json=? WHERE id=?")
      .run("2026-11-06T10:00:00.000Z",JSON.stringify({body:"Нейросети",source_url:url}),id);
  }
  const opts={queryTerms:["Нейросети"],savedFrom:"2026-11-01T00:00:00.000Z",
    savedBefore:"2026-11-07T00:00:00.000Z",linkedOnly:true,sortBySaved:true};
  const page=await listAllowedNotes(db as never,{...opts,limit:8});
  const duplicates=Object.fromEntries(page.records.map(n=>[n.id,n.duplicateCount]));
  expect(duplicates).toEqual({a:1,b:1,c:0});
  expect((await countAllowedNotes(db as never,opts)).count).toBe(3);
  expect(JSON.stringify(page)).not.toContain("source_url");
  expect(JSON.stringify(page)).not.toContain("example.org");
});

test("9A5b: publication-day window uses only explicit source metadata, not note save time",async()=>{
  const db=new Db();
  for(const [id,col,status,sensitivity,created,pub,evidence] of [
    ["pub-in","c-standard","active","standard","2026-10-01T12:00:00.000Z","2026-11-03","html_meta"],
    ["pub-old","c-standard","active","standard","2026-11-06T12:00:00.000Z","2026-10-25","html_meta"],
    ["unknown","c-standard","active","standard","2026-11-06T12:00:00.000Z","",""],
    ["untrusted","c-standard","active","standard","2026-11-06T12:00:00.000Z","2026-11-03",""],
    ["private","c-secret","active","standard","2026-11-06T12:00:00.000Z","2026-11-03","html_meta"],
    ["trashed","c-standard","trashed","standard","2026-11-06T12:00:00.000Z","2026-11-03","html_meta"],
  ] as string[][]){
    db.add(id,col,status,sensitivity,"Нейросети "+id,"2026-11-06T12:00:00.000Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,payload_json=? WHERE id=?")
      .run(created,JSON.stringify({body:"Нейросети",source_url:"https://example.org/"+id,
        ...(pub?{source_publication_date:pub,source_publication_evidence:evidence,
          source_publication_attribute:"article:published_time"}:{})}),id);
  }
  const base={queryTerms:["Нейросети"],linkedOnly:true,sortBySaved:true};
  const pub={...base,publicationFrom:"2026-10-31",publicationBefore:"2026-11-07"};
  expect((await countAllowedNotes(db as never,pub)).count).toBe(1);
  const found=await listAllowedNotes(db as never,{...pub,limit:8});
  expect(found.records.map(x=>x.id)).toEqual(["pub-in"]);
  expect(found.records[0].publicationDay).toBe("2026-11-03");
  expect((await countAllowedNotes(db as never,{...base,unknownPublicationOnly:true})).count).toBe(2);
  expect((await countAllowedNotes(db as never,base)).count).toBe(4);
  await expect(countAllowedNotes(db as never,{...base,publicationFrom:"2026-02-30",publicationBefore:"2026-11-07"}))
    .rejects.toThrow("invalid_catalog_publication_window");
  await expect(listAllowedNotes(db as never,{...base,publicationFrom:"2026-10-31"}))
    .rejects.toThrow("invalid_catalog_publication_window");
  await expect(listAllowedNotes(db as never,{...pub,savedFrom:"2026-11-01T00:00:00.000Z"}))
    .rejects.toThrow("invalid_catalog_publication_window");
  await expect(countAllowedNotes(db as never,{unknownPublicationOnly:true}))
    .rejects.toThrow("invalid_catalog_publication_window");
});

test("X014: the same tree governs SQL metadata, counts, duplicates and the enrichment queue",async()=>{
  const db=new Db();
  try{
    const {staleIndexTerms}=require("../repository/index-terms");
    for(const [id,parent] of [["inbox",null],["documents",null],["a","c-secret"],["b","inbox"],
        ["c","documents"],["d","c-standard"],["e","d"]] as const){
      db.sqlite.prepare("INSERT INTO memory_collections(id,name,slug,sensitivity,created_at,parent_id) VALUES(?,?,?,'standard','now',?)")
        .run(id,id,id,parent);
      db.add("note-"+id,id,"active","inherit","Совпадение","2026-01-01");
    }
    const rows=db.sqlite.prepare("SELECT * FROM memory_collections").all();
    const allowed=standardCollectionIds(rows);
    expect([...allowed].sort()).toEqual(["c-standard","d","e"]);
    db.sqlite.exec(`UPDATE memory_entities SET payload_json='{"source_url":"https://test.invalid/"}'`);
    const page=await listAllowedNotes(db as never,{linkedOnly:true});
    expect(page.records.map(r=>r.id).sort()).toEqual(["note-d","note-e"]);
    expect(page.records.map(r=>r.duplicateCount)).toEqual([1,1]);
    expect((await countAllowedNotes(db as never)).count).toBe(2);
    await expect(countAllowedNotes(db as never,{collectionId:"b"})).rejects.toThrow("catalog_scope_unavailable");
    expect((await staleIndexTerms(db,"model:auto")).sort()).toEqual(["note-d","note-e"]);
  }finally{db.sqlite.close();}
});

test("coverage rechecks the exact prefix even at equal timestamps and equal counts",async()=>{
  const db=new Db();
  const stamp="2026-03-02T00:00:00.000Z";
  const add=(id:string)=>db.add(id,"c-standard","active","inherit","Дневник "+id,stamp);
  ["a","b","c","d"].forEach(add);
  const scope={query:"Дневник",limit:2};
  const first=await listAllowedNotes(db as never,scope);
  const next={...scope,...first.nextCursor};
  expect(first).toMatchObject({metadataCoverage:"partial",hasMore:true});
  expect((await listAllowedNotes(db as never,next)).metadataCoverage).toBe("partial");
  const last=await listAllowedNotes(db as never,next,first.records);
  expect(last.metadataCoverage).toBe("complete_for_filter");
  expect([...first.records,...last.records].map(n=>n.id)).toEqual(["d","c","b","a"]);
  db.sqlite.exec("UPDATE memory_entities SET record_version=2 WHERE id='d'");
  await expect(listAllowedNotes(db as never,next,first.records)).rejects.toThrow("catalog_changed");
  db.sqlite.exec("UPDATE memory_entities SET sensitivity='sensitive' WHERE id='d'");
  add("e");
  expect((await countAllowedNotes(db as never,scope)).count).toBe(4);
  await expect(listAllowedNotes(db as never,next,first.records)).rejects.toThrow("catalog_changed");
  await expect(listAllowedNotes(db as never,{collectionId:"c-secret"})).rejects.toThrow("catalog_scope_unavailable");
});

function dateCatalog(db:Db) {
  const {createToolCatalog}=require("../../direct-agent/tool-catalog") as typeof import("../../direct-agent/tool-catalog");
  return createToolCatalog({settings:{provider:"openai",model:"offline",baseUrl:"https://api.openai.com/v1",
    apiKey:"example",webSearchKey:"",allowWeb:false},prompt:"Проверь сохранённое за период",
    history:[],lookup:jest.fn(),propose:jest.fn(),
    list:(options,prior)=>listAllowedNotes(db as never,options,prior),
    count:options=>countAllowedNotes(db as never,options),
  },[],[],[]);
}

test("GAP-1: the same local calendar and scope constrain counting, paging and continuation",async()=>{
  const db=new Db();
  try {
    const midnight=new Date(2026,1,1).getTime(),next=new Date(2026,2,1).getTime();
    for(const [id,ms] of [["early",midnight-1],["start",midnight],["finish",next-1],
      ["end",next],["closed",midnight+9]] as const) {
      db.add(id,id==="closed"?"c-secret":"c-standard","active","standard","Остров",new Date(next-ms+midnight).toISOString());
      db.sqlite.prepare("UPDATE memory_entities SET created_at=? WHERE id=?").run(new Date(ms).toISOString(),id);
    }
    const cat=dateCatalog(db);
    const filter={query:null,collectionId:null,savedFrom:"2026-02-01",savedBefore:"2026-03-01"};
    expect(await cat.run("count_local_notes",filter)).toMatchObject({count:2});
    const page=await cat.run("list_local_notes",{...filter,limit:1});
    expect(page).toMatchObject({records:[{id:"finish"}],metadataCoverage:"partial",hasMore:true,
      nextCursor:{beforeId:"finish",beforeCreatedAt:new Date(next-1).toISOString()}});
    const rest={...filter,...page.nextCursor as object,limit:1};
    expect(await cat.run("list_local_notes",{...rest,savedBefore:"2026-03-02"})).toHaveProperty("error");
    expect(await cat.run("list_local_notes",rest)).toMatchObject({
      records:[{id:"start"}],metadataCoverage:"complete_for_filter",hasMore:false});
    expect(await cat.run("list_local_notes",rest)).toHaveProperty("error");
    const utc={savedFrom:new Date(midnight).toISOString(),savedBefore:new Date(next).toISOString()};
    expect(await cat.run("count_local_notes",utc)).toMatchObject({count:2});
  } finally {db.sqlite.close();}
});

test("GAP-1: publication claims, untrusted dates and ordinary notes do not collapse into one period",async()=>{
  const db=new Db();
  try {
    for(const [id,date] of [["known","2026-02-16"],["unknown",""],["other","2026-03-01"],["bad","2026-02-30"],["plain",""]] as const){
      db.add(id,"c-standard","active","standard","Уход",new Date(2026,2,5).toISOString());
      if(id!=="plain")db.sqlite.prepare("UPDATE memory_entities SET payload_json=? WHERE id=?").run(JSON.stringify({
        source_url:"https://example.test/"+id,source_publication_date:date,
        source_publication_evidence:"html_meta",source_publication_attribute:"datePublished"}),id);
    }
    const cat=dateCatalog(db);
    for(const [opts,expected] of [
      [{publicationFrom:"2026-02-01",publicationBefore:"2026-03-01"},["known"]],
      [{unknownPublicationOnly:true},["bad","unknown"]],
    ] as const){
      expect(await cat.run("count_local_notes",opts)).toMatchObject({count:expected.length});
      const result=await cat.run("list_local_notes",opts);
      expect((result.records as Array<{id:string}>).map(r=>r.id).sort()).toEqual(expected);
    }
  } finally {db.sqlite.close();}
});

test.each([
  {savedFrom:"2026-02-30T00:00:00.000Z",savedBefore:"2026-04-01T00:00:00.000Z"},
  {savedFrom:"2026-02-01",savedBefore:"2026-02-01"},
  {savedFrom:"2026-01-01",savedBefore:"2026-01-05T00:00:00.000Z"},
  {publicationFrom:"2026-01-01"},{unknownPublicationOnly:true,savedFrom:"2026-01-01",savedBefore:"2026-02-01"},
  {query:7},{query:"  "},{includeDescendants:true},{beforeId:"guessed"},{eventFrom:"2026-03-01"},
])("GAP-1: a bad or incompatible constraint cannot broaden scope %#",async filter=>{
  const db=new Db();
  try {
    const cat=dateCatalog(db);
    for(const name of ["list_local_notes","count_local_notes"])
      expect(await cat.run(name,filter)).toHaveProperty("error");
  } finally {db.sqlite.close();}
});

test("GAP-1: both strict tool schemas advertise every filter, allow an unfiltered call and reject extra fields",async()=>{
  const db=new Db();
  try {
    const cat=dateCatalog(db);
    for(const name of ["list_local_notes","count_local_notes"]){
      const params=cat.definitions.find(d=>d.name===name)!.parameters as {
        properties:Record<string,{type:string|string[]}>;required:string[];additionalProperties:boolean};
      expect(params.additionalProperties).toBe(false);
      expect([...params.required].sort()).toEqual(Object.keys(params.properties).sort());
      const all=Object.fromEntries(Object.entries(params.properties).map(([k,v])=>[k,v.type==="boolean"?false:null]));
      expect(await cat.run(name,all)).toHaveProperty("scope","standard_active_notes");
      expect(await cat.run(name,{...all,unexpected:true})).toHaveProperty("error");
    }
  } finally {db.sqlite.close();}
});

test("GAP-1: the saved interval survives a change of time zone between count and list",async()=>{
  const db=new Db();
  const boundary=jest.spyOn(calendar,"calendarBoundary");
  try {
    const filter={savedFrom:"2026-03-08",savedBefore:"2026-03-09"};
    db.add("late","c-standard","active","standard","Дом","2026-03-08T23:59:59.999Z");
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?").run(new Date(2026,2,8,23,59).toISOString());
    const cat=dateCatalog(db);
    expect(await cat.run("count_local_notes",filter)).toMatchObject({count:1});
    boundary.mockImplementation(day=>new Date(new Date(day+"T00:00:00").getTime()-60*60*1000));
    expect(await cat.run("list_local_notes",filter)).toMatchObject({records:[{id:"late"}]});
    expect(boundary).toHaveBeenCalledTimes(2);
    expect(await dateCatalog(db).run("list_local_notes",filter)).toMatchObject({records:[]});
  } finally {boundary.mockRestore();db.sqlite.close();}
});

test.each(["replace","insert","change version","withdraw"])("GAP-1: unchanged visible prefix cannot certify a changed tail (%s)",async change=>{
  const db=new Db();
  try {
    for(let i=0;i<271;i++)db.add("n"+String(i).padStart(3,"0"),"c-standard","active","standard","Родник","2026-03-08T10:00:00.000Z");
    const guard=createCatalogGuard(),opts={query:"Родник",limit:2};
    const first=await listAllowedNotes(db as never,opts,undefined,guard);
    expect(first.records.map(n=>n.id)).toEqual(["n270","n269"]);
    expect(first.metadataCoverage).toBe("partial");
    expect(JSON.stringify(first)).not.toContain("n268");
    const update=(sql:string)=>db.sqlite.exec("UPDATE memory_entities SET "+sql+" WHERE id='n263'");
    if(change==="insert")db.add("n220x","c-standard","active","standard","Родник","2026-03-08T10:00:00.000Z");
    if(change==="replace"){
      update("record_status='trashed'");
      db.add("n222y","c-standard","active","standard","Родник","2026-03-08T10:00:00.000Z");
      expect((await countAllowedNotes(db as never,opts)).count).toBe(271);
    }
    if(change==="change version")update("record_version=record_version+1");
    if(change==="withdraw")update("sensitivity='secret'");
    const next={...opts,...first.nextCursor};
    await expect(listAllowedNotes(db as never,next,first.records,guard)).rejects.toThrow("catalog_changed");
    await expect(guard.verify(db as never)).rejects.toThrow("catalog_changed");
  } finally {db.sqlite.close();}
});

test("GAP-1: an empty exact count is protected and unrelated changes do not invalidate it",async()=>{
  const db=new Db();
  try {
    const guard=createCatalogGuard(),opts={query:"Смета"};
    expect(guard.active()).toBe(false);
    const count=await countAllowedNotes(db as never,opts,guard);
    expect(count).toEqual({count:0,scope:"standard_active_notes",matchMode:"exact_fts_phrase"});
    expect(guard.active()).toBe(true);
    db.add("outside","c-standard","active","standard","Платёж","2026-05-01");
    db.add("hidden","c-secret","active","standard","Смета","2026-05-01");
    await guard.verify(db as never);
    expect(await listAllowedNotes(db as never,opts,undefined,guard)).toMatchObject({metadataCoverage:"complete_for_filter",records:[]});
    db.add("new","c-standard","active","standard","Смета","2026-05-01");
    await expect(guard.verify(db as never)).rejects.toThrow("catalog_changed");
  } finally {db.sqlite.close();}
});

test("GAP-1: unchanged pages reuse the check, a fresh connection with equal counters must prove membership again",async()=>{
  const db=new Db(),other=new Db();
  try {
    for(const [connection,last] of [[db,"a"],[other,"b"]] as const){
      for(const id of ["c",last])connection.add(id,"c-standard","active","standard","Список","2026-03-08T10:00:00.000Z");
    }
    const guard=createCatalogGuard();
    const reads=jest.spyOn(db,"getAllAsync");
    const count=await countAllowedNotes(db as never,{},guard);
    const first=await listAllowedNotes(db as never,{limit:1},undefined,guard);
    const last=await listAllowedNotes(db as never,{limit:1,...first.nextCursor},first.records,guard);
    expect([...first.records,...last.records].map(r=>r.id)).toEqual(["c","a"]);
    expect(last.metadataCoverage).toBe("complete_for_filter");
    expect(count.count).toBe(2);
    await guard.verify(db as never);
    expect(reads.mock.calls.filter(([sql])=>sql.includes("ORDER BY e.rowid LIMIT"))).toHaveLength(1);
    await expect(guard.verify(other as never)).rejects.toThrow("catalog_changed");
  } finally {db.sqlite.close();other.sqlite.close();}
});

test("GAP-1: the saved article adapter also protects the unknown publication group",async()=>{
  const db=new Db();
  try {
    const guard=createCatalogGuard(),intent=savedArticleToolIntent("Груша","last7days","published",new Date(2026,3,7))!;
    const link=(id:string,date:string)=>{
      db.add(id,"c-standard","active","standard","Груша","2026-04-04T10:00:00.000Z");
      db.sqlite.prepare("UPDATE memory_entities SET payload_json=? WHERE id=?").run(JSON.stringify({
        source_url:"https://example.test/"+id,source_publication_date:date,
        source_publication_evidence:"html_meta",source_publication_attribute:"datePublished"}),id);
    };
    link("p","2026-04-05");
    const page=await selectSavedAiArticles("guest",intent,db as never,undefined,guard);
    expect(page).toMatchObject({count:1,unknownPublicationCount:0,records:[{id:"p"}]});
    link("q","2026-01-03");
    await guard.verify(db as never);
    link("r","unknown");
    await expect(guard.verify(db as never)).rejects.toThrow("catalog_changed");
  } finally {db.sqlite.close();}
});

test("GAP-1: the metadata page cannot reintroduce a phone or email via a label",async()=>{
  const db=new Db();
  try {
    db.add("known","c-standard","active","standard","Позвонить +39 345 111 22 33","2026-03-08T10:00:00.000Z");
    db.sqlite.exec("UPDATE memory_collections SET name='mail@example.test' WHERE id='c-standard'");
    const page=await listAllowedNotes(db as never);
    expect(page.records).toMatchObject([{id:"known",title:"Запись",section:"Раздел"}]);
    expect(db.sqlite.prepare("SELECT title FROM memory_entities WHERE id='known'").get().title).toContain("+39");
  } finally {db.sqlite.close();}
});

test("GAP-1: facts about a previous day are not necessarily known on that day",async()=>{
  const db=new Db();
  try {
    const midnight=new Date(2026,2,7).getTime(),stamp=(ms:number)=>new Date(midnight+ms).toISOString();
    const add=(id:string,created:number,updated=created,collection="c-standard")=>{
      db.add(id,collection,"active","standard","Платеж за 5 марта",stamp(updated));
      db.sqlite.prepare("UPDATE memory_entities SET created_at=? WHERE id=?").run(stamp(created),id);
    };
    add("earlier",-100);
    add("cutoff",0);
    add("correction",86400000);
    add("hidden",-400,2,"c-secret");
    const cat=dateCatalog(db),opts={knownBefore:"2026-03-07",query:"Платёж"};
    expect(await cat.run("count_local_notes",opts)).toMatchObject({
      count:1,knowledgeBefore:stamp(0),phraseScope:"current_index_only",historicalGaps:false});
    expect(await cat.run("list_local_notes",opts)).toMatchObject({
      records:[{id:"earlier"}],metadataCoverage:"complete_for_filter",historicalGaps:false});
    add("later-edit",-200,0);
    const partial=await cat.run("list_local_notes",opts);
    expect(partial).toMatchObject({records:[{id:"earlier"}],metadataCoverage:"partial",
      hasMore:false,historicalGaps:true});
    expect(JSON.stringify(partial)).not.toContain("later-edit");
    expect(await cat.run("count_local_notes",{...opts,query:"Изменено"})).toMatchObject({
      count:0,historicalGaps:true});
    expect(await cat.run("count_local_notes",{savedFrom:stamp(-1000),savedBefore:stamp(0)})).toMatchObject({count:2});
    const guard=createCatalogGuard();
    await countAllowedNotes(db as never,{knownBefore:stamp(0),query:"Изменено"},guard);
    db.sqlite.prepare("UPDATE memory_entities SET record_status='trashed' WHERE id=?").run("later-edit");
    await expect(guard.verify(db as never)).rejects.toThrow("catalog_changed");
  } finally {db.sqlite.close();}
});

test.each([{knownBefore:"2025-02-29"},{knownBefore:7},{knownBefore:"2026-03-07",unknownPublicationOnly:true},
  {knownBefore:"2026-03-07",savedFrom:"2025-01-01",savedBefore:"2026-01-01"}])(
  "GAP-1: invalid historical bounds must not fall through to a present-day list %#",async args=>{
    const db=new Db();
    try {
      const cat=dateCatalog(db);
      for(const tool of ["count_local_notes","list_local_notes"])expect(await cat.run(tool,args)).toHaveProperty("error");
    } finally {db.sqlite.close();}
  });

test("Only a previously issued prefix in the same live predicate and order skips the SQL prefix read",async()=>{
  const db=new Db();
  try{
    const stamp="2026-03-08T10:00:00.000Z";
    for(const id of ["c","b","a"])db.add(id,"c-standard","active","standard","Перец",stamp);
    db.sqlite.prepare("UPDATE memory_entities SET created_at=?").run(stamp);
    const guard=createCatalogGuard(),opts={limit:2};
    const reads=jest.spyOn(db,"getAllAsync");
    const count=()=>reads.mock.calls.filter(([sql])=>sql.startsWith("SELECT e.id,e.record_version,e.created_at,e.updated_at ")).length;
    const first=await listAllowedNotes(db as never,opts,undefined,guard);
    const next={...opts,...first.nextCursor};
    const prior=first.records.map(({id,version})=>({id,version}));
    for(const wrong of [[...prior].reverse(),prior.slice(1),[{...prior[0],version:5},prior[1]]])
      await expect(listAllowedNotes(db as never,next,wrong,guard)).rejects.toThrow("catalog_changed");
    await expect(listAllowedNotes(db as never,{...next,beforeId:"a"},prior,guard)).rejects.toThrow("catalog_changed");
    await expect(listAllowedNotes(db as never,{...next,beforeUpdatedAt:"2026-03-07T10:00:00.000Z"},prior,guard))
      .rejects.toThrow("catalog_changed");
    const before=count();
    expect((await listAllowedNotes(db as never,next,prior,guard)).records.map(n=>n.id)).toEqual(["a"]);
    expect(count()).toBe(before);
    await listAllowedNotes(db as never,next,prior);
    await listAllowedNotes(db as never,{...next,query:"Перец"},prior,guard);
    await listAllowedNotes(db as never,{sortBySaved:true,beforeCreatedAt:stamp,beforeId:"b"},prior,guard);
    expect(count()).toBe(before+3);
    await listAllowedNotes(db as never,opts,undefined,guard);
    db.add("hidden","c-secret","active","standard","Перец",stamp);
    await listAllowedNotes(db as never,next,prior,guard);
    expect(count()).toBe(before+4);
    db.sqlite.exec("UPDATE memory_entities SET record_version=4 WHERE id='a'");
    await expect(listAllowedNotes(db as never,next,prior,guard)).rejects.toThrow("catalog_changed");
  }finally{db.sqlite.close();}
});
