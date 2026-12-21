import { shownNoteItems, bindNoteCitations, ARTICLE_CITATION_RE, articleCitationCounts, resolveArticleCitation }
  from "../article-citations";
import type { ChatArticleReadReport } from "../conversations";
import { parseInline, parseMarkdown, hasMarkdown } from "../../components/markdown-parse";

const report:ChatArticleReadReport={
  kind:"selected_saved_note_reads",selectedCount:4,entries:[
    {selectedIndex:0,id:"full-1",version:3,title:"Полная заметка",
      status:"complete_saved_note_text",totalChars:8000,verifiedChars:8000,
      ranges:[{startChar:0,endChar:8000}]},
    {selectedIndex:1,id:"partial-2",version:7,title:"Частично прочитана",
      status:"partial_saved_note",totalChars:9000,verifiedChars:3500,
      ranges:[{startChar:0,endChar:1500},{startChar:6000,endChar:8000}]},
    {selectedIndex:2,id:"url-only",version:1,title:"Только ссылка",
      status:"link_only",totalChars:30,verifiedChars:30,
      ranges:[{startChar:0,endChar:30}]},
    {selectedIndex:3,id:"stale-4",version:1,
      status:"not_available_or_stale",verifiedChars:0,ranges:[]},
  ],
};
const cite=(index:number,startChar:number,endChar:number)=>({index,startChar,endChar});

test("9C: links only to bounded intervals that were actually read",()=>{
  expect(resolveArticleCitation(report,cite(1,0,250))).toMatchObject({
    id:"full-1",version:3,title:"Полная заметка"});
  expect(resolveArticleCitation(report,cite(2,6300,7400))).toMatchObject({
    id:"partial-2",version:7});
  for(const pointer of [
    cite(1,8000,8001),cite(1,0,8001),cite(1,-1,100),
    cite(1,200,200),cite(1,500,200),cite(2,1200,6200),
    cite(2,5000,6300),cite(2,8000,8500),cite(3,0,20),
    cite(4,0,100),cite(0,0,10),cite(5,0,10),cite(999,0,10),
    cite(NaN,0,10),cite(1,0,Infinity),
  ])expect(resolveArticleCitation(report,pointer)).toBeNull();
  expect(resolveArticleCitation(undefined,cite(1,0,20))).toBeNull();
  const legacy={...report,entries:[{...report.entries[0],ranges:undefined},
    ...report.entries.slice(1)]};
  expect(resolveArticleCitation(legacy,cite(1,0,20))).toBeNull();
});

test("9C: unverified citations never gain a fake clickable target",()=>{
  const answer="Верный диапазон [[S1:0-250]], разрыв [[S2:1200-6200]], " +
    "ссылка без текста [[S3:0-10]], чужой номер [[S999:0-50]].";
  expect([...answer.matchAll(ARTICLE_CITATION_RE)]).toHaveLength(4);
  expect(articleCitationCounts(answer,report)).toEqual({valid:1,invalid:3});
  expect(articleCitationCounts("Нет ссылок",report)).toEqual({valid:0,invalid:0});
});

test("9C: existing Markdown list, bold, italic, external links and code survive",()=>{
  const answer="# Вывод\n- **Справка [[S1:0-250]]** и " +
    "[сайт](https://example.org)\n> *Диапазон [[S2:6000-7000]]*";
  const blocks=parseMarkdown(answer,true);
  expect(blocks[0]).toMatchObject({kind:"heading"});
  expect(blocks[1]).toMatchObject({kind:"bullet"});
  expect((blocks[1] as {spans:any[]}).spans).toEqual(expect.arrayContaining([
    expect.objectContaining({text:"[[S1:0-250]]",bold:true,
      citation:{index:1,startChar:0,endChar:250}}),
    expect.objectContaining({text:"сайт",url:"https://example.org"}),
  ]));
  expect((blocks[2] as {spans:any[]}).spans).toEqual(expect.arrayContaining([
    expect.objectContaining({text:"[[S2:6000-7000]]",italic:true,
      citation:{index:2,startChar:6000,endChar:7000}}),
  ]));
  expect(parseInline("Текст [[S1:0-250]]",{},false).every(s=>!s.citation))
    .toBe(true);
  expect(hasMarkdown("Текст [[S1:0-250]]",true)).toBe(true);
  expect(hasMarkdown("Текст [[S1:0-250]]",false)).toBe(false);

  const code=parseMarkdown("```\n[[S1:0-250]]\n```\nПосле [[S1:20-70]]",true);
  expect(code[0]).toEqual({kind:"code",text:"[[S1:0-250]]"});
  expect(code[1]).toMatchObject({kind:"paragraph"});
  expect((code[1] as {spans:any[]}).spans).toContainEqual(
    expect.objectContaining({citation:{index:1,startChar:20,endChar:70}}));
});

test("GAP-2: note links follow answer order, with several sources and repeated ranges per item",()=>{
  const text="1. Билет [[N2:6100-6200]] [[N1:0-90]]\n2. Отель [[N1:130-160]]";
  const bound=bindNoteCitations(text,{...report,kind:"cited_note_reads"});
  expect(bound.text).toBe("1. Билет [[S1:6100-6200]] [[S2:0-90]]\n2. Отель [[S2:130-160]]");
  expect(bound.report?.entries.map(e=>e.id)).toEqual(["partial-2","full-1"]);
  expect(articleCitationCounts(bound.text,bound.report!)).toEqual({valid:3,invalid:0});
  expect(resolveArticleCitation(bound.report,{index:2,startChar:130,endChar:160}))
    .toMatchObject({id:"full-1",version:3});
});

test("GAP-2: never bind invented, stale, URL-only, gapped or over-budget note references",()=>{
  for(const marker of ["N9:0-1","N0:0-1","N1:9-8","N1:7-7","N2:1499-6001",
      "N1:0-6001","N3:0-8","N4:1-9"]){
    expect(bindNoteCitations("[["+marker+"]]",{...report,kind:"cited_note_reads"}))
      .toEqual({text:"〔источник не проверен〕"});
  }
  expect(bindNoteCitations("[[N1:1-3]]")).toEqual({text:"〔источник не проверен〕"});
  expect(bindNoteCitations("[[S1:0-3]] [[N1:1-3]]",{...report,kind:"cited_note_reads"}))
    .toEqual({text:"[[S1:0-3]] 〔источник не проверен〕"});
});

test.each([
  "| № | Позиция |\n| --- | --- |", "| № | Материал |\n|---|---|",
  "Номер | Наименование\n:---:|:---", "| **№** | Работы |\n| ---: | :--- |",
])("preserve the displayed order independently of column labels — %s",header=>{
  const table=header+"\n| 1 | Установка [[S2:6000-6010]] |\n| 2 | Доставка [[S1:0-5]] |";
  const result=shownNoteItems("Заказ\n"+table+"\nБез подъёма на этаж",report);
  expect(result?.items.map(r=>r.refs[0].id)).toEqual(["partial-2","full-1"]);
  expect(result?.before[0].label).toBe("Заказ");
  expect(result?.after[0].label).toBe("Без подъёма на этаж");
  for(const unsafe of [table.replace("| 2 |","| 3 |"),table.replace("S1:0-5","S4:0-5"),
    table.replace("S1:0-5","S2:6000-6010"),table+"\n3. Такси [[S1:6-9]]",
    table.replace("Доставка","Оплата | Доставка"),table.replace(header,header+" [[S1:1-3]]")])
    expect(shownNoteItems(unsafe,report)).toBeUndefined();
});
