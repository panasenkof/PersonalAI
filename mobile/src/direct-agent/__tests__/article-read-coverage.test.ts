import { createArticleReadCoverage } from "../article-read-coverage";

const text="A".repeat(13_000);
const notes=[0,1,2,3].map(i=>({id:"note-"+i,version:i+2}));
function harness(){
  const coverage=createArticleReadCoverage();
  const read=(index:number,offset:number,budget:number,body=text)=>{
    const content=body.slice(offset,offset+budget);
    coverage.record(notes[index],{offset,content,totalChars:body.length,
      hasMore:offset+content.length<body.length,title:"note-"+index});
  };
  return {...coverage,read,entry:(index:number)=>coverage.summary(notes).entries[index]};
}

test("9B: verified ranges merge but disjoint read cannot claim full saved note",()=>{
  const c=harness();
  c.read(0,0,1000);
  c.read(1,0,1000,"https://example.org/article");
  c.unavailable(notes[2]);
  expect(c.summary(notes)).toMatchObject({selectedCount:4,fullyReadCount:0,partialCount:1,linkOnlyCount:1,
    unavailableCount:1,unreadCount:1,readTextCount:1,allSelectedHaveFullSavedNoteText:false,originalWebPagesVerified:0,
    entries:[{status:"partial_saved_note",verifiedChars:1000,nextUnreadOffset:1000},
      {status:"link_only",verifiedChars:27},{status:"not_available_or_stale",verifiedChars:0},{status:"unread",verifiedChars:0}]});
  c.read(0,6000,6000);
  expect(c.entry(0)).toMatchObject({status:"partial_saved_note",verifiedChars:7000,nextUnreadOffset:1000,
    ranges:[{startChar:0,endChar:1000},{startChar:6000,endChar:12000}]});
  c.read(0,1000,5000);
  c.read(0,12000,1000);
  expect(c.entry(0)).toMatchObject({status:"complete_saved_note_text",totalChars:13000,verifiedChars:13000,
    ranges:[{startChar:0,endChar:13000}]});
  const report=c.report(notes,"cited_note_reads");
  expect(report).toMatchObject({selectedCount:4,entries:[
    {id:"note-0",version:2,title:"note-0",status:"complete_saved_note_text"},
    {id:"note-1",version:3,status:"link_only"},{status:"not_available_or_stale"},{status:"unread"}]});
  expect(JSON.stringify(report)).not.toContain("AAAAAA");
});

test("9B: verified old ranges are discarded when source is reclassified inaccessible",()=>{
  const c=harness();
  c.read(0,0,6000);
  c.unavailable(notes[0]);
  expect(c.entry(0)).toMatchObject({status:"not_available_or_stale",verifiedChars:0,ranges:[]});
});

test("9B: total length conflict with same revision invalidates all accumulated coverage",()=>{
  const c=harness();
  c.read(0,0,6000);
  expect(()=>c.read(0,6000,6000,text+"Z")).toThrow("inconsistent_article_total_chars");
  expect(c.entry(0)).toMatchObject({status:"unread",verifiedChars:0});
});

test("9B: a zero-byte EOF request never counts as read text",()=>{
  const c=harness();
  c.read(0,text.length,1000);
  expect(c.entry(0)).toMatchObject({status:"unread",verifiedChars:0});
  expect(c.report(notes,"cited_note_reads")).toBeUndefined();
});

test("9B: an inconsistent receipt cannot certify even a single source",()=>{
  const c=harness();
  expect(()=>c.record(notes[0],{offset:0,content:"Факт",totalChars:10,hasMore:false,title:"x"})).toThrow("invalid_article_coverage_receipt");
  expect(c.entry(0)).toMatchObject({status:"unread",verifiedChars:0});
});
