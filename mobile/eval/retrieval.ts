/** Optional, offline ablation for the frozen questions. No mobile imports of this module. */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { enrichEntity } from "../src/direct-agent/enrich";
import { readApprovedNote, searchApprovedNotes } from "../src/direct-agent/memory";
import { defaultDirectPreferences } from "../src/direct-agent/settings";
import { countAllowedNotes, listAllowedNotes } from "../src/local-memory/agent-catalog";
import { contentHash, foldText } from "../src/local-memory/query";
import { SqliteMemoryRepository } from "../src/local-memory/repository";
import { insertEntity } from "../src/local-memory/repository/entities";
import { vectorMatches } from "../src/local-memory/repository/vectors";
import { standardCollectionIds } from "../src/local-memory/sections";
import { SCHEMA_SQL } from "../src/local-memory/storage";
import { embeddingHash, embeddingText } from "../src/local-memory/vectors";
import { NodeSqlite } from "./evaluate";
import * as original from "./retrieval-fixture";
import * as transfer from "./retrieval-transfer";
const diagnostic=process.env.PIA_RETRIEVAL_TRANSFER==="1";
const {corpus,questions}=diagnostic ? transfer : original;
const {background}=original;

const model = "eval-minilm-onnx", dim = 384, date = "2026-01-01T00:00:00.000Z";
const now = () => Number(process.hrtime.bigint()) / 1e6;
const hidden = new Set(corpus.filter(n=>n.hidden).map(n=>n.id));
const sha = (data:Buffer|string) => createHash("sha256").update(data).digest("hex");

function encode(texts:string[], cache?:string) {
  const input = JSON.stringify(texts);
  if (!texts.length) return [];
  const bytes = cache ? readFileSync(cache) : execFileSync("python3",
    ["eval/retrieval-embeddings.py", process.env.PIA_RETRIEVAL_MODEL!], {input,maxBuffer:100_000_000});
  if (cache) { // Optional reuse only for the full, frozen background.
    assert.equal(sha(input),"3307ed2fad24c5e03420a0db3334c9bded8fb7c041e08fc31a7a27786aea3140");
    assert.equal(sha(bytes),"8cd8c8ce20dce9939619660a62e5b34c6ec7f007ed3a701e0beec0333a477fe5");
  }
  assert.equal(bytes.length,texts.length*dim*4);
  const all = new Float32Array(Uint8Array.from(bytes).buffer);
  return texts.map((_,i)=>all.subarray(i*dim,(i+1)*dim));
}

async function suggest(repo:SqliteMemoryRepository,id:string,terms:string[],tags:string[]) {
  const settings = {...defaultDirectPreferences,provider:"openai-compatible" as const,
    model:"offline",baseUrl:"https://model.example.org/v1",apiKey:"eval",webSearchKey:""};
  const content = JSON.stringify({terms,people:[],tags});
  const transport = (async()=>({ok:true,status:200,
    json:async()=>({choices:[{message:{role:"assistant",content}}]})})) as unknown as typeof fetch;
  assert.equal(await enrichEntity(repo,id,settings,transport),"enriched");
}

// Destructive diagnostic only after the last read on a throwaway copy.
// Record the observation without making loss of a manual tag a passing expectation.
async function observeRefresh(repo:SqliteMemoryRepository) {
  await suggest(repo,"hall",[],["индиго","сезон"]);
  const first = (await repo.entity("hall"))!;
  await repo.reviseEntity(first.id,first.record_version,{...first.payload,body:"Изменено только описание"},"user");
  const stale = (await repo.searchNotes("сезон")).some(n=>n.id===first.id);
  await suggest(repo,first.id,[],["осмотр"]);
  const tags = (await repo.entity(first.id))!.payload.tags;
  return {stale,manualRetained:Array.isArray(tags) && tags.includes("индиго")};
}

async function seed(db:NodeSqlite, repo:SqliteMemoryRepository, mode:string) {
  const open = await repo.createCollection({name:"Заметки",slug:"notes",sensitivity:"standard"});
  const closed = await repo.createCollection({name:"Документы",slug:"documents",sensitivity:"sensitive"});
  for (const n of corpus) {
    await insertEntity(db as never,{collection_id:n.hidden==="collection"?closed.id:open.id,
      domain:"notes",title:n.title,payload:{type:"note",title:n.title,body:n.body,
        ...(n.extracted?{extracted_text:n.extracted}:{}),...(n.manual?{tags:n.manual}:{})},
      sensitivity:n.hidden==="note"?"sensitive":"standard",source_kind:"user"},undefined,undefined,n.id);
    if (n.hidden==="archive") await repo.setEntityStatus(n.id,1,"archived");
    if (mode==="plain" || n.hidden) continue;
    await suggest(repo,n.id,n.words,[]);
  }
  db.sqlite.prepare("UPDATE memory_entities SET updated_at=?,created_at=?").run(date,date);
  return open.id;
}

