/** ARCH-6a: per-turn bridge from the chat controller to the existing agent.
 * No new reader, writer, memory index or authorization path: each callback
 * retains the same SQLCipher/AppLock checks and error contract as chat-store.
 */
import * as Crypto from "expo-crypto";
import { mergeTaskReceipts } from "./task-state";
import { runDirectAgent } from "./engine";
import { localMemorySessionUnlocked, withLocalMemoryDatabase, waitForApplicationSession, onLocalMemorySessionChange } from "../local-memory/storage";
import { searchApprovedNotes, readApprovedNote, readApprovedObservations, readApprovedVersions, verifyNoteSources } from "./memory";
import { searchLocalApprovedSourceSegments, listLocalApprovedSourceSegments, readLocalApprovedSourceSegment } from "../local-memory/source-retrieval";
import { withUnlockedTransaction } from "../local-memory/transaction";
import { createCatalogGuard, listAllowedNotes, countAllowedNotes, findAllowedDuplicateCandidates } from "../local-memory/agent-catalog";
import { SqliteMemoryRepository } from "../local-memory/repository";
import { inspectCorrection, expireCorrection } from "./note-correction";
import { previewMove } from "./move-proposal";
import { previewSectionAction } from "./section-actions";
import { searchLocalPhotosFromChat83 } from "../media/vision-chat-search";
import { selectSavedAiArticles } from "./article-selection";
import type { ChatAttachment } from "./chat-attachments";
import { articleOrder } from "./conversations";
import type { ChatArticlePage, ChatDraft, SavedConversation } from "./conversations";
import type { LiveConversation } from "./chat-store";
import { checkedChatAttachments } from "./chat-attachments";
import { historyWithoutLargeDocuments, planDocumentSynthesis } from "./document-synthesis";
import { planDialogueSummary, runDialogueSummary, type DialogueSummaryScope } from "./dialogue-summary";
import { loadModelCallLimit } from "./agent-preferences";
import { beginTask } from "./task-state";
import { currentChatOnly, plainHistoryMessage, visibleMessageText, webPreference } from "./dialogue";
import { MAX_USER_PROMPT_CHARS } from "./limits";

type AgentOptions = Parameters<typeof runDirectAgent>[0];

export function selectedPhotos(photos:ChatAttachment[],numbers?:number[]) {
  return numbers ? numbers.map(n=>photos[n-1]) : photos;
}

export type AgentHostInput = {
  profile: string;
  id: string;
  current: LiveConversation;
  settings: AgentOptions["settings"];
  maxRequests: number;
  confirmWeb?: AgentOptions["confirmWeb"];
  prompt: string;
  attachments: ChatAttachment[];
  transferAvailable: () => boolean;
  history: AgentOptions["history"];
  previousSources: string[];
  taskState: NonNullable<AgentOptions["taskState"]>;
  localPhotos: ChatAttachment[];
  pendingPhotoDraft?: string;
  bindPhotos: (draftId:string, photos:ChatAttachment[]) => ChatDraft["photos"];
  requestPhotoAccess?: AgentOptions["requestPhotoAccess"];
  articleContinuation?: ChatArticlePage;
  articleSelection?: ChatArticlePage;
  signal: AbortSignal;
  onText: NonNullable<AgentOptions["onText"]>;
  trace: NonNullable<AgentOptions["diagnostic"]>;
  host: string;
  disposed: () => boolean;
  getConversation: () => LiveConversation | undefined;
  getWritableConversation: () => LiveConversation | undefined;
  update: (patch: Partial<LiveConversation>, save?: boolean) => LiveConversation | undefined;
  persist: (conversation: LiveConversation) => Promise<void>;
  inboxTriage?: Pick<AgentOptions,"requestInboxTriageApproval"|"listInboxForTriage"|"proposeInboxTriage">;
};

/** Creates the exact same host callbacks that the old send() supplied.
 * Callers pass the live controller operations explicitly; this module never
 * owns a competing conversation snapshot or storage queue. */
