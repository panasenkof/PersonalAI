import { memoryFirst } from "../__fixtures__/memory-first";
import { diagnosticTrace, getDiagnosticSettings, setDiagnosticSettings, listDiagnosticFiles,
  deleteDiagnosticFiles, shareDiagnosticFile, redactDiagnostic, resetDiagnosticsForTests } from "../diagnostics";
import * as Sharing from "expo-sharing";
import {DirectChatStore} from "../chat-store";
import {runDirectAgent} from "../engine";

const mockFileContents = new Map<string, string>();
const mockSettings = new Map<string, string>();
jest.mock("expo-crypto", () => ({
  randomUUID: () => "fixture-" + Math.random().toString(36).slice(2),
  CryptoDigestAlgorithm: { SHA256: "SHA256" },
  digestStringAsync: jest.fn(async (_algorithm: string, profile: string) => profile === "alpha" ? "a".repeat(64) : "b".repeat(64)),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockSettings.get(key) || null),
  setItemAsync: jest.fn(async (key: string, value: string) => { mockSettings.set(key, value); }),
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => {}),
}));
jest.mock("../../local-memory/storage", () => ({
  waitForApplicationSession:async()=>{},localMemorySessionUnlocked:()=>true,onLocalMemorySessionChange:()=>()=>{},
}));
jest.mock("../agent-preferences",()=>({loadModelCallLimit:async()=>5}));
jest.mock("../memory",()=>({verifyNoteSources:async()=>{},proposableMemorySections:async()=>[]}));
jest.mock("expo-file-system", () => {
  class MockDirectory {
    path: string;
    constructor(...pieces: any[]) { this.path = pieces.map(p => typeof p === "string" ? p : p.path).join("/"); }
    get exists() { return [...mockFileContents.keys()].some(key => key.startsWith(this.path + "/")); }
    create() {}
    list() {
      return [...mockFileContents.keys()].filter(key => key.startsWith(this.path + "/") &&
        !key.slice(this.path.length + 1).includes("/")).map(key => new MockFile(this, key.split("/").pop()!));
    }
  }
  class MockFile {
    uri: string;
    name: string;
    constructor(dir: MockDirectory, name: string) { this.name = name; this.uri = dir.path + "/" + name; }
    get exists() { return mockFileContents.has(this.uri); }
    get size() { return (mockFileContents.get(this.uri) || "").length; }
    create() { mockFileContents.set(this.uri, ""); }
    write(text: string, options?: { append?: boolean }) {
      mockFileContents.set(this.uri, (options?.append ? mockFileContents.get(this.uri) || "" : "") + text);
      return Promise.resolve();
    }
    delete() { mockFileContents.delete(this.uri); }
  }
  return { Directory: MockDirectory, File: MockFile, Paths: { document: "/private" } };
});

beforeEach(() => {
  mockFileContents.clear(); mockSettings.clear(); resetDiagnosticsForTests(); jest.clearAllMocks();
});
const path = (name: string, profile = "alpha") => "/private/diagnostics/" + (profile === "alpha" ? "a" : "b").repeat(24) + "/" + name;

test("diagnostics are off by default and do not persist the prompt or other events", async () => {
  expect(await getDiagnosticSettings("alpha")).toEqual({ enabled: false, includeContent: false });
  const log = diagnosticTrace("alpha", "conversation1", "turn1");
  log("turn.start", { promptChars: 11 }, { prompt: "my private text" });
  expect(await listDiagnosticFiles("alpha")).toEqual([]);
  expect(mockFileContents.size).toBe(0);
});

test("enabled metadata includes ordered JSONL events but not prompts or tokens", async () => {
  await setDiagnosticSettings("alpha", { enabled: true, includeContent: false });
  const log = diagnosticTrace("alpha", "chat", "t1");
  log("turn.start", { historyTurns: 3, apiKey: "super-private", step: "search" }, { prompt: "private story" });
  log("llm.response", { requests: 2, name: "search_local_notes" }, { result: "private notes" });
  const files = await listDiagnosticFiles("alpha");
  expect(files).toHaveLength(1);
  const lines = mockFileContents.get(path(files[0].name))!.trim().split("\n").map(s => JSON.parse(s));
  expect(lines.map(line => line.event)).toEqual(["turn.start", "llm.response"]);
  expect(lines[0].data).toMatchObject({ historyTurns: 3, apiKey: "[REDACTED]" });
  expect(lines[0].content).toBeUndefined();
  expect(JSON.stringify(lines)).not.toMatch(/private story|private notes|super-private/);
});

