import {prepareTurnHistory} from "../agent-host";
import {requestEvidence,usageEvidence} from "../diagnostic-evidence";
import {requestModel} from "../request";
import type {LiveConversation} from "../chat-store";
import {runDirectAgent, type DirectAgentOptions} from "../engine";

const prompt="Исключи ещё одну покупку";
const previous="REPLY_CANARY";
const date="2026-01-02T03:04:05.000Z";
const providers=["openai-compatible","openai","anthropic"] as const;
function chat(dependent:boolean):LiveConversation {
  return {id:"chat",createdAt:date,updatedAt:date,title:"",drafts:[],busy:false,question:"",progress:"",
    rows:[{id:"old-question",role:"user",text:"QUESTION_CANARY"},
      {id:"old-reply",role:"assistant",text:previous, noteSources:[{id:"private-note",version:2}],
        articleReadReport:{kind:"cited_note_reads",selectedCount:1,
          entries:[{selectedIndex:1,id:"private-note",version:2,status:"complete_saved_note_text",verifiedChars:12}]},
        ...(dependent?{historySources:Array.from({length:5},(_,i)=>({
          conversationId:"other",rowId:"r"+i,role:"user" as const,version:"a".repeat(64)})),historyCitations:[]}:{}),
      }]};
}

async function replay(provider:typeof providers[number], dependent:boolean, logging:boolean,
  extra:Partial<DirectAgentOptions>={}) {
  const events=jest.fn();
  const diagnostic=logging?events:undefined;
  const {history}=prepareTurnHistory(chat(dependent),prompt);
  const responses=provider==="openai";
  const data=responses?{status:"completed",output:[{type:"message",content:[{type:"output_text",text:"Готово"}]}]}:
    provider==="anthropic"?{content:[{type:"text",text:"Готово"}],stop_reason:"end_turn"}:
    {choices:[{message:{role:"assistant",content:"Готово"},finish_reason:"stop"}]};
  const transport=jest.fn(async(_url:unknown,_init:any)=>({ok:true,status:200,json:async()=>data}));
  const options:DirectAgentOptions & {now:Date}={settings:{provider,apiKey:"fixture-only",model:"fixture-model",
    allowWeb:false,webSearchKey:"",baseUrl:provider==="anthropic"?"https://api.anthropic.com/v1":
      responses?"https://api.openai.com/v1":"https://api.deepseek.com/v1"},
    now:new Date(date),history,prompt,lookup:async()=>[],verifyNotes:async()=>{},propose:jest.fn(),
    transport:transport as unknown as typeof fetch,diagnostic,...extra};
  const answer=await runDirectAgent(options);
  expect(transport).toHaveBeenCalledTimes(1);
  const body=transport.mock.calls[0][1].body;
  const payload=JSON.parse(body);
  const rows=(payload.input??payload.messages).filter((m:any)=>m.role!=="system");
  return {answer,events,body,rows};
}

test.each(providers)("%s: check actual transport with diagnostics on and off",async provider=>{
  for(const dependent of [true,false]){
    const off=await replay(provider,dependent,false);
    const on=await replay(provider,dependent,true);
    expect(on.body).toBe(off.body);
    expect(on.answer).toEqual(off.answer);
    expect(on.body).toContain("QUESTION_CANARY");
    expect(on.rows.map((r:any)=>r.role)).toEqual(dependent?["user","user"]:["user","assistant","user"]);
    expect(on.body.includes(previous)).toBe(!dependent);
    expect(on.events).toHaveBeenCalledWith("llm.dispatch",expect.objectContaining({
      assistants:dependent?0:1, users:2, toolMessages:0, transport:"fetch",
    }));
    expect(JSON.stringify(on.events.mock.calls.filter(([name])=>["llm.dispatch","agent.history"].includes(name))))
      .not.toMatch(/CANARY|fixture-only|private-note/);
    expect(on.answer.text).toBe("Готово");
  }
});


const recipient={provider:"openai-compatible" as const,apiKey:"fixture",model:"fixture-model",
  allowHistory:true,baseUrl:"https://api.deepseek.com/v1",webSearchKey:"",allowWeb:false};