// Same bulk-load boundary as synthetic-scale.test. One immutable chunk per distractor.
function extend(db:NodeSqlite, collection:string, from:number, to:number, vectors:Float32Array[]) {
  const sql = db.sqlite;
  const note = sql.prepare(`INSERT INTO memory_entities
    (id,collection_id,domain,title,payload_json,record_status,sensitivity,created_at,updated_at,record_version,kind)
    VALUES (?,?,'notes',?,?,'active','standard',?,?,1,'note')`);
  const chunk = sql.prepare("INSERT INTO memory_chunks(id,entity_id,ord,text,content_hash,created_at) VALUES (?,?,0,?,?,?)");
  const fts = sql.prepare("INSERT INTO memory_search_fts(entity_id,chunk_id,title,body,terms,aliases) VALUES (?,?,?,?,'','')");
  const vec = sql.prepare("INSERT INTO memory_vectors(chunk_id,model,dim,vector,content_hash) VALUES (?,?,?,?,?)");
  sql.exec("BEGIN");
  for (let i=from;i<to;i++) {
    const id = "bg-"+i, cid = id+":0", {title,body} = background(i);
    note.run(id,collection,title,JSON.stringify({body}),date,date);
    chunk.run(cid,id,body,contentHash(body),date);
    fts.run(id,cid,foldText(title),foldText(body));
  }
  const start = now();
  for (let i=from;i<to;i++) {
    const {title,body} = background(i);
    vec.run("bg-"+i+":0",model,dim,Buffer.from(vectors[i].buffer,vectors[i].byteOffset,dim*4),embeddingHash(title,body));
  }
  sql.exec("COMMIT");
  return now()-start;
}

async function verifyCatalog(db:NodeSqlite, repo:SqliteMemoryRepository) {
  const query = "Архипелаг";
  assert.equal((await countAllowedNotes(db as never,{query})).count,3);
  const page = await listAllowedNotes(db as never,{query,limit:2});
  assert.ok(page.nextCursor);
  const last = await listAllowedNotes(db as never,{query,limit:2,...page.nextCursor});
  assert.equal(last.hasMore,false);
  const rows = [...page.records,...last.records];
  assert.deepEqual(rows.map(r=>r.id).sort(),["boat","quote","tire"]);
  const evidence = new Map([["boat","паром 1600 рублей"],["tire","уплачено 8400 рублей"],["quote","заказ отменён"]]);
  let sum = 0;
  for (const r of rows) {
    const read = await readApprovedNote("fixture",r.id,r.version,0,6000,repo);
    const expected = evidence.get(r.id)!;
    assert.ok(read.evidence && read.content.includes(expected));
    const quote = read.content.slice(read.content.indexOf(expected),read.content.indexOf(expected)+expected.length);
    sum += Number(quote.match(/\d+/)?.[0]??0);
  }
  assert.equal(sum,10000);
  const word = await listAllowedNotes(db as never,{query:"индиго"});
  assert.deepEqual(Array.from(word.records,n=>n.id).sort(),["box"]);
}

type Result = {group:string; ids:string[]; gold:string[]; ms:number};
function metrics(rows:Result[]) {
  const pos = rows.filter(r=>r.gold.length), sets = rows.filter(r=>r.group==="set");
  const hits = (r:Result,k:number) => r.ids.slice(0,k).filter(id=>r.gold.includes(id)).length;
  const mean = (score:(r:Result)=>number) => pos.reduce((s,r)=>s+score(r),0)/pos.length;
  const times = rows.map(r=>r.ms).sort((a,b)=>a-b);
  const p = (n:number) => times[Math.ceil(n*times.length)-1];
  const noise = (group:string) => rows.filter(r=>r.group===group&&r.ids.length).length;
  const returned = sets.reduce((s,r)=>s+Math.min(5,r.ids.length),0);
  return {r5:mean(r=>hits(r,5)/r.gold.length),r10:mean(r=>hits(r,10)/r.gold.length),
    mrr:mean(r=>{const i=r.ids.slice(0,10).findIndex(id=>r.gold.includes(id));return i<0?0:1/(1+i);}),
    complete:sets.filter(r=>hits(r,5)===r.gold.length).length,
    precision:returned?sets.reduce((s,r)=>s+hits(r,5),0)/returned:null,
    absent:noise("absent"),blocked:noise("blocked"),p50:p(.5),p95:p(.95)};
}

