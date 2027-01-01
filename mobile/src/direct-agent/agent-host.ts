/** ARCH-6a: per-turn bridge from the chat controller to the existing agent.
 * No new reader, writer, memory index or authorization path: each callback
 * retains the same SQLCipher/AppLock checks and error contract as chat-store.
 */
import * as Crypto from "expo-crypto";
import { mergeTaskReceipts } from "./task-state";
import { runDirectAgent } from "./engine";
import { localMemorySessionUnlocked, withLocalMemoryDatabase, waitForApplicationSession, onLocalMemorySessionChange } from "../local-memory/storage";
import { savedPhotoCounts } from "../media/saved-photos";
import { searchApprovedNotes, readApprovedNote, readApprovedVersions, verifyNoteSources, currentNoteSources } from "./memory";
import { searchLocalApprovedSourceSegments, listLocalApprovedSourceSegments, readLocalApprovedSourceSegment } from "../local-memory/source-retrieval";
import { withUnlockedTransaction } from "../local-memory/transaction";
import { createCatalogGuard, listAllowedNotes, countAllowedNotes, findAllowedDuplicateCandidates } from "../local-memory/agent-catalog";
import { SqliteMemoryRepository } from "../local-memory/repository";
import { inspectCorrection, expireCorrection } from "./note-correction";
import { previewNoteFile } from "./save-file";
import { previewExport } from "./knowledge-export";
import { previewMove } from "./move-proposal";
import { expireCalendarCards, previewCalendarChange } from "./calendar-change";
import { calendarsClosed, type CalendarSource } from "../calendar/access";
import { readCalendarPage } from "../calendar/phone-calendar";
import { previewSectionAction } from "./section-actions";
import { searchLocalPhotosFromChat83 } from "../media/vision-chat-search";
import type { ChatAttachment } from "./chat-attachments";
import type { ChatDraft, ChatNoteSource, HistorySource, SavedConversation } from "./conversations";
import { addNoteSource, historyLinks } from "./history-sources";
import type { LiveConversation } from "./chat-store";
import { checkedChatAttachments } from "./chat-attachments";
import { historyWithoutLargeDocuments, planDocumentSynthesis } from "./document-synthesis";
import { planDialogueSummary, runDialogueSummary, type DialogueSummaryScope } from "./dialogue-summary";
import { loadModelCallLimit } from "./agent-preferences";
import { beginTask } from "./task-state";
import { answerNotes, basisLost, dialogueWindow, visibleMessageText } from "./dialogue";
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
  transferAvailable: NonNullable<AgentOptions["transferAvailable"]>;
  history: AgentOptions["history"];
  previousSources: string[];
  /** Access and the system permission were confirmed for this turn. */
  calendarReady?: boolean;
  taskState: NonNullable<AgentOptions["taskState"]>;
  localPhotos: ChatAttachment[];
  draftPhotos: (draftId:string) => ChatAttachment[];
  bindPhotos: (draftId:string, photos:ChatAttachment[]) => ChatDraft["photos"];
  requestPhotoAccess?: AgentOptions["requestPhotoAccess"];
  requestSavedPhotos?: AgentOptions["requestSavedPhotos"];
  openPhotoForSearch?: AgentOptions["openPhotoForSearch"];
  disk?: AgentOptions["disk"];
  messageFiles?: Omit<NonNullable<AgentOptions["saveFile"]>,"note">;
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
    history, previousSources, taskState, localPhotos, signal, onText, trace, host, disposed,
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
  let stage = "";
  const numbersOf=(draftId:string)=>input.draftPhotos(draftId).map(f=>localPhotos.findIndex(p=>p.id===f.id)+1);
  return { settings,
    confirmWeb: input.confirmWeb, ...(inboxTriage || {}), maxRequests, prompt, attachments, transferAvailable,
    history, previousSources, taskState, pendingNotes: current.drafts.flatMap(d => {
      const photoNumbers=numbersOf(d.id);
      return d.historyAnswerId!==undefined || photoNumbers.length!==(d.photos?.count ?? 0) || photoNumbers.includes(0)
        ? [] : [{...d,photoNumbers}];
    }),
    draftedPhotos: [...current.drafts.map(d=>d.id),
      ...current.rows.flatMap(r=>r.correctionProposals?.flatMap(p=>p.files?.key ?? []) ?? [])].flatMap(numbersOf).filter(Boolean),
    localPhotoCount: localPhotos.length, requestPhotoAccess: input.requestPhotoAccess,
    requestSavedPhotos: input.requestSavedPhotos, openPhotoForSearch: input.openPhotoForSearch, disk: input.disk,
    onTaskState: next => {
      const active = getConversation();
      if (active && !signal.aborted) update( { taskState: mergeTaskReceipts(next, active.taskState) }, true);
    }, signal: signal, onText, context:current.context,
    contextClassificationEnabled: maxRequests >= 2,
    diagnostic: trace,
    lookup: query => checkedRead(async()=>{
      const notes=await searchApprovedNotes(profile, query);
      if (!input.requestSavedPhotos || !notes.length) return notes;
      // Losing the photo hint must not lose the notes. checkedRead rechecks the session.
      const counts=await savedPhotoCounts(profile,[...new Set(notes.map(n=>n.id))]).catch(()=>new Map<string,number>());
      return notes.map(n=>counts.has(n.id) ? {...n,photos:counts.get(n.id)} : n);
    }),
    verifyNotes: refs=>checkedRead(()=>verifyNoteSources(profile,refs)),
    currentNotes: refs=>checkedRead(()=>currentNoteSources(profile,refs)),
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
    previewExport: request=>catalogRead(tx=>previewExport(tx,request)),
    ...(input.messageFiles ? {saveFile:{...input.messageFiles,note:(id,version,attachmentId)=>catalogRead(tx=>previewNoteFile(tx,{id,version},attachmentId))}} : {}),
    ...(input.calendarReady ? {calendar:{
      list:(period,offset,limit)=>checkedRead(()=>readCalendarPage(profile,period,offset,limit)),
      preview:request=>checkedRead(()=>previewCalendarChange(profile,request)),
    }} : {}),
    calendarsClosed: sources=>!input.calendarReady || calendarsClosed(profile,sources),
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
      const {photo=1,...search}=query;
      const sample=query.mode==="image" ? localPhotos[photo-1] : undefined;
      if(query.mode==="image" && !sample)
        throw new Error("vision_query_one_image");
      const found=await searchLocalPhotosFromChat83(profile,
        search,sample ? [sample] : [],signal);
      if (signal.aborted || !localMemorySessionUnlocked() || disposed())
        throw new Error("application_locked");
      return found;
    },
    read: (id, version, offset, budget) => checkedRead(()=>readApprovedNote(profile,id,version,offset,budget)),
    readVersions: (id,version,budget) => catalogRead(db=>
      readApprovedVersions(new SqliteMemoryRepository(db),id,version,budget)),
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
    propose: (note,numbers,files) => {
      trace("memory.proposal", { titleChars: note.title.length, bodyChars: note.body.length }, { title: note.title, body: note.body });
      const c = getConversation();
      if (c && !signal.aborted) {
        const draftId = Crypto.randomUUID();
        const selected=selectedPhotos(localPhotos,numbers);
        if (selected.length && !transferAvailable("photo")) throw new Error("photo_grant_expired");
        const photos=selected.length ? input.bindPhotos(draftId,selected) : undefined;
        if (selected.length && !photos) throw new Error("photo_already_in_draft");
        if (files?.length) input.disk!.bind(draftId,files);
        update({drafts:[...c.drafts, { ...note, id:draftId, ...(photos ? {photos} : {}),
          ...(attachments.length || files?.length ? {textSource:true as const} : {}) }]}, true);
        return draftId;
      }
      throw new Error("conversation_unavailable");
    },
  };

}

