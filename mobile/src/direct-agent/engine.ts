import type { CatalogHandle, NoteFilter, NotePageOptions } from "../local-memory/agent-catalog";
import { malformedToolText } from "./reply-policy";
import { CORRECT_NOTE } from "./tools/correction-tool";
import { diagnosticToolResultContent } from "./tool-diagnostics";
import { chatContent, checkedChatAttachments, type ChatAttachment } from "./chat-attachments";
import type { DirectAgentSettings } from "./settings";
import { anonymousLocalAllowed, validateBaseUrl, validateModel } from "./settings";
import { runCompatibleAgent } from "./compatible";
import { prepareDirectContext, withData } from "./context";
import type { UsedNote } from "./context";
import { createToolCatalog, scopeAgentInputs, checkToolBatch } from "./tool-catalog";
import { REQUEST_BUILTIN } from "./web-tools";
import { buildAgentSystemPrompt } from "./prompt";
import type { TaskState } from "./task-state";
import { currentChatOnly, dialogueHistory } from "./dialogue";
import { protectHistoryTurn } from "./history-sources";
import { requestModel } from "./request";
import type { Phase, XhrFactory } from "./stream";
import type { Timeouts } from "./net";
import type { DiagnosticTrace } from "./diagnostics";
import { DEFAULT_MODEL_CALL_LIMIT, MAX_DIRECT_REPLY_TOKENS, MAX_REASONING_REPLY_TOKENS, MAX_USER_PROMPT_CHARS, TRUNCATED_NOTE, isReasoningModel, validateModelCallLimit } from "./limits";
import type { MemorySnippet, NoteProposal } from "./memory";

import type { SavedArticleIntent, SavedArticleShortlist } from "./article-selection";
import type { MemorySection } from "./fact-tool";
import type { ChatNoteSource, ChatArticlePage, ChatArticleReadReport, ChatMemoryRef, HistoryExcerpt, HistorySource } from "./conversations";
import type { ChatMoveProposal, MoveRequest } from "./move-proposal";
import type { InboxTriageApproval, InboxTriagePage } from "./inbox-triage";
import type { InboxTriageProposal } from "./inbox-triage-proposal";
import type { VerifiedDuplicateMergeRequest } from "./duplicate-merge-gate";
import type { DuplicateCandidatesPage, DuplicateMatchKind } from "../local-memory/agent-catalog";
import type { SectionActionRequest, ChatSectionProposal } from "./section-actions";
import type { ContextCandidate, ConversationContext } from "./conversation-context";


type HistoryReply = {rowId:string; sources:HistorySource[]};
export type AgentTurn = { sentAt?:string; articleReadReport?:ChatArticleReadReport; noteSources?:ChatNoteSource[]; historyReply?:HistoryReply; role: "user" | "assistant"; content: string; attachments?: ChatAttachment[] };
/** `notice` is shown to the user before the answer, e.g. why web search failed. */
/** `memory`: the records the answer was based on, shown under it («Из памяти»). */
export type DirectResult = { text: string; sources: string[]; requests: number; notice?: string;
  historySources?: HistorySource[]; historyCitations?: number[]; noteSources?:ChatNoteSource[];
  awaitingClarification?: boolean;
  memory?: Array<UsedNote | ChatMemoryRef>; photoAction?: "model" | "import" | "prepare";
  taskState?: TaskState; proposalIds?: string[]; articlePage?: ChatArticlePage; articleReadReport?: ChatArticleReadReport;
  correctionProposal?: import("./note-correction").CorrectionProposal;
  moveProposal?: ChatMoveProposal; sectionProposal?: ChatSectionProposal; inboxApproval?: InboxTriageApproval; inboxTriageProposal?: InboxTriageProposal; duplicateMergeProposal?: VerifiedDuplicateMergeRequest; contextCandidate?: ContextCandidate };

export type WebRequest =
  | { provider:"builtin"; kind:"builtin"; publicOnly:true; value:string }
  | { provider:import("./settings").SearchProvider; kind:"search"|"read"; value:string };