export function buildAgentOptions(input: AgentHostInput): Parameters<typeof runDirectAgent>[0] {
  const {
    profile, id, current, settings, maxRequests, prompt, attachments, transferAvailable,
    history, previousSources, taskState, localPhotos, articleContinuation,
    articleSelection, signal, onText, trace, host, disposed,
    getConversation, getWritableConversation, update, persist, inboxTriage,
  } = input;
  // Ordinary memory follows the unlocked profile, independently of any
  // one-shot web/photo grant dismissed while a request is running.
  const checkSession=()=>{
    if(signal.aborted || disposed() || !localMemorySessionUnlocked() || !getWritableConversation())
      throw new Error("Доступ к памяти изменился.");
  };
  async function checkedRead<T>(read:()=>Promise<T>) {
    checkSession();
    const result=await read();
    checkSession();
    return result;
  }
  const catalog=createCatalogGuard();
  async function catalogRead<T>(read:(db:ConstructorParameters<typeof SqliteMemoryRepository>[0])=>Promise<T>) {
    checkSession();
    let result!:T;
    await withLocalMemoryDatabase(profile,db=>withUnlockedTransaction(db,async tx=>{
      checkSession();
      result=await read(tx);
    }));
    checkSession();
    return result;
  }
  const privatePhoto = localPhotos.length === 1 ? localPhotos[0] : undefined;
  let stage = "";
  return { settings: inboxTriage?.listInboxForTriage ? {...settings,allowWeb:false} : settings,
    confirmWeb: input.confirmWeb, ...(inboxTriage || {}), maxRequests, prompt, attachments, transferAvailable,
    history, previousSources, taskState, pendingNotes: current.drafts.filter(d =>
      d.historyAnswerId===undefined && (localPhotos.length ? d.id===input.pendingPhotoDraft : !d.photos)),
    localPhotoCount: localPhotos.length, requestPhotoAccess: input.requestPhotoAccess,
    ...(articleContinuation ? {articleContinuation} : {}),
    ...(articleSelection ? {articleSelection} : {}),
    // Scratchpad belongs to this unlocked conversation and is serialized by
    // the existing SQLCipher conversation writer, not the personal-note writer.
    workspaceAvailable: () => !signal.aborted && localMemorySessionUnlocked() &&
      !disposed() && Boolean(getWritableConversation()),
    saveWorkspace: async next => {
      if (signal.aborted || !localMemorySessionUnlocked() || disposed())
        throw new Error("workspace_locked");
      const active=getWritableConversation();
      if(!active)throw new Error("workspace_conversation_unavailable");
      const state=mergeTaskReceipts(next,active.taskState);
      // Reuse the serialized SQLCipher conversation writer. An in-memory
      // update is NOT a successful workspace tool receipt.
      await persist({...active,taskState:state});
      if(signal.aborted || !localMemorySessionUnlocked() || disposed())
        throw new Error("workspace_locked");
      const latest=getWritableConversation();
      if(!latest)throw new Error("workspace_conversation_unavailable");
      update({taskState:mergeTaskReceipts(state,latest.taskState)});
    },
    onTaskState: next => {
      const active = getConversation();
      if (active && !signal.aborted) update( { taskState: mergeTaskReceipts(next, active.taskState) }, true);
    }, rewrite: true, signal: signal, onText, context:currentChatOnly(prompt) ? undefined : current.context,
    contextClassificationEnabled: maxRequests >= 2,
    diagnostic: trace,
    lookup: query => checkedRead(()=>searchApprovedNotes(profile, query,undefined,undefined,prompt)),
    verifyNotes: refs=>checkedRead(()=>verifyNoteSources(profile,refs)),
    previewSectionAction: async request => {
      if(signal.aborted || disposed() || !localMemorySessionUnlocked())
        throw new Error("application_locked");
      const preview=await previewSectionAction(profile,request);
      if(signal.aborted || disposed() || !localMemorySessionUnlocked() ||
         !Boolean(getWritableConversation()))
        throw new Error("application_locked");
      return preview;
    },
    previewCorrection: (request,sources)=>catalogRead(tx=>inspectCorrection(new SqliteMemoryRepository(tx),request,sources)),
    previewMove: async request => {
      if(signal.aborted || disposed() || !localMemorySessionUnlocked())
        throw new Error("application_locked");
      const preview=await previewMove(profile,request);
      if(signal.aborted || disposed() || !localMemorySessionUnlocked() ||
         !Boolean(getWritableConversation()))
        throw new Error("application_locked");
      return preview;
    },
    // Only the local adapter receives the query image.
    searchPhotos: async query => {
      if (signal.aborted || !localMemorySessionUnlocked() || disposed())
        throw new Error("application_locked");
      if(query.mode==="image" && !privatePhoto)
        throw new Error("vision_query_one_image");
      const found=await searchLocalPhotosFromChat83(profile,
        query,query.mode==="image" ? [privatePhoto!] : [],signal);
      if (signal.aborted || !localMemorySessionUnlocked() || disposed())
        throw new Error("application_locked");
      return found;
    },
    read: (id, version, offset, budget) => checkedRead(()=>readApprovedNote(profile,id,version,offset,budget,undefined,prompt)),
    readObservations: (id,version,offset,budget) => catalogRead(async db=>{
      await catalog.observe(db,{eventsOf:id});
      return readApprovedObservations(new SqliteMemoryRepository(db),id,version,prompt,offset,budget);
    }),
    readVersions: (id,version,budget) => catalogRead(db=>
      readApprovedVersions(new SqliteMemoryRepository(db),id,version,prompt,budget)),
    searchSources: (query, limit, offset) => checkedRead(()=>searchLocalApprovedSourceSegments(profile,query,limit,offset)),
    listSources: (id, version, limit) => checkedRead(()=>listLocalApprovedSourceSegments(profile,id,version,limit)),
    readSource: (id, version, attachmentId, extractionId, segmentId, offset, budget) =>
      checkedRead(()=>readLocalApprovedSourceSegment(profile,id,version,attachmentId,extractionId,segmentId,offset,budget)),
    list: (filters,previous) => catalogRead(db=>listAllowedNotes(db,filters,previous,catalog)),
    count: filters => catalogRead(db=>countAllowedNotes(db,filters,catalog)),
    verifyCatalog: ()=>catalog.active() ? catalogRead(catalog.verify).catch(()=>{
      throw new Error("Не удалось подтвердить состав записей. Результат может быть неполным. Повторите запрос.");
    }) : undefined,
    // One approved standard-note catalogue, no separate search index or
    // write path. Stop, AppLock, and active profile switches fail closed.
    findDuplicates: async (kind,limit) => {
      if(signal.aborted || disposed() || !localMemorySessionUnlocked() ||
         !getWritableConversation())throw new Error("application_locked");
      const page=await withLocalMemoryDatabase(profile,db=>
        findAllowedDuplicateCandidates(db,kind,limit));
      if(signal.aborted || disposed() || !localMemorySessionUnlocked() ||
         !getWritableConversation())throw new Error("application_locked");
      return page;
    },
    selectArticles: (intent,cursor)=>checkedRead(()=>selectSavedAiArticles(profile,intent,undefined,cursor,catalog)),
    notify: text => {
      trace("turn.notice", { chars: text.length }, { notice: text });
      const c = getConversation();
      if (c && !signal.aborted) update( { rows: [...c.rows, { id: Crypto.randomUUID(), role: "info", text }] }, true);
    },
    status: progress => { stage = progress; trace("turn.stage", { stage: progress }); if (!signal.aborted) update( { progress, progressSince: Date.now() }); },
    // Example: "Запрос к LLM (1/5): подключаюсь к api.openai.com…" — step and network stage; denominator follows saved profile limit.
    phase: phase => {
      trace("turn.network_phase", { phase });
      if (signal.aborted) return;
      const detail = phase === "connecting" ? "подключаюсь к " + host + "…" : phase === "waiting" ? "модель думает…" : "пишет ответ…";
      update( { progress: stage ? stage + ": " + detail : detail[0].toUpperCase() + detail.slice(1), progressSince: Date.now() });
    },
    propose: (note,numbers) => {
      trace("memory.proposal", { titleChars: note.title.length, bodyChars: note.body.length }, { title: note.title, body: note.body });
      const c = getConversation();
      if (c && !signal.aborted) {
        const draftId = Crypto.randomUUID();
        if (localPhotos.length && !transferAvailable()) throw new Error("photo_grant_expired");
        const selected=selectedPhotos(localPhotos,numbers);
        const photos=selected.length ? input.bindPhotos(draftId,selected) : undefined;
        if (selected.length && !photos) throw new Error("photo_already_in_draft");
        update({drafts:[...c.drafts, { ...note, id:draftId, ...(photos ? {photos} : {}),
          ...(attachments.length ? {textSource:true as const} : {}) }]}, true);
        return draftId;
      }
      throw new Error("conversation_unavailable");
    },
  };

}