export type AgentSendIntent = {
  prompt: string;
  inboxApprovalRowId?: string;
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
) {
    const previousSources = [...current.rows].reverse().filter(r => r.role === "assistant" && r.sources?.length).slice(0, 3).flatMap(r => r.sources!).slice(0, 15);
    const messages = current.rows.filter(r => r.role !== "info");
    const recent = dialogueWindow(messages);
    const previousHistory = recent.map(r => {
        const role = r.role as "user" | "assistant";
        if (r.inboxTriageResult) return {role, rowId:r.id, ownerTextChars:0, content:"[Приватный разбор «Входящих» скрыт из истории для модели]"};
        // Legacy encrypted rows keep their images for the owner. A new turn
        // never inherits permission, even on the same vision-capable endpoint.
        const attachments = r.attachments?.filter(f => f.kind === "text");
        const hadPhotos = r.photoCount || r.attachments?.some(f => f.kind === "image");
        const refs=role==="assistant" ? answerNotes(r,r.noteSources,false) : [];
        const lost=basisLost(r,refs,!!r.historySources?.length && !r.incompleteHistorySources);
        const content = (hadPhotos ? visibleMessageText(r) + "\n[Изображения из этого старого сообщения не переданы.]" : r.text)+
          (lost ? "\n[Основание этого ответа не сохранилось. Важное сверь с памятью.]" : "");
        const noteSources=refs.length ? refs.map(n=>({...n,originRowId:n.originRowId ?? r.id})) : undefined;
        // Only the actual latest answer may supply an order. If authorization
        // later removes this row there is no fallback to another list.
        const report=r===current.rows.at(-1) && role==="assistant" &&
          noteSources?.length && content.length<=6000 ? r.articleReadReport:undefined;
        return { role, rowId:r.id, content, ...(role==="user" ? {ownerTextChars:content.startsWith(r.text) ? r.text.length : 0} : {}),
          ...(r.sentAt ? {sentAt:r.sentAt} : {}), ...(report?{articleReadReport:report}:{}),
          ...(r.listing ? {listing:r.listing} : {}),
          ...(r.historySources?.length ? {historyReply:{rowId:r.id,sources:r.historySources}} : {}),
          ...(noteSources ? {noteSources} : {}),
          ...(r.calendarSources ? {calendarSources:r.calendarSources.map(s=>({...s,originRowId:s.originRowId ?? r.id}))} : {}), ...(attachments?.length ? {attachments} : {}) };
      });
    const history = historyWithoutLargeDocuments(previousHistory);
    const previousTaskState = current.taskState;
    const taskState = beginTask(previousTaskState, prompt);

  return { previousSources, history, taskState, earlierMessages:messages.length-recent.length };
}