export type DirectAgentOptions = {
  readSetup?:(feature:import("./tools/setup").SetupDestination)=>Promise<readonly {feature:string;state:string}[]>;
  /** Recheck a pending transfer against the same active, unlocked turn. */
  transferAvailable?: () => boolean;
  /** One local decision for the exact external operation, never model arguments. */
  confirmWeb?: (request: WebRequest) => Promise<boolean>;
  settings: DirectAgentSettings;
  prompt: string;
  history: AgentTurn[];
  promptSentAt?: string;
  /** Re-read with fresh scoped permissions, preserving order. No default grant. */
  approvedHistory?: (query?:string,room?:number) => Promise<{rows:readonly HistoryExcerpt[]; incomplete?:boolean; more?:boolean}>;
  refineHistory?: (query:string,nextPage?:boolean) => Promise<{evidence?:string; incomplete:boolean; more?:boolean}>;
  /** Installed internally only after prior messages are actually selected. */
  verifyHistory?: () => Promise<void>;
  verifyPreviousReplies?: (replies:HistoryReply[])=>Promise<void>;
  /** One fresh set per turn, separate from the display limit on memory links. */
  verifyNotes?: (refs:ChatNoteSource[])=>Promise<void>;
  /** Undefined result until a count or page (including an empty one) is used. */
  verifyCatalog?: ()=>Promise<void>|undefined;
  noteSources?: ChatNoteSource[];
  /** Only the explicitly selected, reauthorized article page may supply these. */
  articleSources?: HistorySource[];
  attachments?: ChatAttachment[];
  /** Restricted imports and document synthesis skip personal-memory prefetch. */
  skipLocalMemory?: boolean;
  taskState?: TaskState;
  onTaskState?: (state: TaskState) => void;
  /** Host confirms local active profile is unlocked; workspace never bypasses AppLock. */
  workspaceAvailable?: () => boolean;
  /** Durable serialized commit through the current conversation SQLCipher writer. */
  saveWorkspace?: (state: TaskState) => Promise<void>;
  pendingNotes?: Array<NoteProposal & { id: string }>;
  /** Links of the sources shown under earlier answers of this conversation,
   * newest answer first: «открой первую ссылку» means the first of them. */
  previousSources?: string[];
  /** Ask the model for other search words when memory finds nothing (п. 14). */
  rewrite?: boolean;
  signal?: AbortSignal;
  lookup: (query: string) => Promise<MemorySnippet[]>;
  /** Safe 9T2 read-only proposal; this callback NEVER writes a note. */
  previewCorrection?: (request:import("./note-correction").CorrectionRequest,sources:readonly ChatNoteSource[])=>
    Promise<import("./note-correction").CorrectionProposal|undefined>;
  previewMove?: (request:MoveRequest) => Promise<ChatMoveProposal>;
  requestInboxTriageApproval?: (limit:number)=>InboxTriageApproval;
  listInboxForTriage?: (options:{limit:number;cursor?:number})=>Promise<InboxTriagePage>;
  proposeInboxTriage?: (items:unknown)=>Promise<InboxTriageProposal>;
  /** S9-2: metadata-only exact duplicates from the existing SQLCipher catalogue. */
  findDuplicates?: (kind:DuplicateMatchKind,limit:number)=>Promise<DuplicateCandidatesPage>;
  /** Same central tool catalog; preview ONLY, never a write on model calls. */
  previewSectionAction?: (request:SectionActionRequest) => Promise<ChatSectionProposal>;
  /** 9T1: optional host-only bridge to the existing ACL-scoped text-to-photo
   * search. No image bytes, vectors or duplicate search index reach the LLM. */
  /** The model sees only that a selected local photo exists, never its bytes. */
  localPhotoCount?: number;
  replacedPhotoCount?:number;
  previousPhotos?: boolean;
  draftIsActive?: (id:string)=>boolean;
  /** A one-request capability, rechecked immediately before serialization.
   * Neither the capability nor the images are tool results. */
  requestPhotoAccess?: () => Promise<(() => ChatAttachment[]) | undefined>;
  searchPhotos?: (query: {mode:"text"|"image";description:string}) => Promise<{
    text: string; memory: ChatMemoryRef[];
    photoAction?: "model" | "import" | "prepare";
  }>;
  /** Recheck access and record version before reading a source excerpt. */
  read?: (id: string, version: number, offset?: number, budget?: number) => Promise<Record<string, unknown>>;
  readObservations?: (id:string,version:number,offset:number,budget:number) =>
    ReturnType<typeof import("./memory").readApprovedObservations>;
  /** List metadata/short previews from source-attached extraction records for
   * an already authorized record/version; all ACL checks repeat on the phone. */
  /** Searches only FTS-indexed source segments that independently pass note ACL. */
  searchSources?: (query: string, limit?: number, offset?: number) => Promise<Record<string, unknown>>;
  listSources?: (id: string, version: number, limit?: number) => Promise<Record<string, unknown>>;
  /** Read exactly one verified-source-version segment, with bounded cursor. */
  readSource?: (id: string, version: number, attachmentId: string,
    extractionId: string, segmentId: string, offset?: number, budget?: number) => Promise<Record<string, unknown>>;
  list?: (options: NotePageOptions, previous?:CatalogHandle[]) => Promise<Record<string, unknown>>;
  count?: (options: NoteFilter) => Promise<Record<string, unknown>>;
  /** Persisted authorized article cursor from this conversation, not model text. */
  keepArticleScope?:boolean;
  articleContinuation?: ChatArticlePage;
  /** Host-only link and verified row order. Never accepted from model arguments. */
  articleAnchor?:{conversationId:string;rowId:string;prefix:CatalogHandle[]};
  /** Selected source handles from the preceding article list; raw text is never copied to chat state. */
  articleSelection?: ChatArticlePage;
  /** 9T1: read-only selection via existing SQLCipher article reader, scoped by the host. */
  selectArticles?: (intent: SavedArticleIntent, cursor?: { beforeCreatedAt: string; beforeId: string; previous?:CatalogHandle[] }) => Promise<SavedArticleShortlist>;
  propose: (note: NoteProposal, photoNumbers?: number[]) => string | void;
  /** Stage locally until a source-checked reply, without publishing or writing. */
  stageHistoryDraft?: (note:NoteProposal, photoNumbers?:number[])=>string;
  /** Permitted destinations for the separately authorized import only. */
  sections?: MemorySection[];
  /** One encrypted dialogue label; never a memory-record ACL or an instruction to move notes. */
  context?: ConversationContext;
  /** Only ordinary user chat turns may ask the LLM to classify a dialogue. */
  contextClassificationEnabled?: boolean;
  /** Restricted mode for explicitly authorized import classification: only the same context tool. */
  contextOnly?: boolean;
  status?: (text: string) => void;
  transport?: typeof fetch;
  /** Receives the growing answer text while the model streams it. */
  onText?: (text: string) => void;
  /** A message for the user shown in the chat right away, e.g. "nothing in memory, searching the web". */
  notify?: (text: string) => void;
  /** Network stage of the current model call, for the progress line. */
  phase?: (phase: Phase) => void;
  /** Test hook: a fake XMLHttpRequest for the streaming path. */
  streamXhr?: XhrFactory;
  /** Test hook: shorter time limits. */
  timeouts?: Timeouts;
  /** Temporary, opt-in structured diagnostics; no-op when disabled. */
  diagnostic?: DiagnosticTrace;
  /** Main model calls for this message, captured from the device settings. */
  maxRequests?: number;
};

