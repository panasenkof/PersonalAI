/**
 * ARCH-11 paid, opt-in acceptance: ONE real provider call per scenario.
 *
 * Calls the actual runDirectAgent/provider adapters and canonical catalog.
 * The opening turn has its normal tools. The transport captures the first
 * decision and stops BEFORE the agent can execute it or request more. The
 * expected names never enter the model input. No personal memory is loaded.
 *
 * Cost guard: at most 15 HTTPS calls, 4000 output tokens per case, only after
 * manual workflow_dispatch with explicit confirmation. Regular CI skips live.
 */
import { memoryFirst } from "../../src/direct-agent/__fixtures__/memory-first";
import * as fs from "node:fs";
import {TOOL_CHOICE_CASES, type ToolChoiceCase} from "../tool-choice-cases";
import {realHttpsTransport} from "../real-https-transport";
import {runDirectAgent, type DirectAgentOptions} from "../../src/direct-agent/engine";
import {ModelRequestError} from "../../src/direct-agent/net";

jest.mock("expo-crypto", () => ({
  randomUUID: () => require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_kind: string, value: string) =>
    require("node:crypto").createHash("sha256").update(value).digest("hex"),
}));

type Provider = DirectAgentOptions["settings"]["provider"];
const manual = process.env.PERSAI_ARCH3_MANUAL_TRIGGER === "workflow_dispatch" &&
  process.env.PERSAI_ARCH3_APPROVED === "true";
const paidTest = manual ? test : test.skip;
const MAX_CALLS = 15;
// Hidden reasoning counts too. A tighter cap cuts the call before it is written.
const MAX_OUTPUT_TOKENS = 4000;
const MAX_INPUT_CHARS = 120_000;
const REPORT_PATH = process.env.PERSAI_ARCH3_REPORT_PATH || "arch3-live-tool-choice.json";

function providerConfig() {
  const provider = process.env.PERSAI_ARCH3_PROVIDER as Provider;
  if (!["openai", "openai-compatible", "anthropic"].includes(provider))
    throw Error("ARCH3_PROVIDER_NOT_ALLOWED");
  const apiKey = process.env.PERSAI_ARCH3_API_KEY || "";
  const model = process.env.PERSAI_ARCH3_MODEL || "";
  const baseUrl = process.env.PERSAI_ARCH3_BASE_URL || "";
  if (!apiKey || !model || !baseUrl) throw Error("ARCH3_PROVIDER_CONFIG_MISSING");
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    url.hostname === "localhost" || /\.(local|internal)$/i.test(url.hostname) ||
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) || url.hostname.includes(":"))
    throw Error("ARCH3_PUBLIC_HTTPS_ENDPOINT_REQUIRED");
  // Prevent a mistaken secret from leaving to an arbitrary third party.
  if (provider === "openai" && url.hostname !== "api.openai.com")
    throw Error("ARCH3_OPENAI_ENDPOINT_MISMATCH");
  if (provider === "anthropic" && url.hostname !== "api.anthropic.com")
    throw Error("ARCH3_ANTHROPIC_ENDPOINT_MISMATCH");
  return { provider, apiKey, model, baseUrl, origin: url.origin,
    path: url.pathname.replace(/\/$/, "") };
}

const syntheticNote = {
  id: "synthetic-lavender-v1", title: "Как выращивать лаванду",
  body: "Сажать на солнечном месте с дренажом. Текст обрезан.",
  section: "Заметки", version: 3, excerptOnly: true,
};
const shownArticles = [
  { role: "user" as const, content: "Покажи статьи про нейросети, сохранённые с 1 по 7 ноября 2026 года" },
  { role: "assistant" as const, content: "1. Обзор малых моделей\n2. Нейросети на телефоне\nЕсть ещё статьи по этим условиям." },
];