export async function measure(path:string) {
  const sizes = [20,2000,10000,50000].filter(n=>n<=Number(process.env.PIA_RETRIEVAL_MAX||10000));
  assert.ok(sizes.length && process.env.PIA_RETRIEVAL_MODEL);
  const selected = diagnostic ? "AC" : process.env.PIA_RETRIEVAL_VARIANTS || "ABCDT";
  assert.ok(/^[A-DT]+$/.test(selected));
  writeFileSync(path,"",{flag:"wx"});
  const emit = (value:object) => appendFileSync(path,JSON.stringify(value)+"\n");
  const start = now();
  // Dynamic ONNX quantization depends on the other texts in the same batch.
  // Complete the last batch exactly as in the largest run. Insert only the requested prefix.
  const backgroundCount = sizes[sizes.length-1]-corpus.length;
  const length = Math.min(50000-corpus.length,32*Math.ceil(backgroundCount/32));
  const backgroundVectors = encode(Array.from({length},(_,i)=>{
    const {title,body} = background(i);
    return embeddingText(title,body);
  }),process.env.PIA_RETRIEVAL_BACKGROUND);
  const encoded = now();
  const queries = encode(questions.map(([,q])=>q.trim().slice(0,500)));
  const limit=diagnostic?20:12;
  emit({sizes,selected,diagnostic,limit,backgroundMs:encoded-start,cached:!!process.env.PIA_RETRIEVAL_BACKGROUND,queriesMs:now()-encoded});
  const byText = new Map<string,Float32Array>();
  for (const [mode,variants] of [["plain","ABC"],["D","DT"]]) {
    const db = new NodeSqlite("PRAGMA foreign_keys=ON;"+SCHEMA_SQL);
    try {
      const repo = new SqliteMemoryRepository(db as never);
      const begin = now();
      const collection = await seed(db,repo,mode);
      const scope = {collectionIds:[...standardCollectionIds(await repo.listCollections())],sensitivities:["standard","inherit"]};
      const chunks = await repo.pendingVectorChunks(model,200);
      const texts = [...new Set(chunks.map(c=>c.text).filter(t=>!byText.has(t)))];
      const inference = now();
      if (texts.length) encode(texts).forEach((v,i)=>byText.set(texts[i],v));
      const writing = now();
      assert.equal(await repo.saveVectors(model,chunks.map(c=>({...c,vector:byText.get(c.text)!}))),chunks.length);
      assert.equal((await repo.pendingVectorChunks(model,1)).length,0);
      emit({mode,seedMs:inference-begin,chunks:chunks.length,newTexts:texts.length,encodeMs:writing-inference,writeMs:now()-writing});
      // Keep encoding batches identical when the run is split across processes.
      const active = [...variants].filter(v=>selected.includes(v));
      if (!active.length) continue;
      let count = corpus.length;
      for (const size of sizes) {
        const loadStart = now();
        const vectorWriteMs = extend(db,collection,count-corpus.length,size-corpus.length,backgroundVectors);
        const loadMs = now()-loadStart;
        count = size;
        if (diagnostic) {
          db.sqlite.exec("UPDATE memory_entities SET updated_at=datetime('2025-01-01','+'||(rowid%61)||' days'); ANALYZE;");
        } else await verifyCatalog(db,repo);
        const bytes = db.sqlite.prepare("SELECT page_size*page_count AS bytes FROM pragma_page_size,pragma_page_count").get()!.bytes;
        emit({mode,size,loadMs,vectorWriteMs,bytes});
        for (const variant of active) {
          const rows:Result[] = [];
          for (const [i,[group,q,gold]] of questions.entries()) {
            const values = queries[i], lexical = variant==="A"||variant==="T";
            const time = now();
            const ids = variant==="B"
              ? (await vectorMatches(db as never,model,values,{...scope,limit:24})).slice(0,12).map(h=>String(h.row.id))
              : (await repo.searchMemory(q,{...scope,limit,...(lexical?{}:{vector:{model,values}})})).map(h=>h.entity.id);
            const ms = now()-time;
            if (size===50000) emit({progress:variant,index:i,ms});
            assert.equal(new Set(ids).size,ids.length);
            assert.ok(!ids.some(id=>hidden.has(id)));
            const row:Result = {group,gold,ids,ms};
            if (!diagnostic && size===20 && lexical) {
              const notes = await searchApprovedNotes("fixture",q,repo);
              assert.deepEqual(Array.from(notes,n=>n.id),Array.from(ids));
              if (gold.includes("guide")) {
                const note = notes.find(n=>n.id==="guide");
                if (note) assert.ok(note.body.includes("НЖ-7004 требует зазора 0,35 мм"));
              }
            }
            rows.push(row);
          }
          const positive=rows.filter(r=>r.gold.length);
          const r20=diagnostic ? positive.reduce((sum,r)=>sum+r.gold.filter(id=>r.ids.includes(id)).length/r.gold.length,0)/positive.length : undefined;
          emit({variant,size,r20,rss:process.memoryUsage().rss,...metrics(rows),rows});
        }
      }
      if (!diagnostic && mode==="plain") emit({refresh:await observeRefresh(repo)});
    } finally { db.close(); }
  }
}