type OutputItem = {
  type: string;
  status?: string;
  name?: string;
  call_id?: string;
  arguments?: string;
  action?: { sources?: Array<{ url?: string }> };
  content?: Array<{ type?: string; text?: string; annotations?: Array<{ type?: string; url?: string }> }>;
};
type Response = {
  status?: string;
  incomplete_details?: { reason?: string };
  output?: OutputItem[];
  output_text?: string;
  error?: { message?: string };
};
export const MAX_DIRECT_REQUESTS = DEFAULT_MODEL_CALL_LIMIT;
export { MAX_DIRECT_REPLY_TOKENS, MAX_REASONING_REPLY_TOKENS, TRUNCATED_NOTE, isReasoningModel };

export function collectSources(output: OutputItem[]): string[] {
  const sources = new Set<string>();
  for (const item of output) {
    for (const source of item.action?.sources || []) {
      if (typeof source.url === "string") {
        try {
          const url = new URL(source.url);
          if (url.protocol === "https:") sources.add(url.toString());
        } catch { /* untrusted external URL */ }
      }
    }
    for (const content of item.content || []) {
      for (const ann of content.annotations || []) {
        if (ann.type === "url_citation" && typeof ann.url === "string") {
          try {
            const url = new URL(ann.url);
            if (url.protocol === "https:") sources.add(url.toString());
          } catch { /* ignore malformed untrusted URLs */ }
        }
      }
    }
  }
  return [...sources].slice(0, 8);
}
function extractText(response: Response): string {
  if (typeof response.output_text === "string" && response.output_text.trim()) return response.output_text.trim();
  return (response.output || []).filter(i => i.type === "message")
    .flatMap(i => i.content || [])
    .filter(c => c.type === "output_text" && typeof c.text === "string")
    .map(c => c.text || "").join("\n").trim();
}
function toolArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || value.length > 120_000) throw new Error("Некорректные аргументы инструмента");
  const obj: unknown = JSON.parse(value);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Некорректные аргументы инструмента");
  return obj as Record<string, unknown>;
}