export type AgentSendIntent = {
  prompt: string;
  inboxApprovalRowId?: string;
  articleRowId?: string;
  conversationId: string;
  preserveDraft: true;
};

export type DraftInputs = {
  current: LiveConversation;
  settings: AgentOptions["settings"];
  documentApprovalKey?: string;
  intent?: AgentSendIntent;
  report: (patch: { notice?: string; error?: string }) => void;
};

/** Preflight is pure apart from its existing UI notice callback.
 * Reject before consuming a draft or persisting a user turn. */
export function prepareAgentDraft(input: DraftInputs) {
  const { current, settings, documentApprovalKey, intent, report } = input;
    const prompt = intent?.prompt ?? current.question.trim();
    let draftFiles: ChatAttachment[];
    try {
      draftFiles = checkedChatAttachments(intent?.preserveDraft ? [] : current.attachments);
    } catch (e) { report({error:(e as Error).message}); return; }
    // A caption, the model's capabilities and previous grants never authorize pixels.
    const localPhotos = draftFiles.filter(file => file.kind === "image");
    const textFiles = draftFiles.filter(file => file.kind === "text");
    let documentPlan;
    try { documentPlan = planDocumentSynthesis(draftFiles,settings.model); }
    catch(e) { report({error:String((e as Error).message)}); return; }
    if(documentPlan && documentApprovalKey!==documentPlan.approvalKey) {
      report({notice:"Для отправки большого документа подтвердите объём и вызовы ИИ в окне отправки."});
      return;
    }
    if (prompt.length > MAX_USER_PROMPT_CHARS) {
      report({ error: "Сообщение длиннее 100 000 символов. Разделите его на части: текст не отправлен и не обрезан." });
      return;
    }

  return { prompt, draftFiles, localPhotos, textFiles, documentPlan };
}