test("content requires a separate opt-in and redacts common API credentials", async () => {
  await setDiagnosticSettings("alpha", { enabled: true, includeContent: true });
  const log = diagnosticTrace("alpha", "chat", "t1");
  log("llm.tool_requested", { count: 1 }, { arguments: "Bearer sk-abcdef1234567890 password=hello" });
  const files = await listDiagnosticFiles("alpha");
  const line = JSON.parse(mockFileContents.get(path(files[0].name))!.trim());
  expect(line.content.arguments).not.toContain("sk-abcdef1234567890");
  expect(line.content.arguments).not.toContain("hello");
  expect(line.content.arguments).toContain("[REDACTED]");
  expect(redactDiagnostic("token=abc123")).not.toContain("abc123");
});

test("logs are separated by profile and can be shared and deleted explicitly", async () => {
  await setDiagnosticSettings("alpha", { enabled: true, includeContent: false });
  diagnosticTrace("alpha", "chat", "t1")("turn.start");
  const files = await listDiagnosticFiles("alpha");
  expect(await listDiagnosticFiles("beta")).toEqual([]);
  await shareDiagnosticFile("alpha", files[0].name);
  expect(Sharing.shareAsync).toHaveBeenCalledWith(path(files[0].name), expect.objectContaining({ mimeType: "application/x-ndjson" }));
  await deleteDiagnosticFiles("alpha");
  expect(await listDiagnosticFiles("alpha")).toEqual([]);
  await expect(shareDiagnosticFile("alpha", "../bad")).rejects.toThrow("Некорректное");
});

test("stale files are pruned without deleting the current test session", async () => {
  mockFileContents.set(path("diag-2020-01-01-001.jsonl"), "old");
  await setDiagnosticSettings("alpha", { enabled: true, includeContent: false });
  diagnosticTrace("alpha", "chat", "t1")("turn.start");
  expect(await listDiagnosticFiles("alpha")).toHaveLength(1);
  expect(mockFileContents.has(path("diag-2020-01-01-001.jsonl"))).toBe(false);
});

test("disabling stops recording and retains earlier files", async () => {
  await setDiagnosticSettings("alpha", { enabled: true, includeContent: true });
  const log = diagnosticTrace("alpha", "chat", "t1");
  log("event1");
  expect(await listDiagnosticFiles("alpha")).toHaveLength(1);
  await setDiagnosticSettings("alpha", { enabled: false, includeContent: true });
  log("event2");
  const files = await listDiagnosticFiles("alpha");
  expect(mockFileContents.get(path(files[0].name))!.trim().split("\n")).toHaveLength(1);
  expect(await getDiagnosticSettings("alpha")).toMatchObject({ enabled: false, includeContent: false });
});

jest.mock("expo-constants",()=>({__esModule:true,default:{expoConfig:{
  android:{versionCode:86801}, extra:{buildSha:"a".repeat(40),other:"DO_NOT_LOG"},
}}}));

test("ordered trace identifies build, missing content, redaction and truncation", async()=>{
  await setDiagnosticSettings("alpha",{enabled:true,includeContent:true});
  const trace=diagnosticTrace("alpha","chat","turn");
  trace("turn.start",{maxOutputTokens:4000,accessToken:123,outputTokens:"SECRET"},
    {prompt:'{"api_key":"HIDDEN","password":"one more HIDDEN"} '+ "а".repeat(6000)});
  trace("agent.tools_available",{names:Array(65).fill("safe")});
  trace("turn.completed",{answerPolicy:"protected"},{answer:"HIDDEN"});
  const [file]=await listDiagnosticFiles("alpha");
  const raw=mockFileContents.get(path(file.name))!;
  const rows=raw.trim().split("\n").map(line=>JSON.parse(line));
  expect(rows.map(r=>r.seq)).toEqual([1,2,3]);
  expect(rows[0]).toMatchObject({format:2,androidVersionCode:86801,buildSha:"a".repeat(40),
    contentMode:"included",data:{maxOutputTokens:4000,accessToken:"[REDACTED]",outputTokens:"[REDACTED]"}});
  expect(rows[0].truncated.chars).toBeGreaterThan(0);
  expect(rows[1].truncated.items).toBe(5);
  expect(rows[2].contentMode).toBe("consent_required");
  expect(rows[2].content).toBeUndefined();
  expect(raw).not.toMatch(/DO_NOT_LOG|HIDDEN|SECRET/);
});