/** Builds the original pre-network snapshot, including the one user bubble.
 * The caller remains the only SQLCipher conversation writer. */
export function pendingTurnPatch(input: {
  taskState: NonNullable<AgentOptions["taskState"]>;
  prompt: string;
  intent?: AgentSendIntent;
  rerun: boolean;
  textFiles: ChatAttachment[];
  /** Photos attached to this very message. */
  photos: ChatAttachment[];
  /** Small pictures of the same photos, the only ones the chat keeps. */
  thumbnails?: ChatAttachment[];
}) {
  const { taskState, prompt, intent, rerun, textFiles, photos, thumbnails=[] } = input;
  const shown = [...thumbnails, ...textFiles];
  const photoCount = photos.length;
  const updatedAt = new Date().toISOString();
  const preserve = rerun || intent?.preserveDraft;
  const row = rerun ? undefined : {
    id:Crypto.randomUUID(),role:"user" as const,text:prompt,sentAt:updatedAt,
    ...(photoCount ? {photoCount} : {}), ...(shown.length ? {attachments:shown} : {}),
  };
  // Apply the same row to the durable snapshot and to the then-current UI.
  // Concurrent edits and decisions about other drafts must survive the write.
  return (current:LiveConversation):Partial<LiveConversation> => ({
    taskState:mergeTaskReceipts(taskState,current.taskState), accepting:undefined, ...(photoCount ? {turnPhotos:{files:photos}} : {}),
    question:current.accepting==="edited" || preserve ? current.question : "",
    attachments:preserve ? current.attachments : [],
    busy:true, progress:"Готовлю ответ…", updatedAt,
    title:current.rows.length ? current.title : prompt.slice(0,60) ||
      (photoCount+textFiles.length>1 ? "Вложения" : photoCount ? "Фото" : "Файл"),
    // Supersede only the retried error, after the new request is durable.
    rows:row ? [...current.rows,row] : (current.rows.at(-1)?.error || current.rows.at(-1)?.photoAction) ? current.rows.slice(0,-1) : current.rows,
  });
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
    const answers=latest.rows.filter(row=>row.role==="assistant" && plan.rowIds.includes(row.id))
      .map(row=>({row,notes:answerNotes(row,row.noteSources,true),links:row.historySources??[]}));
    /** The basis of the summary as it is now, and the answers it must not include. */
    const openBasis=async()=>{
      const closed=new Set<string>(), calendars=new Set<string>();
      const noteSources:ChatNoteSource[]=[], historySources:HistorySource[]=[];
      const notes=answers.flatMap(answer=>answer.notes);
      const now=notes.length ? await currentNoteSources(profile,notes) : [];
      let at=0;
      for (const {row,notes,links} of answers) {
        const own=now.slice(at,at+=notes.length);
        if (own.some(note=>!note) || (row.calendarSources && calendarsClosed(profile,row.calendarSources)) || links.some(({conversationId:id})=>{
          const chat=getConversation(id);
          return !settings.allowHistory || !chat || chat.deleting || chat.excludeFromHistory;
        })) { closed.add(row.id); continue; }
        row.calendarSources?.forEach(({id})=>calendars.add(id));
        own.forEach(note=>addNoteSource(noteSources,{...note!.source,originRowId:undefined}));
        historySources.push(...links.map(({originRowId:_origin,...link})=>link));
      }
      return {closed,calendarSources:[...calendars].map((id):CalendarSource=>({id})),noteSources,historySources:historyLinks(historySources)};
    };
    const aborter=new AbortController();
    beginRequest(conversationId,aborter);
    // Unlike ordinary visible chat responses, an optional paid whole-history
    // export stops as soon as AppLock closes; never continue shipping text.
    const offSession=onLocalMemorySessionChange(unlocked=>{if(!unlocked)aborter.abort();});
    update(conversationId,{busy:true,progress:"Готовлю итог диалога…",progressSince:Date.now()});
    try {
      await waitForApplicationSession(sessionSignal);
      if(disposed() || aborter.signal.aborted)throw new Error("Создание итога отменено.");
      const basis=await openBasis();
      const open=basis.closed.size ? planDialogueSummary({...latest,rows:latest.rows.map(row=>basis.closed.has(row.id)
        ? {...row,text:"[Ответ скрыт: запись или беседа, на которой он основан, закрыта или удалена.]"} : row)},scope,settings.model,settings.provider) : plan;
      const result=await runDialogueSummary({
        settings, prompt:"Составить итог переписки",history:[],maxRequests,
        signal:aborter.signal, lookup:async()=>[],propose:()=>undefined,
        status:progress=>{if(!aborter.signal.aborted)update(conversationId,{progress,progressSince:Date.now()});},
      },open,runner);
      const after=await openBasis();
      if([...after.closed].some(id=>!basis.closed.has(id)))
        throw new Error("Во время составления итога доступ к одной из записей закрылся. Результат не сохранён.");
      if(disposed() || aborter.signal.aborted)throw new Error("Создание итога отменено.");
      const beforeSave=getConversation(conversationId);
      if(!beforeSave || beforeSave.deleting ||
          planDialogueSummary(beforeSave,scope,settings.model,settings.provider).approvalKey!==approvalKey)
        throw new Error("История изменилась во время составления итога. Результат не сохранён.");
      const rowId=Crypto.randomUUID();
      const createdAt=new Date().toISOString();
      const rows=[...beforeSave.rows,{id:rowId,role:"assistant" as const,text:result.body,sentAt:createdAt,
        ...(after.calendarSources.length ? {calendarSources:after.calendarSources} : {}),
        ...(after.noteSources.length ? {noteSources:after.noteSources} : {}),
        ...(after.historySources.length ? {historySources:after.historySources,historyCitations:[]} : {}),
        dialogueSummary:{scope:plan.scope,includedRows:plan.includedRows,totalRows:plan.totalRows,
          omittedAttachments:plan.omittedAttachments,sourceChars:open.source.length,
          parts:open.parts.length,firstRowId:plan.firstRowId,lastRowId:plan.lastRowId,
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
export const saved = ({ busy, accepting, progress, progressSince, streamText, savingDraft, draftError, movingRowId, deleting, turnPhotos, setup, webSent, ...conversation }: LiveConversation): SavedConversation =>
  ({ ...conversation, interrupted: busy && !accepting,
    rows:conversation.rows.map(row=>expireCalendarCards(expireCorrection(row))) });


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