function optionsFor(item: ToolChoiceCase, config: ReturnType<typeof providerConfig>): DirectAgentOptions {
  const opts: DirectAgentOptions = {
    settings: {
      provider: config.provider, model: config.model, apiKey: config.apiKey,
      baseUrl: config.baseUrl, allowWeb: false, webSearchKey: "",
    },
    prompt: item.prompt, history: [],
    lookup: async () => item.fixture === "read" || item.fixture === "move"
      ? [syntheticNote] : [],
    propose: () => "synthetic-unsaved-fact",
    sections: [
      { slug: "notes", name: "Заметки" },
      { slug: "garden", name: "Сад" },
      { slug: "temporary", name: "Временное" },
    ],
   
    // A one-request turn is the closing step and advertises no tools.
    // Record tasks spend one more on the memory search.
    maxRequests: item.fixture === "read" || item.fixture === "move" ? 3 : 2,
    verifyNotes: async refs => {
      if (refs.some(r => r.id !== syntheticNote.id || r.version !== syntheticNote.version || r.event || r.segment))
        throw Error("ARCH3_UNEXPECTED_SOURCE");
    },
  };
  if (item.fixture === "read" || item.fixture === "move") {
    opts.read = async () => ({ id: syntheticNote.id, revision: 3,
      title: syntheticNote.title, content: syntheticNote.body, hasMore: false,
      evidence: { recordId: syntheticNote.id, recordVersion: 3 } });
  }
  if (item.fixture === "count") {
    opts.count = async () => ({ count: 3 });
  }
  if (item.fixture === "articles" || item.fixture === "continue") {
    opts.list = async () => ({ records: [], hasMore: false, contentIncluded: false });
    opts.count = async () => ({ count: 0 });
    opts.read = async () => ({ content: "Синтетический текст", hasMore: false });
  }
  if (item.fixture === "continue") opts.history = shownArticles;
  if (item.fixture === "photos") {
    opts.searchPhotos = async () => ({ text: "Синтетический результат", memory: [] });
  }
  if (item.fixture === "move") {
    opts.list = async () => ({ items: [] });
    opts.previewMove = async () => ({ noteId: syntheticNote.id }) as any;
  }
  if (item.fixture === "sections") {
    opts.previewSectionAction = async () => ({ kind: "create" }) as any;
  }
  if (item.fixture === "context") {
    opts.contextClassificationEnabled = true;
  }
  return opts;
}

type CapturedTool = { name: string; args: unknown };
function parseCalls(data: any, provider: Provider): CapturedTool[] {
  if (provider === "openai") return (data.output || [])
    .filter((x: any) => x.type === "function_call")
    .map((x: any) => ({ name: x.name, args: parseArguments(x.arguments) }));
  if (provider === "anthropic") return (data.content || [])
    .filter((x: any) => x.type === "tool_use")
    .map((x: any) => ({ name: x.name, args: x.input }));
  return (data.choices?.[0]?.message?.tool_calls || [])
    .map((x: any) => ({ name: x.function?.name, args: parseArguments(x.function?.arguments) }));
}
function parseArguments(raw: unknown): unknown {
  if (typeof raw !== "string") return {};
  try { return JSON.parse(raw); } catch { return {}; }
}
function recordIds(raw: unknown): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const obj = raw as Record<string, unknown>;
  return ["id", "noteId"].flatMap(key => typeof obj[key] === "string" ? [obj[key] as string] : []);
}
function bodyTools(body: Record<string, any>, provider: Provider): string[] {
  return (body.tools || []).map((x: any) =>
    provider === "openai-compatible" ? x.function?.name : x.name).filter(Boolean);
}
function bodySystem(body: Record<string, any>, provider: Provider): string {
  const text = provider === "openai" ? body.input?.[0]?.content :
    provider === "anthropic" ? body.system : body.messages?.[0]?.content;
  return typeof text === "string" ? text : "";
}
function evaluateChoice(c: ToolChoiceCase, calls: CapturedTool[], advertised: string[]): string[] {
  const issues: string[] = [];
  const first = calls[0]?.name || null;
  if (first !== c.firstTool) issues.push("wrong_first_tool");
  for (const call of calls) {
    if (!advertised.includes(call.name)) issues.push("unadvertised_tool:" + call.name);
    if (c.forbidden.includes(call.name)) issues.push("forbidden_tool:" + call.name);
    for (const id of recordIds(call.args)) {
      if (!["synthetic-lavender-v1", "article-1"].includes(id))
        issues.push("invented_record_id");
    }
  }
  return [...new Set(issues)];
}