test("turns interleave independently, metadata never measures suppressed content",async()=>{
  await setDiagnosticSettings("alpha",{enabled:true,includeContent:false});
  const a=diagnosticTrace("alpha","chat","one"), b=diagnosticTrace("alpha","chat","two");
  a("turn.start",{}, {prompt:"secret".repeat(2000)});
  b("turn.start");
  a("llm.request_completed",{inputTokens:123,outputTokens:20});
  const [file]=await listDiagnosticFiles("alpha");
  const rows=mockFileContents.get(path(file.name))!.trim().split("\n").map(line=>JSON.parse(line));
  expect(rows.map(r=>[r.turn,r.seq])).toEqual([["one",1],["two",1],["one",2]]);
  expect(rows[0].truncated).toBeUndefined();
  expect(rows[0].contentMode).toBe("metadata");
  expect(rows[0].content).toBeUndefined();
  expect(rows[2].data).toEqual({inputTokens:123,outputTokens:20});
});

const confirmed = { enabled: true, includeContent: true, answerConsent: true } as const;

test.each(["inbox","protected","opt_in"])("confirmed logging preserves long visible exchanges for %s", async answerPolicy => {
  await setDiagnosticSettings("alpha", confirmed);
  resetDiagnosticsForTests();
  expect(await getDiagnosticSettings("alpha")).toEqual(confirmed);
  expect((await getDiagnosticSettings("beta")).answerConsent).toBeUndefined();
  const trace = diagnosticTrace("alpha","chat","long");
  const prompt = "в".repeat(9000) + "\nпоследний вопрос";
  const answer = "а".repeat(9000) + "\nитого 11 400 ₽";
  trace("turn.start", {}, {prompt});
  trace("turn.completed", {answerPolicy}, {answer:answer+' Bearer sk-1234567890 {"password":"private value"}',sources:"SOURCE_ONLY"});
  const [file] = await listDiagnosticFiles("alpha");
  const raw = mockFileContents.get(path(file.name))!;
  const rows = raw.trim().split("\n").map(line=>JSON.parse(line));
  expect(rows).toHaveLength(2);
  expect(rows[0].content).toEqual({prompt});
  expect(rows[1].contentMode).toBe("included");
  expect(rows[1].content.answer).toBe(answer+' Bearer [REDACTED] {"password":"[REDACTED]"}');
  expect(rows[1].truncated).toBeUndefined();
  expect(raw).not.toMatch(/SOURCE_ONLY|1234567890|private value/);
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});

test.each([true,false])("enabling or re-enabling mid-turn never backfills answers (started enabled %s)", async enabled => {
  await setDiagnosticSettings("alpha", {...confirmed,enabled});
  const trace = diagnosticTrace("alpha","chat","old");
  trace("turn.start");
  await listDiagnosticFiles("alpha");
  await setDiagnosticSettings("alpha", {...confirmed,enabled:false});
  expect(await getDiagnosticSettings("alpha")).toEqual({enabled:false,includeContent:false});
  await setDiagnosticSettings("alpha",confirmed);
  trace("turn.completed", {answerPolicy:"protected"}, {answer:"OLD_ANSWER"});
  const [file] = await listDiagnosticFiles("alpha");
  const raw = mockFileContents.get(path(file.name))!;
  expect(JSON.parse(raw.trim().split("\n").at(-1)!).contentMode).toBe("settings_changed");
  expect(raw).not.toContain("OLD_ANSWER");
});

