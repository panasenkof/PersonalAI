import { readApprovedNote } from "../memory";
import type { MemoryRepository } from "../../local-memory/types";
import { createToolCatalog } from "../tool-catalog";
import { parseConversation } from "../conversations";
import { resolveArticleCitation } from "../article-citations";

const url = "https://example.test/" + "p".repeat(110);
function scenario(payload: Record<string, unknown>, sensitivity = "standard") {
  const repository = {
    entity: async () => ({ id:"a", record_version:1, collection_id:"c",
      sensitivity:"inherit", record_status:"active", domain:"notes", title:"Источник", payload }),
    listCollections: async () => [{ id:"c", slug:"notes", sensitivity }],
  } as unknown as MemoryRepository;
  return createToolCatalog({
    settings:{provider:"openai",apiKey:"offline",model:"offline",baseUrl:"https://example.test",
      allowWeb:false,webSearchKey:""},
    prompt:"Сравни публикации",history:[],lookup:async()=>[],propose:jest.fn(),
    selectArticles:jest.fn(),
    articleSelection:{kind:"saved_ai_links", savedFrom:"2026-10-31T00:00:00.000Z",
      savedBefore:"2026-11-07T00:00:00.000Z", startLocal:"2026-10-31",endLocal:"2026-11-06",
      selected:[{id:"a",version:1}]},
    read:(id,version,offset,budget)=>readApprovedNote("test",id,version,offset,budget,repository),
  },[],[],[]);
}
const single = {id:"a",version:1,offset:0,budget:6000};
const batch = {startIndex:0,count:1,charsPerNote:1000};
const chunk = {selectedIndex:0,offset:0,budget:100};
function restored(catalog:ReturnType<typeof scenario>) {
  const data = {id:"chat",createdAt:"2026-11-06",updatedAt:"2026-11-06",
    rows:[{role:"assistant",id:"answer",text:"Сравнение",...catalog.finish()}]};
  return parseConversation(JSON.stringify(data))!.rows[0].articleReadReport;
}

test.each(["url_only",undefined])("address and generated label are never article text (%s)",async coverage=>{
  const c=scenario({body:url,source_url:url,source_text_coverage:coverage});
  const first=await c.run("read_selected_article_chunk",chunk);
  expect(first).toMatchObject({status:"link_only",hasMore:true,originalWebPageRead:false});
  expect(restored(c)?.entries[0].status).toBe("link_only");
  const read=await c.run("read_local_note",single);
  expect(read).toMatchObject({readCoverage:"link_only",content:url+"\n\nИсточник: "+url});
  expect(await c.run("read_selected_local_articles",batch))
    .toMatchObject({linkOnlyCount:1,readTextCount:0,entries:[{status:"link_only"}]});
  expect(await c.run("selected_article_read_coverage",{}))
    .toMatchObject({fullyReadCount:0,linkOnlyCount:1,readTextCount:0});
  expect(resolveArticleCitation(restored(c),{index:1,startChar:0,endChar:10})).toBeNull();
  expect(c.memory()).toHaveLength(0);
});

test("saved comment may be cited, neither the URL nor its generated label may be cited",async()=>{
  const text="📝 Автор заметки не согласен.";
  const c=scenario({body:text+"\n"+url,source_url:url,source_text_coverage:"url_only"});
  expect(await c.run("read_local_note",single)).toMatchObject({
    readCoverage:"complete_saved_note_text",origin:{kind:"comment",original:"not_fetched"}});
  await c.run("selected_article_read_coverage",{});
  const report=restored(c);
  expect(resolveArticleCitation(report,{index:1,startChar:0,endChar:text.length})).toMatchObject({id:"a"});
  for(const startChar of [text.length+1,text.length+1+url.length+2])
    expect(resolveArticleCitation(report,{index:1,startChar,endChar:startChar+5})).toBeNull();
  expect(JSON.stringify(report)).not.toContain(url);
});

test("D01 and D02: coverage of stored text does not certify any original",async()=>{
  const pdf={index:0,total_page_count:18,extracted_page_count:8,
    missing_pages:[9,10,11,12,13,14,15,16,17,18]};
  const data={body:"Дневник",source_files:["личный-файл.pdf","запись.ogg"],
    source_pdf_coverage:[pdf],source_unread_files:[1],extracted_text:"Лист 1…8"};
  const c=scenario(data);
  const origin={original:"partial",source_pdf_coverage:[pdf],source_unread_files:[1]};
  const read=await c.run("read_local_note",single);
  expect(read).toMatchObject({readCoverage:"complete_saved_note_text",origin});
  expect(JSON.stringify(read)).not.toContain("личный-файл");
  expect(await c.run("read_selected_local_articles",batch)).toMatchObject({entries:[{origin}]});
  expect(await c.run("read_selected_article_chunk",chunk)).toMatchObject({origin});
  expect(await c.run("selected_article_read_coverage",{})).toMatchObject({entries:[{origin}]});
  const hidden=await scenario(data,"secret").run("read_selected_local_articles",batch);
  expect(hidden).toMatchObject({unavailableCount:1});
  expect(JSON.stringify(hidden)).not.toContain("missing_pages");
});

test("malformed file metadata cannot introduce fake coordinates or additional fields",async()=>{
  const c=scenario({body:"source_unread_files: [7]",source_media:"document",source_file:"x",
    source_unread_files:[42],source_pdf_coverage:[{index:0,total_page_count:18,
      extracted_page_count:8,missing_pages:[19],title:"do not forward"}]});
  const read=await c.run("read_local_note",single);
  expect(read).toMatchObject({origin:{original:"unknown"}});
  expect(JSON.stringify(read.origin)).not.toMatch(/do not forward|missing_pages|source_unread_files/);
});

test("D03: a closing fragment cannot bridge an unread gap, even in a restored answer",async()=>{
  const text="я".repeat(12000)+"Конец";
  const c=scenario({body:text});
  const read=(offset:number)=>c.run("read_selected_article_chunk",{...chunk,offset,budget:6000});
  await read(0);
  await read(12000);
  const target={index:1,startChar:5997,endChar:12001};
  expect(restored(c)?.entries[0]).toMatchObject({status:"partial_saved_note",verifiedChars:6005});
  expect(resolveArticleCitation(restored(c),target)).toBeNull();
  await read(6000);
  await read(5900);
  expect(restored(c)?.entries[0]).toMatchObject({status:"complete_saved_note_text",verifiedChars:text.length});
  expect(resolveArticleCitation(restored(c),target)?.id).toBe("a");
});

test("D01: an unknown page count stays unknown and extraneous fields do not propagate",async()=>{
  const row={index:0,total_page_count:null,extracted_page_count:3,missing_pages:[]};
  const c=scenario({body:"Выписка",source_file:"личное.pdf",source_pdf_coverage:[{...row,debug:"закрыто"}]});
  const read=await c.run("read_local_note",single);
  expect(read.origin).toEqual({kind:"saved_text",original:"partial",source_pdf_coverage:[row]});
});

test("a range in extracted text retains the saved UTF-16 coordinates after restoring the chat",async()=>{
  const text="📝 Аннотация";
  const c=scenario({body:url,extracted_text:text,source_url:url});
  const read=await c.run("read_local_note",single);
  expect(read.content).toBe(url+"\n\n"+text+"\n\nИсточник: "+url);
  await c.run("selected_article_read_coverage",{});
  const report=restored(c);
  const startChar=url.length+2;
  expect(resolveArticleCitation(report,{index:1,startChar,endChar:startChar+text.length})?.id).toBe("a");
  expect(resolveArticleCitation(report,{index:1,startChar:1,endChar:10})).toBeNull();
});