/** The history and task state still derive solely from the encrypted active
 * conversation. Private photo attachments never enter a cloud model payload. */
export function prepareTurnHistory(
  current: LiveConversation,
  prompt: string,
  checkPriorReplies=false,
) {
    const restricted = currentChatOnly(prompt);
    const previousSources = restricted ? [] : [...current.rows].reverse().filter(r => r.role === "assistant" && !r.inboxTriageResult && !r.historySources && !r.noteSources && !r.memory?.length && r.sources?.length).slice(0, 3).flatMap(r => r.sources!).slice(0, 15);
    const recent = current.rows.filter(r =>
      r.role !== "info" && (!r.historySources || (checkPriorReplies && !restricted &&
        r.role==="assistant" && !r.inboxTriageResult && !r.incompleteHistorySources && r.historySources.length>0)) &&
      !(r.role==="assistant" && r.memory?.some(m=>!m.photo) && !r.noteSources) &&
      (!restricted || r.role==="user" || plainHistoryMessage(r))).slice(-8);
    const previousHistory = recent
      .filter(r=>[...(r.noteSources??[]),...(r.historySources??[])].every(n=>
        !n.originRowId || recent.some(o=>o.id===n.originRowId)))
      .map(r => {
        const role = r.role as "user" | "assistant";
        if (r.inboxTriageResult) return {role, content:"[Приватный разбор «Входящих» скрыт из истории для модели]"};
        // Legacy encrypted rows keep their images for the owner. A new turn
        // never inherits permission, even on the same vision-capable endpoint.
        const attachments = restricted ? undefined : r.attachments?.filter(f => f.kind === "text");
        const hadPhotos = r.photoCount || r.attachments?.some(f => f.kind === "image");
        const content = hadPhotos ? visibleMessageText(r) + "\n[Изображения из этого старого сообщения не переданы.]" : r.text;
        const noteSources=r.noteSources?.map(n=>({...n,originRowId:n.originRowId ?? r.id}));
        // Only the actual latest answer may supply an order. If authorization
        // later removes this row there is no fallback to another list.
        const report=!restricted && r===current.rows.at(-1) && role==="assistant" &&
          noteSources?.length && content.length<=6000 ? r.articleReadReport:undefined;
        return { role, content, ...(r.sentAt ? {sentAt:r.sentAt} : {}), ...(report?{articleReadReport:report}:{}),
          ...(r.historySources ? {historyReply:{rowId:r.id,sources:r.historySources}} : {}),
          ...(noteSources ? {noteSources} : {}), ...(attachments?.length ? {attachments} : {}) };
      });
    const history = historyWithoutLargeDocuments(previousHistory);
    const previousTaskState = current.taskState;
    const taskState = { ...beginTask(previousTaskState, prompt), webPreference: webPreference({ prompt, history, taskState: previousTaskState }) };

  return { previousSources, history, taskState };
}

/** Builds the original pre-network snapshot, including the one user bubble.
 * The caller remains the only SQLCipher conversation writer. */