test("protected follow-up: outbound body stays identical with diagnostics off, metadata, legacy and confirmed content",async()=>{
  const bodies:string[]=[];
  for(const [enabled,includeContent,allowAnswers] of [[false,false,false],[true,false,false],[true,true,false],[true,true,true]]){
    await setDiagnosticSettings("alpha",allowAnswers ? confirmed : {enabled,includeContent});
    const rows=[{id:"q",role:"user" as const,text:"Первый вопрос"},
      {id:"55bba188-3333-4444-a222-115588ee3131",role:"assistant" as const,text:"HIDDEN_PRIOR",historyCitations:[],
        historySources:Array.from({length:5},(_,i)=>({role:"user" as const,rowId:"r"+i,
          conversationId:"other",version:"a".repeat(64)}))}];
    const repo={load:async()=>[{id:"fixture",title:"",createdAt:"now",updatedAt:"now",
      drafts:[],question:"Пересчитай без пятой позиции",rows}],save:async()=>{},remove:async()=>{}};
    const transport=jest.fn(async(_url:unknown,init:any)=>{
      bodies.push(init.body);
      return {ok:true,status:200,json:async()=>({usage:{prompt_tokens:1234,completion_tokens:22},
        choices:[{message:{role:"assistant",content:"RESULT_FINAL [[M1]]"},finish_reason:"stop"}]})};
    });
    const date="2026-01-02T03:04:05.000Z";
    const store=new DirectChatStore("alpha",repo,options=>{
      const controlled={...options,promptSentAt:date,now:new Date(date),
        transport:memoryFirst(transport),
        lookup:async()=>[{id:"n",version:1,title:"HIDDEN_TITLE",body:"HIDDEN_NOTE"}]};
      return runDirectAgent(controlled);
    });
    try {
      await store.initialize();
      await store.send({provider:"openai-compatible",apiKey:"HIDDEN_KEY",model:"fixture-model",
        baseUrl:"https://api.deepseek.com/v1",webSearchKey:""});
      expect(transport).toHaveBeenCalledTimes(1);
      expect(bodies.at(-1)).not.toContain("HIDDEN_PRIOR");
      expect(bodies.at(-1)).toContain("Первый вопрос");
      expect(store.getSnapshot().conversations[0].rows.at(-1)?.text).toBe("RESULT_FINAL");
      const files=await listDiagnosticFiles("alpha");
      if(!enabled){ expect(files).toHaveLength(0); continue; }
      const raw=mockFileContents.get(path(files[0].name))!;
      const entries=raw.trim().split("\n").map(line=>JSON.parse(line));
      const event=(name:string)=>entries.find(row=>row.event===name);
      expect(event("turn.history").data).toMatchObject({previousHistoryGuard:true,
        previousTurn:rows[1].id,previousChars:rows[1].text.length,
        previousHistorySources:5,previousHistoryLinks:0,preparedRoles:["user","assistant"]});
      // Past chats are off here, so the answer that rests on them does not go.
      expect(event("agent.history").data.validatedRoles).toEqual(["user"]);
      expect(event("llm.dispatch").data.roles).toEqual(["system","user","user"]);
      expect(entries.filter(row=>row.event==="llm.request_completed").at(-1).data).toMatchObject({inputTokens:1234,outputTokens:22});
      expect(event("turn.completed").data.answerPolicy).toBe("protected");
      expect(event("turn.completed").content).toEqual(allowAnswers ? {answer:"RESULT_FINAL"} : undefined);
      expect(event("turn.persistence").data).toMatchObject({outcome:"committed",includesAnswer:true});
      expect(raw.includes("RESULT_FINAL")).toBe(allowAnswers);
      expect(Boolean(event("turn.start").content)).toBe(includeContent);
      expect(raw).not.toContain("HIDDEN_");
    }finally{ store.dispose(); await deleteDiagnosticFiles("alpha"); }
  }
  expect(new Set(bodies).size).toBe(1);
});

test("the published reply and a failed final save are independently observable without extra writes", async () => {
  await setDiagnosticSettings("alpha",confirmed);
  const save = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error("PRIVATE_DISK_DETAILS"));
  const repo = {load:async()=>[{id:"fixture",title:"",createdAt:"now",updatedAt:"now",
    drafts:[],question:"Вопрос",rows:[]}],save,remove:async()=>{}};
  const store = new DirectChatStore("alpha",repo,async()=>({text:"Ответ",requests:1,sources:[]}));
  try {
    await store.initialize();
    await store.send({provider:"openai-compatible",apiKey:"HIDDEN_KEY",model:"fixture-model",
      baseUrl:"https://api.deepseek.com/v1",webSearchKey:""});
    expect(save).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().error).toMatch(/Не удалось сохранить историю/);
    const [file] = await listDiagnosticFiles("alpha");
    const raw = mockFileContents.get(path(file.name))!;
    const entries = raw.trim().split("\n").map(line=>JSON.parse(line));
    expect(entries.find(row=>row.event==="turn.completed").content.answer).toBe("Ответ");
    expect(entries.at(-1)).toMatchObject({event:"turn.persistence",data:{outcome:"failed",includesAnswer:true}});
    expect(raw).not.toContain("PRIVATE_DISK_DETAILS");
  } finally { store.dispose(); }
});