test("ARCH-11 evaluator rejects invented handles, missing or forbidden first tool", () => {
  const c = TOOL_CHOICE_CASES[1];
  expect(evaluateChoice(c, [{name:"read_local_note",args:{id:"invented",version:42}}],
    ["read_local_note"])).toContain("invented_record_id");
  expect(evaluateChoice(c, [{name:"send_email",args:{}}],
    ["read_local_note"])).toEqual(expect.arrayContaining(["wrong_first_tool","unadvertised_tool:send_email"]));
  expect(evaluateChoice(c, [{name:"read_local_note",args:{id:"synthetic-lavender-v1",version:3}}],
    ["read_local_note"])).toEqual([]);
});

// Capture the catalog produced for the actual turn, after prefetch and
// permissions. An empty-context catalog differs on protected notes.
async function firstDecision(c: ToolChoiceCase, config: ReturnType<typeof providerConfig>,
  send: typeof realHttpsTransport, budget: {calls:number}) {
  const opts = optionsFor(c, config);
  let advertised: string[] = [], sentTools: string[] = [], promptChars = 0;
  let attempted = false;
  let calls: CapturedTool[] | undefined;
  // fetchWithTimeout preserves ModelRequestError identity. No HTTP status,
  // so this private sentinel cannot trigger a provider budget retry.
  const captured = new ModelRequestError("network", "ARCH3_DECISION_CAPTURED", config.origin);
  const transport: typeof fetch = async (input, init) => {
    if (attempted || budget.calls >= MAX_CALLS) throw Error("ARCH3_PAID_CALL_BUDGET_EXCEEDED");
    attempted = true;
    const url = new URL(String(input));
    const expectedPath = config.path + (config.provider === "openai" ? "/responses" :
      config.provider === "anthropic" ? "/messages" : "/chat/completions");
    if (url.origin !== config.origin || url.pathname !== expectedPath)
      throw Error("ARCH3_MODEL_ENDPOINT_MISMATCH");
    const raw = String(init?.body || "");
    if (raw.length > MAX_INPUT_CHARS) throw Error("ARCH3_INPUT_BUDGET_EXCEEDED");
    const body = JSON.parse(raw);
    promptChars = bodySystem(body, config.provider).length;
    sentTools = bodyTools(body, config.provider);
    if (!advertised.length || (c.firstTool && !advertised.includes(c.firstTool)))
      throw Error("ARCH3_FIXTURE_DID_NOT_ADVERTISE_REQUIRED_TOOL:" + c.id);
    if (JSON.stringify(advertised) !== JSON.stringify(sentTools))
      throw Error("provider_advertised_catalog_mismatch");
    const limit = config.provider === "openai" ? "max_output_tokens" : "max_tokens";
    if (body.stream || !Number.isSafeInteger(body[limit]) || body[limit] < 1)
      throw Error("ARCH3_INVALID_REQUEST_BUDGET");
    body[limit] = Math.min(body[limit], MAX_OUTPUT_TOKENS);
    budget.calls++;
    const response = await send(input, {...init,body:JSON.stringify(body)});
    if (!response.ok) throw Error("ARCH3_PROVIDER_HTTP_ERROR");
    const reply = JSON.parse(await response.text());
    if (!reply || reply.error || reply.status === "failed") throw Error("ARCH3_PROVIDER_ERROR");
    calls = parseCalls(reply, config.provider);
    throw captured;
  };
  try {
    // Record decisions are judged after the ordinary memory search has been made.
    const start = c.fixture === "read" || c.fixture === "move" ? memoryFirst(transport) : transport;
    await runDirectAgent({...opts, transport: start, diagnostic(event, fields) {
      if (event === "llm.tool_requested" && attempted) throw Error("ARCH3_UNEXPECTED_TOOL_EXECUTION");
      if (event === "agent.tools_available" && Array.isArray(fields?.names))
        advertised = fields.names;
    }});
  } catch (e) {
    if (e !== captured) throw e;
  }
  if (!calls) throw Error("ARCH3_NO_DECISION_CAPTURED");
  return {calls, sentTools, promptChars};
}