export function pendingTurnPatch(input: {
  taskState: NonNullable<AgentOptions["taskState"]>;
  prompt: string;
  intent?: AgentSendIntent;
  rerun: boolean;
  textFiles: ChatAttachment[];
  fileCount: number;
}) {
  const { taskState, prompt, intent, rerun, textFiles, fileCount } = input;
  const photoCount = fileCount - textFiles.length;
  const updatedAt = new Date().toISOString();
  const preserve = rerun || intent?.preserveDraft;
  const row = rerun ? undefined : {
    id:Crypto.randomUUID(),role:"user" as const,text:prompt,sentAt:updatedAt,
    ...(photoCount ? {photoCount} : {}), ...(textFiles.length ? {attachments:textFiles} : {}),
  };
  // Apply the same row to the durable snapshot and to the then-current UI.
  // Concurrent edits and decisions about other drafts must survive the write.
  return (current:LiveConversation):Partial<LiveConversation> => ({
    taskState:mergeTaskReceipts(taskState,current.taskState), turnPhotos:undefined, accepting:undefined,
    question:current.accepting==="edited" || preserve ? current.question : "",
    attachments:preserve ? current.attachments : [],
    busy:true, progress:"Готовлю ответ…", updatedAt,
    title:current.rows.length ? current.title : prompt.slice(0,60) ||
      (fileCount>1 ? "Вложения" : photoCount ? "Фото" : "Файл"),
    // Supersede only the retried error, after the new request is durable.
    rows:row ? [...current.rows,row] : (current.rows.at(-1)?.error || current.rows.at(-1)?.photoAction) ? current.rows.slice(0,-1) : current.rows,
  });
}

/** Prefer the explicit cursor pinned to the clicked article page; never
 * resurrect an exhausted selection from an older page. */
export function articleTurnContext(current: LiveConversation, articleRowId?: string) {
  const pages=[...current.rows].reverse().filter(row=>row.role==="assistant" && row.articlePage && !row.articlePage.readOnly);
  const pinned=articleRowId ? pages.find(row=>row.id===articleRowId && row.articlePage?.nextCursor) : undefined;
  const latest=pinned ?? pages[0];
  // Never replay protected filters implicitly or fall back to an older cursor.
  const page=latest?.articlePage;
  const order=page && (pinned || !latest.historySources) ? articleOrder(current,latest) : undefined;
  const extended=pages.some(r=>r.articlePage?.previous?.rowId===latest?.id);
  const allowed=(pinned || !latest?.historySources) && !extended && !page?.partialOrder &&
    (!page?.previous && !page?.selected?.length || order);
  const continuation=allowed && page?.nextCursor ? page : undefined;
  return {
    articleSelection:order ? order.first : undefined,
    articleContinuation:continuation,
    articleAnchor:continuation && order && !latest.historySources ?
      {conversationId:current.id,rowId:latest.id,prefix:order.prefix}:undefined,
    pinned,
  };
}

/** Identical H-SAVE1b workflow over the same serialized chat writer.
 * The store injects its live request map and AppLock session; nothing in this
 * module owns an independent queue, database or cancellation controller. */
