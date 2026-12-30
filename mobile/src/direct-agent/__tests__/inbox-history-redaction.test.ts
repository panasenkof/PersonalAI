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

test("one malformed source marks the answer, the link that still opens keeps its check",()=>{
  const chat=base();
  const ref={conversationId:"other",rowId:"source",role:"user" as const,version:"a".repeat(64)};
  chat.rows=[{id:"old",role:"assistant",text:"secret",historySources:[ref,{...ref,rowId:"bad",version:"invalid"}]}];
  const restored=parseConversation(JSON.stringify(parseConversation(JSON.stringify(chat))))!;
  expect(restored.rows[0].historySources).toEqual([ref]);
  expect(prepareTurnHistory({...chat,rows:restored.rows},"Продолжим").history).toEqual([{role:"assistant",rowId:"old",
    content:"secret\n[Основание этого ответа не сохранилось. Важное сверь с памятью.]",historyReply:{rowId:"old",sources:[ref]}}]);
});

test("a chat keeps its earlier messages: at least eight, more while they are short, and counts the rest",()=>{
  const convo=base();
  const say=(n:number,chars:number)=>Array.from({length:n},(_,i)=>({id:"m"+i,role:"user" as const,text:"Т".repeat(chars)}));
  const sent=(n:number,chars:number)=>{
    const {history,earlierMessages}=prepareTurnHistory({...convo,rows:say(n,chars)},"Дальше");
    return [history.length,earlierMessages,history.at(-1)?.rowId];
  };
  expect(sent(40,100)).toEqual([40,0,"m39"]);
  expect(sent(40,6000)).toEqual([8,32,"m39"]);
  expect(sent(40,50_000)).toEqual([8,32,"m39"]);
  expect(sent(40,2000)).toEqual([24,16,"m39"]);
});

test("an old answer that names its notes only under the text is checked by them",()=>{
  const convo=base();
  convo.rows=[{id:"a",role:"assistant",text:"Из записи",memory:[{id:"n",title:"Запись",via:"assistant"}]}];
  expect(prepareTurnHistory(convo,"Дальше").history).toMatchObject([{content:"Из записи",noteSources:[{id:"n",version:0,originRowId:"a"}]}]);
});