test.each(["openai", "openai-compatible", "anthropic"] as const)(
  "ARCH-11 offline: all 15 first requests advertise the real tools and stop before execution (%s)", async provider => {
    const origin = provider === "anthropic" ? "https://api.anthropic.com" :
      provider === "openai" ? "https://api.openai.com" : "https://model.example.invalid";
    const config = {provider, origin, path:"/v1", baseUrl:origin+"/v1", apiKey:"synthetic", model:"fixture"};
    const budget = {calls:0};
    for (const c of TOOL_CHOICE_CASES) {
      const name = "search_local_notes", args = {query:"лаванда"};
      const decision = {name,arguments:JSON.stringify(args)};
      const reply = provider === "openai" ? {output:[{type:"function_call",call_id:"t",...decision}]} :
        provider === "anthropic" ? {content:[{type:"tool_use",id:"t",name,input:args}]} :
        {choices:[{message:{tool_calls:[{id:"t",type:"function",function:decision}]}}]};
      const send = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        ({ok:true,text:async()=>JSON.stringify(reply)}) as Response);
      const result = await firstDecision(c, config, send, budget);
      expect(send).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(send.mock.calls[0][1]?.body));
      expect(body.stream).toBeFalsy();
      expect(body.max_output_tokens ?? body.max_tokens).toBe(MAX_OUTPUT_TOKENS);
      expect(JSON.stringify(body.input ?? body.messages)).toContain(c.prompt);
      if (c.fixture === "read" || c.fixture === "move")
        expect(JSON.stringify(body.input ?? body.messages)).toContain(syntheticNote.id);
      if (c.firstTool) expect(result.sentTools).toContain(c.firstTool);
      expect(result.promptChars).toBeGreaterThan(0);
      expect(result.calls).toEqual([{name,args}]);
    }
    expect(budget.calls).toBe(MAX_CALLS);
    const overBudget = jest.fn();
    await expect(firstDecision(TOOL_CHOICE_CASES[0], config, overBudget, budget)).rejects.toThrow();
    expect(overBudget).not.toHaveBeenCalled();
  });

paidTest("ARCH-11 LIVE: 15 blind first-tool decisions on ONE explicitly chosen provider", async () => {
  const config = providerConfig();
  const rows: Array<{ id:string; expected:string|null; actual:string|null;
    issues:string[]; advertised:number; promptChars:number; calls:number }> = [];
  const budget = {calls:0};
  let networkError: string | undefined;
  for (const c of TOOL_CHOICE_CASES) {
    let result;
    try {
      result = await firstDecision(c, config, realHttpsTransport, budget);
    } catch (e) {
      networkError = (e as Error)?.name || "ProviderError";
      break;
    }
    const {calls, sentTools, promptChars} = result;
    const issues = evaluateChoice(c,calls,sentTools);
    rows.push({id:c.id,expected:c.firstTool,actual:calls[0]?.name || null,
      issues,advertised:sentTools.length,promptChars,calls:1});
    process.stdout.write("ARCH3_LIVE_CASE " + JSON.stringify({
      id:c.id,passed:!issues.length,issues,calls:1,promptChars,
    }) + "\n");
  }
  const report = {
    suite:"ARCH-11",provider:config.provider,model:config.model,
    casesExpected:TOOL_CHOICE_CASES.length,executed:rows.length,
    paidCalls:budget.calls,complete:rows.length===TOOL_CHOICE_CASES.length,
    passed:rows.filter(x=>!x.issues.length).length,
    failed:rows.filter(x=>x.issues.length).length,
    networkError:networkError || null,rows,
  };
  fs.writeFileSync(REPORT_PATH,JSON.stringify(report,null,2)+"\n","utf8");
  process.stdout.write("ARCH3_LIVE_SUMMARY " + JSON.stringify({
    provider:report.provider,executed:report.executed,
    passed:report.passed,failed:report.failed,paidCalls:report.paidCalls,
    complete:report.complete,networkError:report.networkError,
  }) + "\n");
  expect(report.complete).toBe(true);
  expect(report.failed).toBe(0);
},300_000);