export async function summarizeWithAgentHost(input: {
  conversationId: string;
  settings: AgentOptions["settings"];
  scope: DialogueSummaryScope;
  approvalKey: string;
  profile: string;
  ready: () => boolean;
  disposed: () => boolean;
  requestExists: (id: string) => boolean;
  beginRequest: (id: string, aborter: AbortController) => void;
  endRequest: (id: string) => void;
  sessionSignal: AbortSignal;
  getConversation: (id: string) => LiveConversation | undefined;
  update: (id: string, patch: Partial<LiveConversation>) => LiveConversation | undefined;
  persist: (conversation: LiveConversation) => Promise<void>;
  publishError: (error: string) => void;
  runner: typeof runDirectAgent;
}): Promise<{conversationId:string;rowId:string}> {
  const {
    conversationId, settings, scope, approvalKey, profile, ready, disposed,
    requestExists, beginRequest, endRequest, sessionSignal, getConversation,
    update, persist, publishError, runner,
  } = input;
    const current=getConversation(conversationId);
    if (!ready() || disposed() || !current || current.busy || current.deleting ||
        requestExists(conversationId))
      throw new Error("Диалог занят или недоступен. Дождитесь завершения ответа.");
    const plan=planDialogueSummary(current,scope,settings.model,settings.provider);
    if (plan.approvalKey!==approvalKey)
      throw new Error("После подтверждения переписка или модель изменились. Подтвердите диапазон заново.");
    const maxRequests=await loadModelCallLimit(profile);
    if (plan.calls>maxRequests)
      throw new Error("Нужно "+plan.calls+" обращений к модели, разрешено "+maxRequests+". Ничего не отправлено.");
    const latest=getConversation(conversationId);
    if (!latest || latest.busy || latest.deleting || requestExists(conversationId) ||
        planDialogueSummary(latest,scope,settings.model,settings.provider).approvalKey!==approvalKey)
      throw new Error("Диалог изменился до начала обработки. Повторите подтверждение.");
    const aborter=new AbortController();
    beginRequest(conversationId,aborter);
    // Unlike ordinary visible chat responses, an optional paid whole-history
    // export stops as soon as AppLock closes; never continue shipping text.
    const offSession=onLocalMemorySessionChange(unlocked=>{if(!unlocked)aborter.abort();});
    update(conversationId,{busy:true,progress:"Готовлю итог диалога…",progressSince:Date.now()});
    try {
      await waitForApplicationSession(sessionSignal);
      if(disposed() || aborter.signal.aborted)throw new Error("Создание итога отменено.");
      const result=await runDialogueSummary({
        settings, prompt:"Составить итог переписки",history:[],maxRequests,
        signal:aborter.signal, lookup:async()=>[],propose:()=>undefined,
        status:progress=>{if(!aborter.signal.aborted)update(conversationId,{progress,progressSince:Date.now()});},
      },plan,runner);
      if(disposed() || aborter.signal.aborted)throw new Error("Создание итога отменено.");
      const beforeSave=getConversation(conversationId);
      if(!beforeSave || beforeSave.deleting ||
          planDialogueSummary(beforeSave,scope,settings.model,settings.provider).approvalKey!==approvalKey)
        throw new Error("История изменилась во время составления итога. Результат не сохранён.");
      const rowId=Crypto.randomUUID();
      const createdAt=new Date().toISOString();
      const rows=[...beforeSave.rows,{id:rowId,role:"assistant" as const,text:result.body,sentAt:createdAt,
        dialogueSummary:{scope:plan.scope,includedRows:plan.includedRows,totalRows:plan.totalRows,
          omittedAttachments:plan.omittedAttachments,sourceChars:plan.source.length,
          parts:plan.parts.length,firstRowId:plan.firstRowId,lastRowId:plan.lastRowId,
          model:settings.model,provider:settings.provider,createdAt}}];
      // Durability before navigating to a note. Do not create a new writer.
      await persist({...beforeSave,rows,updatedAt:createdAt});
      if(disposed() || aborter.signal.aborted)throw new Error("Обработка остановлена. Проверьте историю диалога.");
      update(conversationId,{rows,updatedAt:createdAt});
      return {conversationId,rowId};
    } catch(e) {
      if(!disposed())publishError((e as Error)?.message||"Не удалось составить итог диалога.");
      throw e;
    } finally {
      offSession();
      endRequest(conversationId);
      const final=update(conversationId,{busy:false,progress:"",progressSince:undefined});
      if(final)await persist(final).catch(()=>{});
    }
}

/** Unchanged blank-conversation and persisted-snapshot adapters.
 * Live-only fields never become SQLCipher/backup schema fields. */
export const newConversation = (): LiveConversation => {
  const timestamp = new Date().toISOString();
  return { id: Crypto.randomUUID(), title: "Новый диалог", createdAt: timestamp, updatedAt: timestamp,
    rows: [], drafts: [], question: "", busy: false, progress: "" };
};
export const saved = ({ busy, accepting, progress, progressSince, streamText, savingDraft, draftError, movingRowId, deleting, turnPhotos, setup, ...conversation }: LiveConversation): SavedConversation =>
  ({ ...conversation, interrupted: busy && !accepting,
    rows:conversation.rows.map(expireCorrection) });


/** Preserve the 60ms streaming throttle and Stop's final partial text.
 * No timer is created unless the real agent pushes a token. */
export function agentTextStream(signal: AbortSignal, update: (text: string) => void) {
  let latest = "";
  let paint: ReturnType<typeof setTimeout> | null = null;
  const onText = (text: string) => {
    latest = text;
    if (paint || signal.aborted) return;
    paint = setTimeout(() => { paint = null; if (!signal.aborted) update(latest); }, 60);
  };
  return {
    onText,
    getLatest: () => latest,
    cancel: () => { if (paint) clearTimeout(paint); },
  };
}
