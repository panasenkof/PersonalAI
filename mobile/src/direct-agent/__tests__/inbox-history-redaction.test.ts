import { prepareTurnHistory } from "../agent-host";
import { interruptedAssistantPatch } from "../agent-result";
import { parseConversation, type SavedConversation } from "../conversations";
import type { LiveConversation } from "../chat-store";
const secret = "Личные данные из закрытого раздела «Входящие»";
const date = "2026-11-13T12:00:00.000Z";
const base = (): LiveConversation => ({
  id:"inbox-chat",title:"Разбор",createdAt:date,updatedAt:date,
  question:"",drafts:[],busy:false,progress:"",
  rows:[
    {id:"u1",role:"user",text:"Разбери входящие"},
    {id:"a1",role:"assistant",text:secret,inboxTriageResult:true},
    {id:"u2",role:"user",text:"Следующий вопрос"},
    {id:"a2",role:"assistant",text:"Обычный публичный ответ"},
  ],
});

test("S9-1b: previous private reply stays visible locally but is redacted from normal LLM history",()=>{
  const convo=base();
  const history=prepareTurnHistory(convo,"Новый вопрос");
  expect(convo.rows[1].text).toBe(secret);
  expect(JSON.stringify(history.history)).not.toContain(secret);
  expect(JSON.stringify(history.history)).toContain("Приватный разбор");
  expect(JSON.stringify(history.history)).toContain("Обычный публичный ответ");
  const restored=parseConversation(JSON.stringify(convo as SavedConversation));
  expect(restored?.rows[1].inboxTriageResult).toBe(true);
  const again=prepareTurnHistory({...convo,rows:restored!.rows},"Новый вопрос");
  expect(JSON.stringify(again.history)).not.toContain(secret);
});

test("S9-1b: cancelled partial Inbox answer is marked private too",()=>{
  const patch=interruptedAssistantPatch({
    conversation:base(),taskState:{} as any,
    inboxTriageResult:true,
    signalAborted:true,latest:secret,error:new Error("aborted"),
    newId:(()=>{let i=0;return ()=>"row-"+(++i);})(),
  });
  const partial=patch.rows?.find(r=>r.role==="assistant"&&r.text===secret);
  expect(partial?.inboxTriageResult).toBe(true);
  const history=prepareTurnHistory({...base(),rows:patch.rows!},"Позже");
  expect(JSON.stringify(history.history)).not.toContain(secret);
});

test("X017: this chat only keeps plain messages, never carries derived notes, private summaries or previous files",()=>{
  const convo=base();
  convo.rows.push(
    {id:"h",role:"assistant",text:"Сведения прошлой беседы",sources:["https://derived.example"],historySources:[]},
    {id:"m",role:"assistant",text:"Закрытая сумма",memory:[{id:"private",title:"Частная запись",via:"search"}]},
    {id:"s",role:"assistant",text:"Пересказ",sources:["https://private.example"]},
    {id:"f",role:"user",text:"Моя подпись",attachments:[{id:"p",kind:"text",mime:"text/plain",name:"old",data:"Старый файл",size:30}]},
  );
  expect(JSON.stringify(prepareTurnHistory(convo,"Продолжай"))).not.toMatch(/Сведения прошлой беседы|derived.example/);
  const {history,previousSources}=prepareTurnHistory(convo,"Ответь только по этому чату");
  expect(previousSources).toEqual([]);
  expect(history.map(r=>r.content)).toEqual(["Разбери входящие","Следующий вопрос","Обычный публичный ответ","Моя подпись"]);
  expect(JSON.stringify(history)).not.toMatch(/Закрытая сумма|Частная запись|Пересказ|private|Старый файл/);
});

test("one malformed source blocks replay even if another link still opens",()=>{
  const chat=base();
  const ref={conversationId:"other",rowId:"source",role:"user" as const,version:"a".repeat(64)};
  chat.rows=[{id:"old",role:"assistant",text:"secret",historySources:[ref,{...ref,rowId:"bad",version:"invalid"}]}];
  const restored=parseConversation(JSON.stringify(parseConversation(JSON.stringify(chat))))!;
  expect(restored.rows[0].historySources).toEqual([ref]);
  expect(prepareTurnHistory({...chat,rows:restored.rows},"Продолжим",true).history).toEqual([]);
});

test("a single lookup must not keep unrelated answers protected forever",()=>{
  const convo=base();
  convo.rows=[{id:"original",role:"assistant",text:"Дата из памяти",noteSources:[{id:"n",version:2}]}];
  for(let i=0;i<6;i++) {
    convo.rows.push({id:"u"+i,role:"user",text:"Вопрос "+i});
    const {history}=prepareTurnHistory(convo,"Продолжим");
    const inherited=history.flatMap(r=>r.noteSources || []);
    if(i===0) expect(inherited).toHaveLength(1);
    convo.rows.push({id:"a"+i,role:"assistant",text:"Ответ "+i,
      ...(inherited.length?{noteSources:[inherited[0]]}:{})});
    convo.rows=parseConversation(JSON.stringify(convo))!.rows;
  }
  const {history}=prepareTurnHistory(convo,"Новая задача");
  expect(history.flatMap(r=>r.noteSources || [])).toEqual([]);
  expect(history.at(-1)?.content).toBe("Ответ 5");
  expect(convo.rows[0].text).toBe("Дата из памяти");
});