test("a reply without visible history links remains protected even with no fresh matches",async()=>{
  const {history}=prepareTurnHistory(chat(true),prompt,true);
  const verifyPreviousReplies=jest.fn(async()=>{});
  const {body,events,answer}=await replay("openai-compatible",true,true,{settings:recipient,history,
    transferAvailable:()=>true,verifyPreviousReplies,approvedHistory:async()=>({rows:[]})});
  expect(body).toContain(previous);
  expect(body).not.toContain("old-reply");
  expect(verifyPreviousReplies.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(answer.historySources).toHaveLength(5);
  expect(answer.historyCitations).toEqual([]);
  expect(events).toHaveBeenCalledWith("llm.dispatch",expect.objectContaining({protectedHistory:true,assistants:1}));
});

test("closed access, a missing verifier or a stale note never allow replay",async()=>{
  const {history}=prepareTurnHistory(chat(true),prompt,true);
  const denied=async()=>{throw new Error("private-revocation");};
  for(const extra of [
    {verifyPreviousReplies:denied},{verifyPreviousReplies:undefined},{verifyNotes:denied},
    {settings:{...recipient,allowHistory:false}},{prompt:"Ответь только по этому чату"},
  ]){
    const {body,rows}=await replay("openai-compatible",true,true,{settings:recipient,history,
      transferAvailable:()=>true,verifyPreviousReplies:async()=>{},...extra});
    expect(body).not.toMatch(/REPLY_CANARY|private-revocation/);
    expect(rows.map((r:any)=>r.role)).toEqual(["user","user"]);
  }
});

test.each(["before","after"])("a revoked prior source %s transport blocks use even alongside fresh history",async phase=>{
  const convo=chat(true);
  delete convo.rows[1].articleReadReport;
  const {history}=prepareTurnHistory(convo,prompt,true);
  const fresh={role:"user" as const,text:"Описание",conversationId:"another",rowId:"new",version:"b".repeat(64)};
  const transport=jest.fn(async()=>({ok:true,status:200,json:async()=>({
    choices:[{message:{role:"assistant",content:"PRIVATE_ANSWER"},finish_reason:"stop"}]})}));
  const onText=jest.fn(),onTaskState=jest.fn();
  let allowed=true;
  await expect(runDirectAgent({settings:recipient,history,prompt,transferAvailable:()=>true,
    verifyNotes:async()=>{},verifyPreviousReplies:async()=>{
      if(!allowed || transport.mock.calls.length)throw new Error("revoked");
    },
    approvedHistory:async()=>{if(phase==="before")allowed=false;return {rows:[fresh]};},
    lookup:async()=>[],propose:jest.fn(),onText,onTaskState,transport:transport as unknown as typeof fetch,
  })).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(phase==="before"?0:1);
  expect(onText).not.toHaveBeenCalled();
  expect(onTaskState).not.toHaveBeenCalled();
});

test("revoked note sources remove only dependent messages before dispatch", async()=>{
  const {events,body}=await replay("openai-compatible",false,true,{
    verifyNotes:async()=>{throw new Error("PRIVATE_REVOKED");}
  });
  expect(body).not.toContain(previous);
  expect(events).toHaveBeenCalledWith("agent.history",expect.objectContaining({
    removedByScope:0,removedByNoteCheck:1,validatedRoles:["user"],lastHasReport:false,
  }));
  expect(events).toHaveBeenCalledWith("llm.dispatch",expect.objectContaining({
    roles:["system","user","user"],assistants:0,
  }));
  expect(JSON.stringify(events.mock.calls)).not.toContain("PRIVATE_REVOKED");
});

test("restricted scope is distinct from a failed note check",async()=>{
  const {events,body}=await replay("openai",false,true,{skipLocalMemory:true});
  expect(events).toHaveBeenCalledWith("agent.history",expect.objectContaining({
    removedByScope:2,removedByNoteCheck:0,validatedRoles:[],
  }));
  expect(body).not.toContain("CANARY");
});

test("tool replays and untrusted provider fields never become reply counts or diagnostic content",()=>{
  const toolRows=[{role:"assistant",tool_calls:[{name:"SECRET"}]},
    {role:"tool",content:"SECRET"},{type:"function_call",arguments:"SECRET"},
    {type:"function_call_output",output:"SECRET"},
    {role:"assistant",content:[{type:"tool_use",input:"SECRET"}]},
    {role:"user",content:[{type:"tool_result",content:"SECRET"}]}];
  const summary=requestEvidence({input:[...toolRows,{role:"SECRET"},{type:"message",role:"assistant"},
    ...Array(16).fill({role:"assistant",content:"SECRET"})]});
  expect(summary).toMatchObject({assistants:16,toolMessages:6,users:0,items:24,omittedRoles:4});
  expect(JSON.stringify(summary)).not.toContain("SECRET");
  expect(usageEvidence({usage:{input_tokens:0,output_tokens:87,other:"SECRET"}}))
    .toEqual({inputTokens:0,outputTokens:87});
  expect(JSON.stringify(usageEvidence({usage:{prompt_tokens:"SECRET",completion_tokens:-1}}))).toBe("{}");
});

test("failed authorization logs a planned request, but no transport attempt",async()=>{
  const diagnostic=jest.fn(),transport=jest.fn();
  await expect(requestModel({
    settings:{provider:"openai-compatible",apiKey:"fixture",model:"fixture-model",
      baseUrl:"https://api.deepseek.com/v1",webSearchKey:"",allowWeb:false},
    diagnostic,transport,history:[],prompt,lookup:async()=>[],propose:jest.fn(),
    noteSources:[{id:"n",version:1}],verifyNotes:async()=>{throw new Error("stale_memory_version");},
  },"https://api.deepseek.com/v1/chat/completions",{},{messages:[]},"chat")).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  expect(diagnostic.mock.calls.map(([event])=>event)).toEqual(["llm.request_started","llm.request_failed"]);
});