/** Stateless Responses API: no backend, no remote conversation store.
 * Native OpenAI requests use Responses; compatible endpoints use their own protocol.
 */
export async function runDirectAgent(options: DirectAgentOptions): Promise<DirectResult> {
  const historyInput = options.history.length;
  options=scopeAgentInputs(options);
  const scopedHistory = options.history.length;
  const { settings, signal, status } = options;
  if (!settings.model || (!settings.apiKey && !anonymousLocalAllowed(settings))) throw new Error("Сначала настройте API-ключ и модель");
  // Validate the same complete turn before any lookup or provider-specific work.
  const prompt = options.prompt.trim();
  const attachments = checkedChatAttachments(options.attachments);
  if (!prompt && !attachments.length && !options.localPhotoCount) throw new Error("Введите вопрос");
  if (prompt.length > MAX_USER_PROMPT_CHARS) throw new Error("Сообщение слишком длинное. Разделите текст на части.");
  options = { ...options, prompt, attachments, noteSources:undefined };
  // Only reintroduce a dependent answer after checking every underlying
  // record. Preserve independent messages even if an old source is gone.
  let removedByHistoryCheck=0;
  if(options.history.some(turn=>turn.noteSources || turn.historyReply)) {
    const history:AgentTurn[]=[];
    const replies:HistoryReply[]=[];
    const verify=options.verifyPreviousReplies;
    for(const turn of options.history) {
      if(turn.noteSources) {
        if(!options.verifyNotes || !turn.noteSources.length) continue;
        try { await options.verifyNotes(turn.noteSources); } catch { continue; }
      }
      if(turn.historyReply) {
        const reply=turn.historyReply;
        if(!verify || !settings.allowHistory || currentChatOnly(prompt) || turn.role!=="assistant" || !reply.sources.length) {
          removedByHistoryCheck++;
          continue;
        }
        try { await verify([reply]); } catch { removedByHistoryCheck++; continue; }
        replies.push(reply);
      }
      history.push(turn);
    }
    options.history=history;
    if(replies.length && verify) {
      const prior=options;
      options={...prior,verifyHistory:async()=>{
        await prior.verifyHistory?.();
        await verify(replies);
      }};
      protectHistoryTurn(options,prior);
    }
  }
  options.diagnostic?.("agent.history", {
    removedByScope: historyInput - scopedHistory, removedByNoteCheck: scopedHistory - options.history.length - removedByHistoryCheck,
    removedByHistoryCheck,
    validatedTurns: options.history.length, validatedRoles: options.history.map(t => t.role),
    lastHasReport: Boolean(options.history.at(-1)?.articleReadReport),
  });
  options.diagnostic?.("agent.route", { provider: settings.provider, model: settings.model });
  if (settings.provider !== "openai") return runCompatibleAgent(options);
  const maxRequests = validateModelCallLimit(options.maxRequests ?? DEFAULT_MODEL_CALL_LIMIT);
  options.diagnostic?.("agent.call_limit", { maxRequests });
  const initial = await prepareDirectContext(options);
  if (initial.protect) options=initial.protect();
  options.diagnostic?.("agent.context", { chars: initial.context.length, notes: initial.notes.length,
    used: initial.used.length, builtinWeb: initial.builtinWeb });
  // The same authoritative registry both advertises and executes tools.
  // Build the model's instructions only AFTER its allowed tools are known.
  const toolSources: string[] = [];
  const catalog = createToolCatalog(options, toolSources, initial.notes, initial.used, initial.offerBuiltin);
  let publicQuery=initial.builtinWeb ? prompt : undefined;
  const input: unknown[] = [
    ...dialogueHistory(options.history).map(turn => ({role:turn.role, content:chatContent(turn.content, turn.attachments, "responses")})),
    { role: "user", content: chatContent(withData(initial.context, prompt), options.attachments, "responses") },
  ];
  const collected = new Set<string>();
  const reasoning = isReasoningModel(settings.model);

  for (let attempt = 1; attempt <= maxRequests; attempt++) {
    if (signal?.aborted) throw new Error("Запрос остановлен");
    if (options.transferAvailable?.() === false) publicQuery=undefined;
    const photos = catalog.takePhotos();
    const {guidance,definitions,correction,evidence,recap}=catalog.forRequest(maxRequests-attempt,!!publicQuery);
    const tools: object[] = definitions.map(t => ({ type:"function", ...t, strict:true }));
    if (publicQuery) {
      guidance.push({ name:"web_search" });
      tools.push({ type:"web_search", search_context_size:"low", external_web_access:true });
    }
    const systemText = buildAgentSystemPrompt({
      ...evidence,hasHistoryEvidence:!publicQuery && Boolean(initial.historySources?.length),
      protocol:"responses", contextOnly:options.contextOnly,
      context:publicQuery ? undefined : options.context,
      contextEnabled:!publicQuery && options.contextClassificationEnabled, tools:guidance,
    }) + correction;
    options.diagnostic?.("agent.prompt", { chars: systemText.length });
    options.diagnostic?.("agent.tools_available", { names: guidance.map(t => t.name), canProposeCorrection:guidance.some(t=>t.name===CORRECT_NOTE) });
    status?.("Запрос к LLM (" + attempt + "/" + maxRequests + ")");
    // A public query is the complete, displayed scope of this one web call.
    // Do not include replay, encrypted reasoning, memory, attachments or chat metadata.
    const scope = publicQuery ? [{role:"user", content:publicQuery}] :
      recap ? [...input,{role:"user",content:recap}] : input;
    const data = await requestModel({...options,onText:publicQuery && !initial.builtinWeb ? undefined : catalog.onText}, validateBaseUrl(settings.baseUrl || "https://api.openai.com/v1", "openai") + "/responses",
      { Authorization: "Bearer " + settings.apiKey, "Content-Type": "application/json" },
      {
        model: validateModel(settings.model), input: [{ role:"system", content:systemText }, ...scope], tools, store: false,
        include: reasoning ? ["reasoning.encrypted_content", "web_search_call.action.sources"] : ["web_search_call.action.sources"],
        max_output_tokens: reasoning ? MAX_REASONING_REPLY_TOKENS : MAX_DIRECT_REPLY_TOKENS,
      }, "responses", reasoning, publicQuery ? [] : photos) as Response;
    if (!data || typeof data !== "object") throw new Error("Неожиданный ответ модели");
    if (data.error || data.status === "failed") throw new Error("Модель не смогла обработать запрос");
    if (!Array.isArray(data.output)) throw new Error("Неожиданный ответ модели");
    if (publicQuery && data.output.some(item=>item.type==="web_search_call" && item.status==="completed"))
      catalog.markWebRead();
    if (publicQuery && !initial.builtinWeb) {
      // Only public results return to the private turn. Native web, tool state
      // and provider reasoning cannot follow them into the final request.
      if (data.output.some(item=>item.type==="function_call") || malformedToolText(extractText(data)))
        throw new Error("Поиск не вернул публичные сведения.");
      const urls=collectSources(data.output);
      urls.forEach(url=>collected.add(url));
      const text=extractText(data);
      const result={text:text.slice(0,6000),urls,incomplete:data.status==="incomplete" || text.length>6000};
      input.push({role:"user",content:withData("Результат разрешённого поиска в интернете.\n"+JSON.stringify(result),prompt)});
      publicQuery=undefined;
      continue;
    }
    const calls = data.output.filter(i => i.type === "function_call");
    const prose=extractText(data);
    const raw = !calls.length || data.status === "incomplete" || malformedToolText(prose) ? prose : "";
    const text = raw ? catalog.finalReply(raw) : raw;
    if (text===undefined) continue;
    catalog.observeSources(collectSources(data.output.filter(item => item.type === "web_search_call")));
    if (data.status === "incomplete") {
      // Keep whatever the model managed to write instead of losing the answer.
      if (text) return { text: text + TRUNCATED_NOTE, sources: [...new Set([...collected, ...collectSources(data.output)])].slice(0, 8), requests: attempt, ...catalog.finish(initial.historySources) };
      throw new Error(data.incomplete_details?.reason === "max_output_tokens"
        ? "Модель израсходовала лимит ответа, не успев ответить. Уточните или сократите вопрос."
        : "Модель не закончила ответ. Повторите запрос.");
    }
    for (const url of [...collectSources(data.output), ...toolSources]) collected.add(url);
    options.diagnostic?.("llm.response", { protocol: "responses", attempt, status: data.status || "unknown",
      outputItems: data.output.length, toolCalls: calls.length, sources: collected.size,
      incompleteReason: data.incomplete_details?.reason || null });
    if (!calls.length) {
      if (!text) throw new Error("Модель не вернула текст ответа");
      return { text, sources: [...collected].slice(0, 8), requests: attempt, ...catalog.finish(initial.historySources) };
    }
    if (publicQuery) throw new Error("Для разрешённого поиска модель не вернула ответ.");
    // With store:false the entire output (including encrypted reasoning state)
    // must be replayed to continue the tool loop.
    // Reasoning items without encrypted content cannot be replayed.
    input.push(...(reasoning ? data.output : data.output.filter(item => item.type !== "reasoning")));
    checkToolBatch(calls.length,attempt,maxRequests);
    for (const call of calls) {
      if (signal?.aborted) throw new Error("Запрос остановлен");
      if (!call.call_id) throw new Error("Инструмент не содержит идентификатор вызова");
      let result: Record<string, unknown>;
      try {
        const args = toolArguments(call.arguments);
        result = await catalog.run(call.name || "", args);
        if (call.name===REQUEST_BUILTIN && result.outcome==="state_updated" &&
            result.approved===true && typeof result.publicQuery==="string") publicQuery=result.publicQuery;
        toolSources.forEach(url => collected.add(url));
      } catch {
        if (signal?.aborted) throw new Error("Запрос остановлен");
        options.diagnostic?.("llm.tool_failed", { name: call.name || "unknown" });
        result = { error: "tool_failed_or_unavailable" };
      }
      options.diagnostic?.("llm.tool_result", { name: call.name || "unknown",
        failed: "error" in result, chars: JSON.stringify(result).length }, diagnosticToolResultContent(call.name || "", result));
      input.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) });
    }
    const checked=await catalog.checkedResult(attempt,initial.historySources,collected);
    if(checked)return checked;
  }
  throw new Error("Превышен лимит запросов к LLM");
}
