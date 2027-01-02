import type { PickedOriginal } from "../media/pickChatAttachments";
import { MAX_MODEL_CALL_LIMIT } from "./limits";
import { historyForTurn } from "./history-search";
import { visibleMessageText } from "./dialogue";
import { prepareAssistantReplyNote, type ChatReplyLocator } from "./chat-response-note";
import { checkedChatAttachments, MAX_CONVERSATION_FILE_BYTES, type ChatAttachment } from "./chat-attachments";

import * as Crypto from "expo-crypto";
import { mergeTaskReceipts, recordEvidence } from "./task-state";

import { runDirectAgent, type WebRequest } from "./engine";
import { runDocumentSynthesis } from "./document-synthesis";
import type { DialogueSummaryScope } from "./dialogue-summary";
import { diagnosticTrace, redactDiagnostic } from "./diagnostics";
import { historyEvidence } from "./diagnostic-evidence";
import { MAX_USER_PROMPT_CHARS } from "./limits";
import { loadModelCallLimit } from "./agent-preferences";
import type { CalendarReceipt, CalendarUndoReview } from "./calendar-change";
import { CalendarWriteError, calendarReady } from "../calendar/phone-calendar";
import { loadTransferPrompts, needsTransferPrompt, type TransferKind } from "./transfer-prompts";
import { hostOf } from "./net";
import { savedPhotos } from "../media/saved-photos";
import { photoForWebSearch, photoThumbnail } from "../media/photo-copy";
import { ChatNotePhotos, photoNoteBody, type NoteDocument } from "../media/chat-note-photos";
import type { CameraPhotoDraft83 } from "../media/vision-chat-camera";
import { MAX_NOTE_BODY_CHARS, validDate } from "./fact-tool";
import { saveApprovedNote, verifyNoteSources } from "./memory";
import { memoryErrorMessage } from "../local-memory/errors";

import { conversationRepository } from "./conversations";
import type { ChatDraft, ConversationRepository, SavedConversation, HistorySource } from "./conversations";
import type { DirectAgentSettings } from "./settings";
import { waitForApplicationSession, onLocalMemorySessionChange, localMemorySessionUnlocked } from "../local-memory/storage";
import { InboxTriageChatAccess } from "./inbox-triage-chat";

import { rowProposal, rowProposals, rowReceipt, rowReceipts, targetsInbox } from "./proposals";
import { splitNoteText } from "../local-memory/note-text";
import { draftNamesShown, draftNote, draftText } from "./draft-text";
import { loadProfileTexts } from "../local-memory/profile-texts";
import { expireCorrection, uncorrectedSources, type CorrectionProposal } from "./note-correction";
import { type AgentSendIntent, buildAgentOptions, selectedPhotos, prepareAgentDraft, prepareTurnHistory, pendingTurnPatch, summarizeWithAgentHost, newConversation, saved, agentTextStream } from "./agent-host";
import type { PrivateCopy, SaveFileProposal } from "./save-file";
import type { SavePlace } from "../media/save-file";
import { inspectDisk } from "../yandex-disk/account";
import { listDisk, type DiskOriginal } from "../yandex-disk/api";
import { diskFileFormat, diskFileReadable, readDiskFile, diskNoteDocument } from "../yandex-disk/read";
import { assistantRowFromResult, interruptedAssistantPatch } from "./agent-result";

/** `streamText` is the answer as it arrives; it is never persisted. */
/** `progressSince` is when the current stage began, for the elapsed timer. */
export type LiveConversation = SavedConversation & {
  setup?:{rowId:string;feature:import("./tools/setup").SetupDestination};
  /** The latest photos of this chat, in memory only. They serve later messages until
   * replaced, saved into a note, removed by the owner, or the session locks. */
  turnPhotos?: {files:ChatAttachment[]};
  /** What this turn sent to web search without asking. Shown, never persisted. */
  webSent?: WebRequest[];
  /** Composer ownership ends only after the user row is durably saved. */
  accepting?: "original" | "edited";
  busy: boolean; progress: string; progressSince?: number; streamText?: string; savingDraft?: string; draftError?: {id: string; message: string}; movingRowId?: string; deleting?: boolean };
/** `notice` is informational (e.g. unreadable old chats), unlike `error`. */
// Lives in the UI snapshot only. Never serialize a grant or its callback.
type TransferRequest = (WebRequest & {photo?:ChatAttachment; note?:string}) | {kind:"photos"; value:string; saved?:true} | {kind:"file"; value:string};
type TransferApproval = TransferRequest & { searchNumber?:number; decide: (allow: boolean) => void };
export type ChatSnapshot = {
  sourcePreview?: {source:HistorySource; text?:string};
  calendarReview?: CalendarUndoReview & { decide:(allow:boolean)=>void };
  transferApproval?: TransferApproval; ready: boolean; error: string; notice: string; conversations: LiveConversation[]; activeId: string | null;
  /** The last history save failed: only then is there something to save again. */
  historyUnsaved?: boolean };
/** A blank composer is not a conversation. Unsent work is user content. */
export function hasConversationContent(chat: SavedConversation): boolean {
  return Boolean(chat.rows.length || chat.drafts.length || chat.attachments?.length || chat.question.trim() || chat.context?.pinned);
}

/** Only the last failed request or recoverable photo search owns a retry. */
export function canRetryTurn(conversation: LiveConversation, rowId: string): boolean {
  const last = conversation.rows.at(-1);
  return last?.id === rowId && ((last.role === "info" && last.error === true) ||
    (last.role === "assistant" && Boolean(last.photoAction) && conversation.rows.some(row=>row.role==="user")));
}

/** Owns work independently of the navigation tree. Only an explicit Stop or
 * a profile change aborts the model; focus/blur and overlays never do. */
export class DirectChatStore {
  private snapshot: ChatSnapshot = { ready: false, error: "", notice: "", conversations: [], activeId: null };
  private skipped = 0;
  private listeners = new Set<() => void>();
  private requests = new Map<string, AbortController>();
  private transferEpoch = 0;
  private locks = 0;
  closeSource() {
    if (this.snapshot.sourcePreview) this.publish({sourcePreview:undefined});
  }
  /** A local request by the owner never grants permission to an agent. */
  private async readOriginal(currentId:string,source:HistorySource,active:()=>boolean) {
    const canRead=(profile:string,id:string,rowId?:string)=>{
      const {conversations}=this.snapshot;
      return !this.disposed && active() && localMemorySessionUnlocked() &&
        profile===this.profile && id===source.conversationId && id!==currentId &&
        (!rowId || rowId===source.rowId) &&
        conversations.some(c=>c.id===currentId && !c.deleting && c.rows.some(r=>r.historySources?.includes(source))) &&
        conversations.some(c=>c.id===id && !c.deleting && !c.excludeFromHistory && c.rows.some(r=>r.id===source.rowId));
    };
    const origin=canRead(this.profile,source.conversationId) && await this.repository.readHistorySource?.({
      currentId,conversationIds:[source.conversationId],signal:this.lifetime.signal,canRead,
    },source).catch(()=>undefined);
    return origin && origin.version===source.version && origin.role===source.role &&
      canRead(this.profile,origin.conversationId,origin.rowId) ? origin : undefined;
  }
  async openSource(source:HistorySource) {
    const currentId=this.snapshot.activeId;
    if (!currentId || this.disposed || !localMemorySessionUnlocked() || this.snapshot.transferApproval || this.snapshot.calendarReview) return;
    const preview={source};
    this.publish({sourcePreview:preview});
    const origin=await this.readOriginal(currentId,source,()=>this.snapshot.sourcePreview===preview &&
      this.snapshot.activeId===currentId);
    if (this.snapshot.sourcePreview!==preview) return;
    if (origin) {
      this.publish({sourcePreview:{source,text:origin.text}});
    } else this.publish({sourcePreview:undefined,notice:"Исходное сообщение недоступно или изменилось."});
  }
  /** Revalidate the same source links for the reply editor and note cards. */
  private async checkReplySources(locator:ChatReplyLocator, required=false, correcting=false) {
    const {conversationId,rowId}=locator;
    const find=()=>this.snapshot.conversations.find(c=>c.id===conversationId && !c.deleting)
      ?.rows.find(row=>row.id===rowId && row.role==="assistant");
    const answer=find();
    if (required && !answer?.historySources?.length && !answer?.noteSources?.length) throw new Error("Исходное сообщение недоступно.");
    if (answer?.noteSources) {
      const epoch=this.transferEpoch;
      const refs=correcting ? uncorrectedSources(answer,answer.noteSources) : answer.noteSources;
      if(!refs.length) throw new Error("Исходная запись недоступна.");
      await verifyNoteSources(this.profile,refs);
      if(epoch!==this.transferEpoch || find()!==answer || this.disposed || !localMemorySessionUnlocked())
        throw new Error("Доступ к беседе изменился.");
    }
    if (answer?.historySources) {
      const epoch=this.transferEpoch;
      const sources=answer.historySources;
      const active=()=>epoch===this.transferEpoch && find()===answer && !this.disposed && localMemorySessionUnlocked() &&
        sources.every(link=>this.snapshot.conversations.some(c=>c.id===link.conversationId && !c.deleting));
      const originals=await Promise.all(sources.map(source=>this.readOriginal(conversationId,source,active)));
      if (!active() || !originals.length || originals.some(row=>!row))
        throw new Error("Исходные сообщения изменились или недоступны. Заново запросите ответ перед сохранением.");
    }
  }
  async prepareReplyNote(locator:ChatReplyLocator) {
    await this.checkReplySources(locator);
    return prepareAssistantReplyNote(this.snapshot.conversations,locator);
  }
  dismissPrivateOverlays() {
    this.closeSource();
    this.transferEpoch++;
    this.snapshot.transferApproval?.decide(false);
    this.snapshot.calendarReview?.decide(false);
  }
  private requestCalendarReview(info:CalendarUndoReview): Promise<boolean> {
    if (this.snapshot.transferApproval || this.snapshot.calendarReview || this.disposed || !localMemorySessionUnlocked())
      return Promise.resolve(false);
    this.closeSource();
    return new Promise(resolve => {
      const decide = (allow:boolean) => {
        if (this.snapshot.calendarReview?.decide !== decide) return;
        this.publish({calendarReview:undefined});
        resolve(allow);
      };
      this.publish({calendarReview:{...info,decide}, error:""});
    });
  }
  private async requestTransferApproval(current: () => boolean, signal: AbortSignal, request: TransferRequest,searchNumber?:number) {
    if (!current() || this.snapshot.transferApproval || this.snapshot.calendarReview) return false;
    this.closeSource();
    const granted = await new Promise<boolean>(resolve => {
      const cancel = () => decide(false);
      const decide = (allow: boolean) => {
        if (this.snapshot.transferApproval?.decide !== decide) return;
        signal.removeEventListener("abort", cancel);
        this.publish({ transferApproval:undefined });
        resolve(allow);
      };
      signal.addEventListener("abort", cancel, {once:true});
      this.publish({ transferApproval:{...request, ...(searchNumber ? {searchNumber} : {}), decide} });
    });
    return granted && current();
  }
  // Session-only picker grants follow composer and draft ownership, like
  // photo handles. The SQLCipher chat snapshot contains only extracted text.
  private readonly documents=new Map<string, {chatId:string; file:NoteDocument; draftId?:string; position?:number}>();
  private readonly notePhotos = new ChatNotePhotos();
  private disposed = false;
  private initializing = false;
  private lifetime = new AbortController();
  private draftTimer?: ReturnType<typeof setTimeout>;
  private dirtyChat?: string;
  private writes: Promise<void> = Promise.resolve();
  private repository: ConversationRepository;
  private readonly inboxTriage: InboxTriageChatAccess;
  private readonly activeInboxTurns = new Set<string>();
  private readonly stopInboxSessionWatch: () => void;
  /** `afterSave` runs after an approved record is saved (index words in the background). */
  constructor(private profile: string, repository?: ConversationRepository, private runner = runDirectAgent, private afterSave?: () => void,
    private setupStatus?:(profile:string,settings:DirectAgentSettings,feature:import("./tools/setup").SetupDestination)=>
      Promise<readonly {feature:string;state:string}[]>) {
    this.repository = repository || conversationRepository(profile, count => { this.skipped = count; });
    this.inboxTriage = new InboxTriageChatAccess(profile, () => !this.disposed);
    this.stopInboxSessionWatch = typeof onLocalMemorySessionChange === "function"
      ? onLocalMemorySessionChange(unlocked => { if (!unlocked) {
          this.locks++;
          this.dismissPrivateOverlays();
          this.notePhotos.release();
          this.documents.clear();
          for (const chat of this.snapshot.conversations) {
            if(chat.rows.some(row=>row.correctionProposals?.length))
              this.update(chat.id,{rows:chat.rows.map(row=>expireCorrection(row))});
            if (chat.turnPhotos || chat.drafts.some(d=>d.photos || d.textSource)) this.update(chat.id, {turnPhotos:undefined});
          }
          this.inboxTriage.revokeAll();
          for (const id of this.activeInboxTurns) this.requests.get(id)?.abort();
        } })
      : () => {};
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<ChatSnapshot>) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
  private update(id: string, patch: Partial<LiveConversation>, persist = false): LiveConversation | undefined {
    const previous = this.snapshot.conversations.find(c => c.id === id);
    if (!previous || this.disposed) return;
    const next = { ...previous, ...patch };
    // An original waits for the owner's tap with its open card: a new note or an addition to a saved one.
    const waiting = (key:string) => next.drafts.some(d=>d.id===key) ||
      next.rows.some(row=>row.correctionProposals?.some(p=>p.files?.key===key));
    if (patch.drafts || patch.rows || patch.busy===false || "turnPhotos" in patch || "attachments" in patch)
      this.notePhotos.release(id,(photo,draftId)=>draftId
        ? waiting(draftId)
        : next.busy || [next.attachments,next.turnPhotos?.files].some(files=>
            files?.some(f=>f.id===photo.id && f.data===photo.data)));
    if (patch.drafts || patch.rows || patch.busy===false || "attachments" in patch) {
      for (const [key,handle] of this.documents) {
        if(handle.chatId!==id) continue;
        const keep=handle.draftId ? waiting(handle.draftId) :
          next.busy || [next.attachments,next.turnPhotos?.files].some(files=>files?.some(f=>f.id===key));
        if(!keep && !next.rows.some(row=>row.saveProposals?.some(p=>p.origin.kind==="message" && p.origin.key===key))) this.documents.delete(key);
      }
    }
    this.publish({ conversations: this.snapshot.conversations.map(c => c.id === id ? next : c) });
    if (persist) void this.persist(next).catch(() => {});
    return next;
  }
  private persist(conversation: LiveConversation, committed?:()=>void): Promise<void> {
    if (conversation.id === this.dirtyChat) this.clearDraftTimer();
    if (conversation.deleting) return Promise.resolve();
    // A checkpoint requested during acceptance runs in this same queue. If
    // the row has committed by then, a pre-commit draft must not overwrite it.
    const value = saved(conversation);
    const work = this.writes.catch(() => {}).then(async () => {
      await waitForApplicationSession(this.lifetime.signal);
      const live = this.snapshot.conversations.find(c=>c.id===value.id);
      if (this.disposed || !live) return;
      const snapshot=conversation.accepting && !live.accepting ? saved(live) : value;
      // Clearing the last draft must also clear a previously saved snapshot.
      if (hasConversationContent(snapshot)) await this.repository.save(snapshot);
      else await this.repository.remove(snapshot.id);
      committed?.();
    });
    this.writes = work;
    void work.catch(() => {
      this.publish({ historyUnsaved: true, error: "Не удалось сохранить историю. Диалог остаётся открыт; повторите сохранение." });
    });
    return work;
  }
  async toggleHistoryExclusion(id:string) {
    const chat=this.snapshot.conversations.find(c=>c.id===id);
    if (!chat || chat.deleting || chat.busy || !localMemorySessionUnlocked()) return;
    this.dismissPrivateOverlays();
    const next=this.update(id,{excludeFromHistory:chat.excludeFromHistory ? undefined : true});
    if (!next) return;
    try { await this.persist(next); }
    catch {
      this.update(id,{excludeFromHistory:true});
      this.publish({error:"Настройка диалога не сохранена. Доступ закрыт до перезапуска. Повторите сохранение."});
    }
  }
  async initialize() {
    this.example=undefined;
    if (this.initializing || this.disposed || this.requests.size) return;
    this.initializing = true;
    try {
      await this.writes.catch(() => {});
      await waitForApplicationSession(this.lifetime.signal);
      const records = await this.repository.load();
      const conversations: LiveConversation[] = records.filter(hasConversationContent).map(c => ({
        ...c, ...(c.taskState?.turnStatus === "running" ? { taskState: { ...c.taskState, turnStatus: "interrupted" as const } } : {}), question: c.question || "", busy: false, progress: "", interrupted: false,
        rows: c.interrupted ? [...c.rows, { id: Crypto.randomUUID(), role: "info" as const,
          ...(c.rows.at(-1)?.role==="user" ? {error:true as const} : {}),
          text: "Приложение закрылось до завершения ответа. Можно отправить вопрос повторно." }] : c.rows,
      }));
      this.publish({ ready: true, error: "", conversations, activeId: conversations[0]?.id || null,
        notice: this.skipped ? `Не удалось прочитать диалогов: ${this.skipped}. Остальные открыты; повреждённые записи сохранены без изменений.` : "" });
      for (const c of conversations.filter(c => records.find(r => r.id === c.id)?.interrupted)) await this.persist(c);
      if (!conversations.length) this.create();
    } catch {
      this.publish({ ready: false, error: "Не удалось открыть историю диалогов. Повторите загрузку." });
    } finally { this.initializing = false; }
  }
  create() {
    if (!this.snapshot.ready || this.disposed) return;
    const {conversations,activeId}=this.snapshot;
    const active=conversations.find(c=>c.id===activeId);
    if (active && (active.deleting || !hasConversationContent(active))) return;
    const blank=conversations.find(c=>!c.deleting && !c.busy && !hasConversationContent(c));
    if (blank) return this.select(blank.id);
    this.flushDraft();
    this.dismissPrivateOverlays();
    const conversation = newConversation();
    this.inboxTriage.revokeAll();
    for(const id of this.activeInboxTurns)this.requests.get(id)?.abort();
    this.publish({ conversations: [conversation, ...this.snapshot.conversations], activeId: conversation.id, error: "" });
  }
  select(id: string) {
    this.example=undefined;
    if (this.snapshot.conversations.some(c => c.id === id)) {
      if (id !== this.snapshot.activeId) {
        this.flushDraft();
        this.dismissPrivateOverlays();
        this.inboxTriage.revokeAll();
        for(const active of this.activeInboxTurns)this.requests.get(active)?.abort();
      }
      this.publish({ activeId: id, error: "" });
    }
  }
  private clearDraftTimer() {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    this.dirtyChat = undefined;
  }
  private updateDraft(id: string, patch: Partial<LiveConversation>) {
    if (!this.update(id, {...patch, updatedAt:new Date().toISOString()})) return;
    this.clearDraftTimer();
    this.dirtyChat = id;
    this.draftTimer = setTimeout(() => this.flushDraft(), 250);
  }
  flushDraft() {
    if (!this.dirtyChat) return;
    const chat = this.snapshot.conversations.find(c => c.id === this.dirtyChat);
    this.clearDraftTimer();
    if (chat && !this.disposed) void this.persist(chat).catch(() => {});
  }
  // An untouched example is view state. It is intentionally absent from both
  // ChatSnapshot and the persistable conversation (including draft timers).
  private example?:{id:string;original:string;text:string};
  exampleText(){
    const chat=this.snapshot.conversations.find(c=>c.id===this.snapshot.activeId);
    return chat && this.example?.id===chat.id && this.example.original===chat.question?this.example.text:undefined;
  }
  previewExample(id:string,original:string,text:string){
    const chat=this.snapshot.conversations.find(c=>c.id===id);
    if(this.disposed || !localMemorySessionUnlocked() || this.snapshot.activeId!==id || !chat ||
      chat.question!==original || chat.deleting || chat.busy || text.length>MAX_USER_PROMPT_CHARS)return false;
    this.example={id,original,text};
    this.publish({});
    return true;
  }
  setQuestion(question: string) {
    this.example=undefined;
    const chat = this.snapshot.conversations.find(c=>c.id===this.snapshot.activeId);
    if (chat) this.updateDraft(chat.id, {question,...(chat.accepting ? {accepting:"edited" as const} : {})});
  }
  dismissPhotos(id:string) {
    const chat = this.snapshot.conversations.find(c => c.id === id);
    if (this.snapshot.activeId === id && chat?.turnPhotos && !chat.busy) this.update(id, {turnPhotos:undefined});
  }
  private validateDraftAttachments(current: LiveConversation, files: ChatAttachment[]) {
    const checked = checkedChatAttachments(files);
    if (new Set(checked.map(file=>file.id)).size !== checked.length)
      throw new Error("Вложение уже добавлено.");
    const total = this.notePhotos.pendingBytes(current.id) + [...current.rows.flatMap(r => r.attachments || []), ...checked].reduce((sum, f) => sum + f.size, 0);
    if (total > MAX_CONVERSATION_FILE_BYTES) throw new Error("Вложения этого диалога занимают больше 24 МБ. Начните новый диалог.");
    return checked;
  }
  setAttachments(id: string, files: ChatAttachment[], camera?:CameraPhotoDraft83, originals?:PickedOriginal[]) {
    const current = this.snapshot.conversations.find(c => c.id === id);
    if (!current || current.busy || current.deleting || this.disposed) return;
    const attachments = this.validateDraftAttachments(current, files);
    if (camera) this.notePhotos.capture(id,camera);
    for(const file of originals || []) {
      if(file.uri.startsWith("content://") && file.md5 && !this.documents.has(file.id) &&
         attachments.some(f=>f.id===file.id) && localMemorySessionUnlocked())
        this.documents.set(file.id,{chatId:id,file});
    }
    this.update(id, {attachments}, true);
  }
  /** Validate without mutation for the Share chooser; repeat atomically on confirmation. */
  sharedDraft(id: string, text: string, files: ChatAttachment[]) {
    const current = this.snapshot.conversations.find(c => c.id === id);
    if (!this.snapshot.ready || this.disposed || !current || id !== this.snapshot.activeId) throw new Error("Текущий диалог недоступен.");
    if (current.busy || current.deleting) throw new Error("Дождитесь завершения работы в текущем диалоге.");
    const question = [current.question, text].filter(Boolean).join("\n\n");
    if (question.length > MAX_USER_PROMPT_CHARS) throw new Error("Вместе с черновиком получится больше 100 000 символов.");
    return {question, attachments:this.validateDraftAttachments(current, [...(current.attachments || []), ...files])};
  }
  appendSharedDraft(id: string, text: string, files: ChatAttachment[]) {
    const patch = this.sharedDraft(id, text, files);
    this.update(id, patch, true);
  }
  async checkpoint(scope: "all" | "active" = "all") {
    const ids = this.snapshot.conversations.filter(c => scope === "all" || c.id === this.snapshot.activeId).map(c => c.id);
    for (const id of ids) {
      const current = this.snapshot.conversations.find(c => c.id === id);
      if (current && (this.dirtyChat===id || hasConversationContent(current))) await this.persist(current);
    }
    if (scope === "all") this.publish({ error: "", historyUnsaved: false });
  }
  dismissError() { this.publish({ error: "" }); }
  async remove(id: string) {
    const conversation = this.snapshot.conversations.find(c => c.id === id);
    if (!conversation || conversation.busy || conversation.savingDraft || conversation.deleting) return;
    if (this.dirtyChat === id) this.flushDraft();
    this.inboxTriage.revoke(id);
    if (id===this.snapshot.activeId || id===this.snapshot.sourcePreview?.source.conversationId) this.closeSource();
    this.update(id, { deleting: true });
    const work = this.writes.catch(() => {}).then(async () => {
      await waitForApplicationSession(this.lifetime.signal);
      if (this.disposed) return;
      await this.repository.remove(id);
      this.notePhotos.release(id);
      for(const [key,handle] of this.documents) if(handle.chatId===id) this.documents.delete(key);
      const remaining = this.snapshot.conversations.filter(c => c.id !== id);
      this.publish({ conversations: remaining, activeId: this.snapshot.activeId === id ? remaining[0]?.id || null : this.snapshot.activeId });
      if (!remaining.length) this.create();
    });
    this.writes = work;
    try { await work; } catch { this.update(id, { deleting: false }); this.publish({ error: "Не удалось удалить диалог." }); }
  }
  /** An answer or a note being saved could write after the deletion. */
  cleanupBlocked() {
    return !this.snapshot.ready || this.requests.size>0 ||
      this.snapshot.conversations.some(c=>c.busy || c.accepting || c.savingDraft || c.deleting);
  }
  async removeAll(assertActive?: () => void) {
    const removeAll=this.repository.removeAll;
    if (!removeAll || this.disposed || this.cleanupBlocked()) throw new Error("cleanup_chat_busy");
    this.clearDraftTimer();
    this.example=undefined;
    this.dismissPrivateOverlays();
    this.inboxTriage.revokeAll();
    const setDeleting=(deleting:boolean)=>this.publish({conversations:this.snapshot.conversations.map(c=>({...c,deleting}))});
    setDeleting(true);
    // Unlike ordinary checkpoints, destructive work must never wait for a new session.
    const epoch=this.transferEpoch;
    const check=()=>{
      if (this.disposed) throw new Error("session_disposed");
      if (epoch!==this.transferEpoch || !localMemorySessionUnlocked()) throw new Error("application_locked");
      assertActive?.();
    };
    const work=this.writes.catch(()=>{}).then(async()=>{
      check();
      await removeAll(check);
      this.notePhotos.release();
      this.documents.clear();
      this.skipped=0;
      this.publish({conversations:[],activeId:null,error:"",notice:""});
      this.create();
    });
    this.writes=work;
    try { await work; } catch (e) { setDeleting(false); throw e; }
  }
  /** All ordinary and conversational sends pass the same preflight. */
  async send(settings: DirectAgentSettings, approval?:string | {approvalKey:string; calls:number}, rerun = false, intent?:AgentSendIntent) {
    const documentApprovalKey=typeof approval==="string" ? approval : approval?.approvalKey;
    const id = this.snapshot.activeId;
    const current = this.snapshot.conversations.find(c => c.id === id);
    if (!id || !current || current.busy || current.deleting || this.disposed ||
      (intent && intent.conversationId!==id)) return;
    // On retry the original user row is the input, not part of its own history.
    // The composer may already contain an unrelated draft.
    let submitted = current;
    if (rerun) {
      const row = [...current.rows].reverse().find(r => r.role === "user");
      if (!row) return;
      if (row.photoCount && current.turnPhotos?.files.length !== row.photoCount) {
        this.publish({notice:"Фото больше недоступно. Прикрепите его заново."});
        return;
      }
      submitted = { ...current, question: visibleMessageText(row),
        // The row keeps small pictures; the photos themselves are taken from turnPhotos.
        attachments: row.photoCount ? row.attachments?.filter(f=>f.kind==="text") : row.attachments,
        rows: current.rows.slice(0, current.rows.indexOf(row)) };
    }
    if (!intent && !rerun && !submitted.question.trim() && !submitted.attachments?.length) return;
    settings = {...settings};
    const drafted = prepareAgentDraft({
      current: submitted, settings, documentApprovalKey, intent,
      report: patch => this.publish(patch),
    });
    if (!drafted) return;
    const { prompt, draftFiles, textFiles, documentPlan } = drafted;
    // A message without its own photos can still refer to the ones kept in this chat.
    const kept = !intent && !documentPlan && !drafted.localPhotos.length ? current.turnPhotos?.files : undefined;
    const localPhotos = kept ?? drafted.localPhotos;
    const previousPhotos = Boolean(kept && !(rerun && [...current.rows].reverse().find(r => r.role === "user")?.photoCount));
    const transferEpoch = this.transferEpoch;
    const answerRowId=Crypto.randomUUID();
    const trace = diagnosticTrace(this.profile, id, answerRowId);
    const startedAt = Date.now();
    const inboxTurnId = Crypto.randomUUID();
    const aborter = new AbortController();
    this.requests.set(id, aborter);
    const currentTransfer = () => !this.disposed && !aborter.signal.aborted && this.snapshot.activeId === id &&
      this.transferEpoch === transferEpoch && this.requests.get(id) === aborter && localMemorySessionUnlocked();
    // Past conversations are a standing setting, like ordinary memory. Leaving
    // the app or the chat ends one-shot grants, never a turn already running.
    const turnActive = () => !this.disposed && !aborter.signal.aborted && this.requests.get(id) === aborter &&
      localMemorySessionUnlocked() && this.snapshot.conversations.some(c => c.id === id && !c.deleting);
    // A standing choice not to ask is like the past-chat setting: it survives
    // leaving the app. A lock ends it for this turn, even after unlocking.
    const locks = this.locks;
    const standing = (kind: TransferKind) => !needsTransferPrompt(this.profile, kind) && this.locks === locks && turnActive();
    const transferAvailable = (kind?: TransferKind) => currentTransfer() || (kind !== undefined && standing(kind));
    const ordinaryTurn=!documentPlan && !intent?.inboxApprovalRowId;
    const { previousSources, history, taskState, earlierMessages } = prepareTurnHistory(submitted, prompt);
    this.publish({ error: "" });
    this.update(id,{busy:true,webSent:undefined,accepting:"original",progress:"Проверяю лимит обращений…"});
    let accepted = false;
    let admissionError = "Не удалось прочитать лимит обращений к LLM. Откройте Настройки → Работа ИИ и сохраните лимит.";
    const host = hostOf(settings.baseUrl);
    trace("turn.start", { provider: settings.provider, model: settings.model, host, promptChars: prompt.length,
      historyTurns: history.length, previousSources: previousSources.length }, { prompt });
    trace("turn.history", historyEvidence(submitted.rows, history));
    // Repaint at most every 60 ms while tokens arrive.
    const { onText, getLatest, cancel } = agentTextStream(
      aborter.signal, text => this.update(id, { streamText: text }),
    );
    try {
      const [configured, diskReady] = await Promise.all([loadModelCallLimit(this.profile),
        inspectDisk(this.profile).then(d=>d.connected,()=>false), loadTransferPrompts(this.profile)]);
      // A one-time exception belongs only to the exact reviewed document
      // plan. It cannot change the profile or enlarge a normal chat budget.
      const maxRequests = documentPlan && typeof approval==="object" && approval.calls===documentPlan.calls &&
        documentPlan.calls<=MAX_MODEL_CALL_LIMIT ? documentPlan.calls : configured;
      if (this.disposed || aborter.signal.aborted) return;
      if (documentPlan && documentPlan.calls>maxRequests) {
        this.publish({error:"Для полного анализа требуется "+documentPlan.calls+" обращений к модели, но в настройках разрешено "+maxRequests+". Измените лимит перед отправкой."});
        return;
      }
      admissionError = "Не удалось сохранить историю. Сообщение не отправлено.";
      const before = this.update(id,{progress:"Сохраняю вопрос…"});
      if (!before) return;
      // Without the small pictures the row says how many photos it had, as before.
      const thumbnails = rerun ? [] : await Promise.all(drafted.localPhotos.map(p=>photoThumbnail(p,aborter.signal))).catch(()=>[]);
      if (this.disposed || aborter.signal.aborted) return;
      const pending = pendingTurnPatch({
        taskState, prompt, intent, rerun, textFiles, photos:drafted.localPhotos, thumbnails,
      });
      // Keep the live composer intact if this write fails. The original row ID
      // is allocated once and is also used on subsequent explicit retries.
      const submittedTurn=pending(before);
      await this.persist({...before,...submittedTurn},()=>{
        const live = this.snapshot.conversations.find(c=>c.id===id);
        if (!live || this.disposed) return;
        accepted = true;
        this.update(id,pending(live));
      });
      if (!accepted || this.disposed) return;
      trace("turn.question_persisted");
      if (aborter.signal.aborted) throw new Error("aborted");
      if (intent?.inboxApprovalRowId) {
        if (!this.inboxTriage.beginTurn(id,intent.inboxApprovalRowId,inboxTurnId))
          throw new Error("Разрешение на разбор «Входящих» истекло. Запросите его снова.");
        this.activeInboxTurns.add(id);
      }
      const calendar = ordinaryTurn && await calendarReady(this.profile);
      if (aborter.signal.aborted) throw new Error("aborted");
      let searchNumber=0;
      const agentOptions = buildAgentOptions({
        profile: this.profile, id, current, settings, maxRequests, prompt, attachments:textFiles,
        confirmWeb: async request => {
          const number = request.kind==="search" ? ++searchNumber : undefined;
          if (!standing("web")) return this.requestTransferApproval(currentTransfer, aborter.signal, request, number);
          const sent = this.snapshot.conversations.find(c => c.id === id)?.webSent ?? [];
          this.update(id, {webSent:[...sent, request]});
          return true;
        },
        requestPhotoAccess: localPhotos.length
          ? async (numbers = localPhotos.map((_,i) => i+1)) => {
            const shown = numbers.map(n => localPhotos[n-1]);
            const granted = standing("photo") || await this.requestTransferApproval(currentTransfer, aborter.signal, {
              kind:"photos", value:settings.model + " · " + host + "\nФото в сообщении: " + (shown.length===localPhotos.length ? shown.length : "№ " + numbers.join(", ") + " из " + localPhotos.length),
            });
            return granted ? () => transferAvailable("photo") ? shown : [] : undefined;
          } : undefined,
        openPhotoForSearch: async (sample,request) => {
          let photo:ChatAttachment | undefined, note:string | undefined;
          const saved = "noteId" in sample ? await savedPhotos(this.profile,sample.noteId,sample.photoAttachmentId,aborter.signal) : undefined;
          if ("photo" in sample) photo = localPhotos[sample.photo-1];
          else {
            if (!saved) return {choose:[]};
            if (!sample.photoAttachmentId && saved.total>1) return {choose:[...saved.ids,...saved.otherIds]};
            [photo] = await saved.read();
            note = saved.title;
          }
          if (!photo) return;
          const unasked = standing("photo");
          if (!unasked) {
            if (!await this.requestTransferApproval(currentTransfer, aborter.signal, {...request, photo, note})) return;
            // The window may stay open for long: check access and the version again.
            if (saved) [photo] = await saved.read();
          }
          const copy = await photoForWebSearch(photo, aborter.signal);
          if (!transferAvailable("photo")) return;
          if (unasked) {
            const sent = this.snapshot.conversations.find(c => c.id === id)?.webSent ?? [];
            this.update(id, {webSent:[...sent, request]});
          }
          return copy;
        },
        requestSavedPhotos: async (noteId,photoAttachmentId) => {
            const saved = await savedPhotos(this.profile,noteId,photoAttachmentId,aborter.signal);
            if (!saved) return;
            const found = {ids:saved.ids, otherIds:saved.otherIds};
            const granted = standing("photo") || await this.requestTransferApproval(currentTransfer, aborter.signal, {
              kind:"photos", saved:true, value:settings.model + " · " + host + "\nЗапись: " + saved.title +
                "\nФото: " + saved.ids.length + " из " + saved.total,
            });
            if (!granted) return found;
            const files = await saved.read();
            return {...found, photos:() => transferAvailable("photo") ? files : []};
          },
        messageFiles: ordinaryTurn ? {documents:textFiles.map(f=>f.name),
          message:(kind,number)=>{
            const file=(kind==="photo" ? localPhotos : textFiles)[number-1];
            return file && this.messageOriginal(id,file);
          }} : undefined,
        disk: ordinaryTurn && diskReady ? {
          readable:diskFileReadable,
          bind:(draftId,files)=>{
            if (!turnActive() || this.locks!==locks) throw new Error("application_locked");
            files.map(file=>diskNoteDocument(this.profile,file)).forEach((file,index)=>{
              this.documents.set(file.id,{chatId:id,file,draftId,position:textFiles.length+index});
            });
          },
          list:async folder=>{
            if(!turnActive())throw new Error("application_locked");
            const listing=await listDisk(this.profile,folder,aborter.signal);
            if(!turnActive())throw new Error("application_locked");
            return listing;
          },
          open:async file=>{
            const kind=diskFileFormat(file)!.kind;
            if(!standing(kind) && !await this.requestTransferApproval(currentTransfer,aborter.signal,{
              kind:"file",value:settings.model+" · "+host+"\nФайл: "+file.name+"\nПапка: "+file.path.slice(5,-file.name.length)}))return;
            const read=await readDiskFile(this.profile,file,aborter.signal);
            if(!transferAvailable(kind))return;
            return "unreadable" in read ? read : {file:read,allowed:()=>transferAvailable(kind)};
          },
        } : undefined,
        transferAvailable, history, previousSources, calendarReady:calendar, taskState, localPhotos,
        draftPhotos:draftId=>this.notePhotos.files(id,draftId),
        bindPhotos:(draftId,photos)=>this.notePhotos.bind(id,draftId,photos),
        signal: aborter.signal,
        inboxTriage: {
          requestInboxTriageApproval: limit => {
            if(aborter.signal.aborted || this.disposed || this.snapshot.activeId !== id)
              throw new Error("inbox_triage_not_authorized");
            return this.inboxTriage.request(id,limit);
          },
          ...(intent?.inboxApprovalRowId ? {listInboxForTriage: options =>
            this.inboxTriage.listForTurn(id,inboxTurnId,options,aborter.signal),
            proposeInboxTriage: proposal => this.inboxTriage.proposeForTurn(
              id,inboxTurnId,proposal,aborter.signal)} : {}),
        },
        onText, trace, host,
        disposed: () => this.disposed,
        getConversation: () => this.snapshot.conversations.find(c => c.id === id),
        getWritableConversation: () => this.snapshot.conversations.find(c => c.id === id && !c.deleting),
        update: (patch, save) => this.update(id, patch, save),
        persist: conversation => this.persist(conversation),
      });
      // Without the texts the answer is still useful, so a failed read does not stop it.
      agentOptions.earlierMessages=earlierMessages;
      if (ordinaryTurn) agentOptions.profileTexts=await Promise.resolve().then(()=>loadProfileTexts(this.profile))
        .catch(()=>{ trace("turn.profile_texts_unavailable"); return undefined; });
      // A retry reuses the original question, including its timestamp.
      const question=submittedTurn.rows?.at(-1);
      if(question?.role==="user" && question.sentAt) agentOptions.promptSentAt=question.sentAt;
      if (ordinaryTurn)
        Object.assign(agentOptions,historyForTurn({
          profile:this.profile,currentId:id,settings,repository:this.repository,signal:aborter.signal,
          attachmentCaption:localPhotos.length && !previousPhotos || textFiles.length ? prompt : undefined,
          active:turnActive,conversations:()=>this.snapshot.conversations,
          verifyNotes:agentOptions.verifyNotes,currentNotes:agentOptions.currentNotes,
        }));
      const staged:{draft:ChatDraft; selected:ChatAttachment[]; files?:readonly DiskOriginal[]}[]=[];
      const earlierPhotos=rerun ? undefined : [...current.rows].reverse().find(r=>r.role==="user" && r.photoCount)?.photoCount;
      if (previousPhotos) agentOptions.previousPhotos=true;
      else if (localPhotos.length) agentOptions.replacedPhotoCount=earlierPhotos;
      else if (earlierPhotos && !current.turnPhotos) agentOptions.photosGone=true;
      agentOptions.draftIsActive=draftId=>staged.some(({draft})=>draft.id===draftId) ||
        Boolean(this.snapshot.conversations.find(chat=>chat.id===id)?.drafts.some(d=>d.id===draftId));
      agentOptions.stageHistoryDraft=(note,numbers,files)=>{
        const draft={...note,id:Crypto.randomUUID()};
        staged.push({draft,selected:selectedPhotos(localPhotos,numbers),files});
        return draft.id;
      };
      const originals=textFiles.map(f=>this.documents.get(f.id));
      if(!documentPlan && originals.length && originals.every(h=>h && h.chatId===id && !h.draftId))
        agentOptions.messageDocuments=originals.map(h=>h!.file.name);
      let destination:import("./tools/setup").SetupDestination|undefined;
      const inspect=this.setupStatus;
      if(inspect && !documentPlan && (!localPhotos.length || previousPhotos) && !textFiles.length && !intent?.inboxApprovalRowId){
        agentOptions.readSetup=async feature=>{
          if(!currentTransfer() || !localMemorySessionUnlocked())throw Error("locked");
          const states=await inspect(this.profile,settings,feature);
          if(!currentTransfer() || !localMemorySessionUnlocked())throw Error("locked");
          if(feature==="history" && (settings.allowHistory || !this.snapshot.conversations.some(c=>
            c.id!==id && !c.excludeFromHistory && c.rows.length && !c.deleting)))return [{feature:"Прошлые беседы",state:"unknown"}];
          destination=feature;
          return states;
        };
      }
      const result = documentPlan ? await runDocumentSynthesis(agentOptions,documentPlan,this.runner) : await this.runner(agentOptions);
      const protectedResult=Boolean(result.historySources?.length || result.noteSources?.length);
      if(result.noteSources?.length) await agentOptions.verifyNotes!(result.noteSources);
      const verifySelection=agentOptions.verifyCatalog?.();
      if(verifySelection)await verifySelection;
      if (result.historySources?.length && !turnActive()) throw new Error("Доступ к беседе изменился.");
      const c = this.snapshot.conversations.find(c => c.id === id);
      if (!c || this.disposed) return;
      if (aborter.signal.aborted) throw new Error("aborted");
      for(const {transition} of result.correctionProposals??[])trace("memory.correction_preview",{transition:!!transition});
      if(result.inboxApproval && !this.inboxTriage.markRow(id,answerRowId,result.inboxApproval))
        throw new Error("Разрешение на чтение «Входящих» недоступно.");
      const updatedAt=new Date().toISOString();
      // Protected proposals live only in this turn until the verified answer.
      // Publish together so a cancellation cannot leave an orphaned draft.
      if (staged.length) {
        if (result.historySources?.length && !turnActive()) throw new Error("Доступ к беседе изменился.");
        for (const {draft,selected,files} of staged) {
          if (protectedResult) draft.historyAnswerId=answerRowId;
          if (files?.length) agentOptions.disk!.bind(draft.id,files);
          if (textFiles.length || files?.length) draft.textSource=true;
          if (!selected.length) continue;
          const photos=this.notePhotos.bind(id,draft.id,selected);
          if (!photos) throw new Error("Фото недоступно. Прикрепите его заново.");
          draft.photos=photos;
        }
        result.proposalIds=staged.map(({draft})=>draft.id);
      }
      const corrections=result.correctionProposals?.map(proposal=>{
        const {attach}=proposal;
        if(!attach)return proposal;
        const key=Crypto.randomUUID();
        const photos=selectedPhotos(localPhotos,[...attach.photos]);
        const bound=this.notePhotos.bind(id,key,photos);
        const files=attach.documents.map(n=>this.documents.get(textFiles[n-1]?.id));
        if(photos.length && !bound || files.some(h=>!h || h.chatId!==id || h.draftId))
          throw new Error("Фото или файл недоступны. Прикрепите их заново.");
        files.forEach((handle,position)=>{handle!.draftId=key;handle!.position=position;});
        return {...proposal,files:{key,photos,documents:files.map(h=>h!.file.name),...(bound ? {bound} : {})}};
      });
      if(corrections)result.correctionProposals=corrections;
      // Several drafts of one message: never guess whose file it is.
      if(!protectedResult && textFiles.length && result.proposalIds?.length===1) {
        const draftId=result.proposalIds[0];
        const handles=textFiles.map(f=>this.documents.get(f.id));
        if(!submitted.drafts.some(d=>d.id===draftId) && c.drafts.some(d=>d.id===draftId && d.textSource) &&
          handles.every(h=>h && h.chatId===id && !h.draftId))
          handles.forEach((handle,position)=>{handle!.draftId=draftId;handle!.position=position;});
      }
      // Preserve a legacy pin locally, without reading or disclosing the folder tree.
      const view = assistantRowFromResult(
        result,
        c, [], updatedAt,
      );
      const patch: Partial<LiveConversation> = {
        setup:destination && !protectedResult && currentTransfer() ? {feature:destination,rowId:answerRowId}:undefined,
        ...(staged.length ? {drafts:[...c.drafts,...staged.map(({draft})=>draft)]} : {}),
        taskState: mergeTaskReceipts({ ...(result.taskState || c.taskState || taskState), turnStatus: "answered" }, c.taskState),
        // A new composition replaces the earlier unsaved one.
        rows: [...(result.exportProposal ? c.rows.map(({exportProposal:_replaced,...row})=>row) : c.rows),
          ...view.notices.map(text => ({ id: Crypto.randomUUID(), role: "info" as const, text })),
          { id: answerRowId, ...view.row, ...(intent?.inboxApprovalRowId ? {inboxTriageResult:true} : {}) },
        ],
        ...(view.context ? { context:view.context, title:view.context.topic } : {}),
        updatedAt,
      };
      if (view.change) {
        // Commit metadata and the answer atomically in the existing encrypted
        // conversation snapshot BEFORE UI claims that the topic changed.
        await this.persist({...c,...patch});
        if(this.disposed || aborter.signal.aborted ||
          !this.snapshot.conversations.some(row=>row.id===id&&!row.deleting))
          throw new Error("conversation_unavailable_after_context_commit");
      }
      const published = this.update(id,patch);
      if (published) trace("turn.completed", { elapsedMs: Date.now() - startedAt, requests: result.requests,
        answerChars: view.row.text.length, sources: result.sources.length, memoryRefs: result.memory?.length || 0,
        answerPolicy: intent?.inboxApprovalRowId ? "inbox" : protectedResult ? "protected" : "opt_in",
        noteDependencies: result.noteSources?.length ?? 0, historyDependencies: result.historySources?.length ?? 0,
        proposals: result.proposalIds?.length ?? 0, hasReport: Boolean(result.articleReadReport) },
        { answer: view.row.text, sources: result.sources.join("\n") });
    } catch (e) {
      trace("turn.failed", { elapsedMs: Date.now() - startedAt, aborted: aborter.signal.aborted,
        accepted, errorType: (e as Error)?.name || "Error" },
        { error: redactDiagnostic(String((e as Error)?.message || e)).slice(0, 500) });
      const c = this.snapshot.conversations.find(c => c.id === id);
      this.inboxTriage.revoke(id);
      if (c && !this.disposed) {
        if (!accepted) {
          if (!aborter.signal.aborted) this.publish({error:admissionError});
          return;
        }
        this.update(id, interruptedAssistantPatch({
          conversation:c,taskState,
          inboxTriageResult:Boolean(intent?.inboxApprovalRowId),
          signalAborted:aborter.signal.aborted,latest:getLatest(),error:e,sentAt:new Date().toISOString(),
          newId:Crypto.randomUUID,
        }));
      }
    } finally {
      this.inboxTriage.endTurn(id,inboxTurnId);
      this.activeInboxTurns.delete(id);
      trace("turn.finished", { elapsedMs: Date.now() - startedAt });
      this.requests.delete(id);
      cancel();
      const final = this.update(id, { accepting:undefined, busy: false, progress: "", progressSince: undefined, streamText: undefined });
      // The writer can resolve without a commit (deleted chat, disposed store).
      // Observe its existing acknowledgement without retrying or adding writes.
      let outcome = "skipped";
      if (final) await this.persist(final, () => { outcome = "committed"; })
        .catch(() => { outcome = "failed"; });
      trace("turn.persistence", { outcome, includesAnswer: final?.rows.at(-1)?.id === answerRowId,
        elapsedMs: Date.now() - startedAt });
    }
    // The owner's standing choice stands in for the tap on this very card.
    const asked = this.snapshot.conversations.find(c => c.id === id)?.rows.find(row => row.id === answerRowId)?.inboxApproval;
    if (asked && !intent?.inboxApprovalRowId && this.snapshot.activeId === id && !aborter.signal.aborted &&
        this.locks === locks && !needsTransferPrompt(this.profile, "inbox"))
      await this.confirmProposal(answerRowId, settings, undefined, asked);
  }
  /** Re-run the last submitted turn without borrowing the draft slot. */
  async retry(settings: DirectAgentSettings, conversationId: string, errorRowId: string, approval?:Parameters<DirectChatStore["send"]>[1]) {
    if (this.snapshot.activeId !== conversationId) return;
    const current = this.snapshot.conversations.find(c => c.id === conversationId);
    if (!current || !canRetryTurn(current, errorRowId)) return;
    await this.send(settings, approval, true);
  }
  /** H-SAVE1b still uses the same encrypted conversation writer and owner. */
  async summarizeForNote(
    conversationId: string, settings: DirectAgentSettings,
    scope: DialogueSummaryScope, approvalKey: string,
  ): Promise<{conversationId:string;rowId:string}> {
    return summarizeWithAgentHost({
      conversationId, settings, scope, approvalKey, profile:this.profile,
      ready:()=>this.snapshot.ready, disposed:()=>this.disposed,
      requestExists:id=>this.requests.has(id),
      beginRequest:(id,controller)=>{this.requests.set(id,controller);},
      endRequest:id=>{this.requests.delete(id);},
      sessionSignal:this.lifetime.signal,
      getConversation:id=>this.snapshot.conversations.find(c=>c.id===id),
      update:(id,patch)=>this.update(id,patch),
      persist:conversation=>this.persist(conversation),
      publishError:error=>this.publish({error}),
      runner:this.runner,
    });
  }
  stop(id = this.snapshot.activeId) { if (id && this.requests.has(id)) { this.update(id, { progress: "Останавливаю запрос…" }); this.requests.get(id)?.abort(); } }
  // Manual corrections stay local. Model-facing receipts carry only the
  // proposal ID and decision. The note itself still requires an authorized read.
  // A new text drops the date and the person the model inferred from the old one.
  editDraft(id: string, value: string) {
    const c = this.snapshot.conversations.find(c => c.id === this.snapshot.activeId);
    if (!c || c.deleting || c.savingDraft || this.disposed || !c.drafts.some(d => d.id === id)) return;
    this.updateDraft(c.id, { draftError:undefined, drafts: c.drafts.map(d => {
      if (d.id !== id) return d;
      const shown = draftText(d);
      if (value === shown.text) return d;
      const {title,body,check} = splitNoteText(value, draftNote(d), shown, !d.private);
      return { ...d, title:value.trim() ? title : "", body, date:undefined, person:undefined, personAlias:undefined,
        ...(check ? {titleCheck:true as const} : {titleCheck:undefined}) };
    }) });
  }
  /** The model guessed the person wrong: keep the note, drop the link and the name. */
  dropDraftPerson(id: string) {
    const c = this.snapshot.conversations.find(c => c.id === this.snapshot.activeId);
    if (!c || c.deleting || c.savingDraft || this.disposed) return;
    this.updateDraft(c.id, { draftError:undefined,
      drafts: c.drafts.map(d => d.id === id ? { ...d, person:undefined, personAlias:undefined } : d) });
  }
  private traceDecision(chat:string,row:string,action:"create"|"correct_note"|"calendar"|"undo",
    outcome:"applied"|"dismissed"|"rejected"|"expired"|"conflict"|"unknown", error?:unknown) {
    diagnosticTrace(this.profile,chat,row)("memory.decision",{action,outcome,
      ...(error instanceof CalendarWriteError ? {reason:error.reason, ...(error.changes.length ? {changes:error.changes.join(",")} : {})} : {})});
  }

  dismiss(draft: ChatDraft) {
    const c = this.snapshot.conversations.find(c => c.id === this.snapshot.activeId);
    if (!c || c.savingDraft === draft.id || !c.drafts.includes(draft)) return;
    this.traceDecision(c.id,draft.id,"create","dismissed");
    this.update(c.id, {
      drafts: c.drafts.filter(d => d.id !== draft.id),
      ...(c.draftError?.id === draft.id ? { draftError: undefined } : {}),
      ...(c.taskState ? { taskState: recordEvidence(c.taskState, { tool: "draft_memory_fact", outcome: "dismissed", subject: draft.id, excerpt: "" }) } : {}),
    }, true);
  }
  /** The same user-click confirmation lifecycle for a move or a section action.
   * The handler calls the EXISTING SQLCipher writer. No model-side mutation.
   * A stale version or an ACL change still fails inside the canonical writer. */
  async confirmProposal(rowId: string, settings?:DirectAgentSettings,
    selectedInboxIds?:readonly string[], target?:object, place?:SavePlace): Promise<void> {
    const c = this.snapshot.conversations.find(x => x.id === this.snapshot.activeId);
    const row = c?.rows.find(x => x.id === rowId && x.role === "assistant");
    if(row?.inboxApproval && targetsInbox(row,target)){
      if(!c || c.busy || c.movingRowId || c.deleting || this.disposed) return;
      if(!settings){this.publish({error:"Сначала подключите модель для разбора «Входящих»."});return;}
      try{
        if (row.historySources || row.noteSources) {
          await this.checkReplySources({conversationId:c.id,rowId},true);
          if(this.snapshot.activeId!==c.id || !this.snapshot.conversations.some(x=>x===c))
            throw new Error("Диалог изменился.");
        }
        if(!this.inboxTriage.confirm(c.id,rowId,row.inboxApproval))
          throw new Error("Разрешение устарело. Запросите разбор «Входящих» снова.");
        const updated=this.update(c.id,{rows:c.rows.map(r=>r.id===rowId
          ? (({inboxApproval:_discard,...rest})=>rest)(r) : r)});
        if(!updated)throw new Error("Диалог недоступен.");
        await this.persist(updated);
        if(this.snapshot.activeId!==c.id)throw new Error("Диалог изменился.");
        await this.send(settings,undefined,false,{
          prompt:"Прочитай разрешённую пачку «Входящих» и предложи разделы для каждой записи. Пока ничего не сохраняй.",
          conversationId:c.id,preserveDraft:true,inboxApprovalRowId:rowId,
        });
      }catch(e){
        this.inboxTriage.revoke(c.id);
        this.publish({error:String((e as Error).message || e)});
      }
      return;
    }
    const selected = row ? rowProposal(row,target) : undefined;
    if (!c || !selected || c.busy || c.movingRowId || c.deleting || this.disposed) return;
    const { handler, proposal } = selected;
    let committed=false;
    this.update(c.id, { movingRowId: rowId });
    try {
      if (row?.historySources || row?.noteSources) {
        await this.checkReplySources({conversationId:c.id,rowId},true,handler.kind==="correct_note");
        if(this.snapshot.activeId!==c.id || this.snapshot.conversations.find(x=>x.id===c.id)?.movingRowId!==rowId)
          throw new Error("Предложение изменилось.");
      }
      const receipt = handler.kind==="inbox_triage"
        ? await handler.confirm(this.profile, proposal, selectedInboxIds)
        : handler.kind==="correct_note"
          ? await this.confirmCorrection(c.id,proposal,staged=>handler.confirm(this.profile,
            {...proposal,sources:uncorrectedSources(row!,(proposal as CorrectionProposal).sources),...(staged ? {staged} : {})},
            undefined,this.currentAction(c.id,row!)))
          : handler.kind==="export_notes"
            ? await handler.confirm(this.profile,proposal,undefined,this.currentAction(c.id,row!,true),
              diagnosticTrace(this.profile,c.id,rowId),place)
          : handler.kind==="save_file"
            ? await handler.confirm(this.profile,{...proposal,stage:()=>this.stageOriginal(c.id,proposal)},undefined,
              this.currentAction(c.id,row!,true),undefined,place)
          : handler.kind==="calendar"
            ? await handler.confirm(this.profile,proposal,undefined,this.currentAction(c.id,row!))
          : await handler.confirm(this.profile, proposal);
      committed=true;
      if(handler.kind==="calendar")this.traceDecision(c.id,rowId,"calendar",(receipt as CalendarReceipt).state==="unknown"?"unknown":"applied");
      if(handler.kind==="correct_note"){
        this.traceDecision(c.id,rowId,"correct_note","applied");
        const {change:changed,files}=proposal as CorrectionProposal;
        this.forgetStoredPhotos(c.id,files?.photos);
        // Previews are transient. CAS in correctNote remains authoritative
        // for concurrent reads and edits outside the chat.
        for(const chat of this.snapshot.conversations){
          if(this.disposed)break;
          let expired=false;
          const rows=chat.rows.map(other=>{
            const old=other===row?undefined:other.correctionProposals?.find(p=>
              p.change.id===changed.id && p.change.version<=changed.version);
            if(!old)return other;
            expired=true;
            this.traceDecision(chat.id,other.id,"correct_note","expired");
            return expireCorrection(other,old);
          });
          if(expired)this.update(chat.id,{rows});
        }
      }
      const latest = this.snapshot.conversations.find(x => x.id === c.id);
      if (!latest || this.disposed) return;
      const current = latest.rows.find(r => r.id === rowId);
      if (!current || !rowProposals(current).some(a=>a.proposal===proposal)) {
        // The canonical write may have succeeded. Do not fabricate a receipt
        // for an unrelated/removed row or claim that memory was untouched.
        this.publish({ error: "Предложение изменилось во время подтверждения. Проверьте состояние памяти." });
        return;
      }
      const rows = latest.rows.map(r => r.id === rowId ? handler.withReceipt(r, receipt, proposal) : r);
      const affectedSlug = handler.clearedContextSection?.(receipt);
      const patch = this.update(c.id, {
        rows: [...rows, {
          id: Crypto.randomUUID(), role: "info" as const, text: handler.confirmNotice(receipt),
        }],
        ...(affectedSlug && latest.context?.sectionSlug === affectedSlug
          ? { context: { ...latest.context, sectionSlug: null, pinned: false } } : {}),
      });
      if (patch) await this.persist(patch);
      this.afterSave?.();
    } catch (error) {
      if(handler.kind==="calendar" && !committed)this.traceDecision(c.id,rowId,"calendar","rejected",error);
      if(handler.kind==="correct_note" && !committed){
        this.traceDecision(c.id,rowId,"correct_note",
          error instanceof Error && error.message==="stale_memory_version"?"conflict":"rejected");
        const latest=this.snapshot.conversations.find(chat=>chat.id===c.id);
        if(latest && !this.disposed)this.update(c.id,{rows:latest.rows.map(r=>r===row?expireCorrection(r,proposal):r)});
      }
      this.publish({ error: memoryErrorMessage(error) + handler.confirmErrorSuffix });
    } finally {
      this.update(c.id, { movingRowId: undefined });
    }
  }

  /** The original behind a file of the message. A reduced picture or a transcript never stands in for it. */
  private messageOriginal(chatId:string,file:ChatAttachment):SaveFileProposal|undefined {
    const handle=this.documents.get(file.id);
    if(handle?.chatId===chatId && "uri" in handle.file)return {name:handle.file.name,mime:handle.file.mimeType || file.mime,size:handle.file.size,
      origin:{kind:"message",key:file.id}};
    const camera=this.notePhotos.original(chatId,file);
    if(!camera)return;
    const {File}:typeof import("expo-file-system") = require("expo-file-system");
    const size=new File(camera.uri).size;
    return size ? {name:camera.name,mime:camera.mime,size,origin:{kind:"message",key:file.id}} : undefined;
  }
  private async stageOriginal(chatId:string,{origin}:SaveFileProposal):Promise<PrivateCopy> {
    const {stageDocument}:typeof import("../media/chat-note-photos") = require("../media/chat-note-photos");
    const {removeCopy}:typeof import("../media/save-file") = require("../media/save-file");
    const key=origin.kind==="message" ? origin.key : "",handle=this.documents.get(key);
    if(handle?.chatId===chatId && "uri" in handle.file){
      // Its own copy: the same file may be on its way into a note.
      const uri=await stageDocument({...handle.file,id:Crypto.randomUUID()},this.lifetime.signal);
      return {uri,close:()=>removeCopy(uri)};
    }
    const camera=this.notePhotos.original(chatId,{id:key} as ChatAttachment);
    if(camera)return {uri:camera.uri,close:()=>{}};
    throw new Error("Файл больше недоступен. Прикрепите его заново.");
  }
  private documentsOf(chatId:string,key:string) {
    return [...this.documents.values()].filter(h=>h.chatId===chatId && h.draftId===key)
      .sort((a,b)=>a.position!-b.position!).map(h=>h.file);
  }
  private confirmCorrection<T>(chatId:string,proposal:CorrectionProposal,write:(staged?:CorrectionProposal["staged"])=>Promise<T>) {
    const {files}=proposal;
    if(!files)return write();
    const documents=this.documentsOf(chatId,files.key);
    if(documents.length!==files.documents.length)throw new Error("Файл больше недоступен. Прикрепите его заново.");
    return this.notePhotos.withFiles(chatId,files.key,files.bound,documents,(staged,signal)=>write({files:staged,signal}));
  }
  /** Photos now in a note are found through memory. The rest stay in the chat. */
  private forgetStoredPhotos(chatId:string,stored:readonly ChatAttachment[]=[]) {
    const kept=this.snapshot.conversations.find(chat=>chat.id===chatId)?.turnPhotos?.files;
    if(!kept || !stored.length)return;
    const files=kept.filter(f=>!stored.some(s=>s.id===f.id));
    this.update(chatId,{turnPhotos:files.length ? {files} : undefined});
  }

  /** `systemWindow`: the action itself opens an Android window, which sends the
   * app to the background. Leaving the app does not end it, a lock does. */
  private currentAction(chatId:string,row:LiveConversation["rows"][number],systemWindow=false){
    const epoch=this.transferEpoch,locks=this.locks;
    return ()=>{
      const chat=this.snapshot.conversations.find(c=>c.id===chatId);
      return !this.disposed && (systemWindow ? locks===this.locks : epoch===this.transferEpoch) && this.snapshot.activeId===chatId &&
        !!chat && !chat.deleting && chat.movingRowId===row.id && chat.rows.includes(row);
    };
  }

  /** Cancel changes only the existing SQLCipher conversation snapshot. */
  dismissProposal(rowId: string, target?:object): void {
    const c = this.snapshot.conversations.find(x => x.id === this.snapshot.activeId);
    if (!c || c.busy || c.movingRowId || c.deleting || this.disposed) return;
    const row = c.rows.find(r => r.id === rowId && r.role === "assistant");
    if(row?.inboxApproval && targetsInbox(row,target)){
      this.inboxTriage.dismiss(c.id,rowId);
      this.update(c.id,{rows:[...c.rows.map(r=>r.id===rowId
        ? (({inboxApproval:_discard,...rest})=>rest)(r) : r),
        {id:Crypto.randomUUID(),role:"info",text:"Разбор «Входящих» отменён. Ничего не прочитано и не отправлено."}]},true);
      return;
    }
    const selected = row ? rowProposal(row,target) : undefined;
    if (!selected) return;
    if(selected.handler.kind==="correct_note" || selected.handler.kind==="calendar")this.traceDecision(c.id,rowId,selected.handler.kind,"dismissed");
    const rows = c.rows.map(r => r.id === rowId ? selected.handler.withoutProposal(r,selected.proposal) : r);
    this.update(c.id, { rows: [...rows, {
      id: Crypto.randomUUID(), role: "info" as const,
      text: selected.handler.dismissNotice,
    }] }, true);
  }

  /** Only handlers with a canonical undo operation can undo a stored receipt. */
  async undoProposal(rowId: string, target?:object): Promise<void> {
    const c = this.snapshot.conversations.find(x => x.id === this.snapshot.activeId);
    const row = c?.rows.find(r => r.id === rowId && r.role === "assistant");
    const selected = row ? rowReceipt(row,target) : undefined;
    if (!c || !selected || !selected.handler.undo ||
        !selected.handler.presentReceipt(selected.receipt).undoable ||
        c.busy || c.movingRowId || c.deleting || this.disposed) return;
    const { handler, receipt } = selected;
    this.update(c.id, { movingRowId: rowId });
    let reversedSuccessfully=false;
    try {
      const reversed = handler.kind==="calendar"
        ? await handler.undo!(this.profile,receipt,this.currentAction(c.id,row!),info=>{
            diagnosticTrace(this.profile,c.id,rowId)("calendar.undo_review",{changes:info.changes.join(",")});
            return this.requestCalendarReview(info);
          })
        : handler.kind==="correct_note"
          ? await handler.undo!(this.profile,receipt,this.currentAction(c.id,row!))
          : await handler.undo!(this.profile, receipt);
      reversedSuccessfully=true;
      if(handler.kind==="correct_note" || handler.kind==="calendar")this.traceDecision(c.id,rowId,"undo","applied");
      const latest = this.snapshot.conversations.find(x => x.id === c.id);
      if (!latest || this.disposed) return;
      const current = latest.rows.find(r => r.id === rowId);
      if (!current || !rowReceipts(current).some(a=>a.receipt===receipt)) {
        this.publish({ error: "Квитанция изменилась во время отмены. Проверьте актуальное состояние записи." });
        return;
      }
      const rows = latest.rows.map(r => r.id === rowId ? handler.withReceipt(r, reversed, receipt) : r);
      const patch = this.update(c.id, { rows: [...rows, {
        id: Crypto.randomUUID(), role: "info" as const,
        text: handler.undoNotice ? handler.undoNotice(receipt) : "Операция отменена.",
      }] });
      if (patch) await this.persist(patch);
      this.afterSave?.();
    } catch (error) {
      if(handler.kind==="calendar" && !reversedSuccessfully) {
        if(error instanceof CalendarWriteError && error.reason==="review_cancelled") {
          this.traceDecision(c.id,rowId,"undo","dismissed");
          return;
        }
        this.traceDecision(c.id,rowId,"undo","rejected",error);
      }
      this.publish({ error: memoryErrorMessage(error) + (handler.undoErrorSuffix || "") });
    } finally {
      this.update(c.id, { movingRowId: undefined });
    }
  }

  draftPhotos(draftId:string) {
    return this.notePhotos.files(this.snapshot.activeId || "", draftId);
  }
  /** Only a real Android filesystem document exposes a meaningful folder.
   * Neither the URI nor directory label is added to the attachment payload. */
  documentFolder(id:string) {
    const handle=this.documents.get(id);
    if(!handle || handle.chatId!==this.snapshot.activeId || handle.draftId || !("uri" in handle.file) ||
       !handle.file.uri.startsWith("content://com.android.externalstorage.documents/document/")) return;
    try {
      const path=decodeURIComponent(handle.file.uri.split("/document/")[1]).split(":").slice(1).join(":").split("/");
      const parent=path.at(-2);
      if(path.at(-1)===handle.file.name && parent && !/[\u0000-\u001f]/.test(parent)) return parent.slice(0,80);
    } catch { /* Opaque document provider. Fall back to the position. */ }
  }

  originalCandidates(draftId:string) {
    if(this.disposed || !localMemorySessionUnlocked()) return;
    const chat=this.snapshot.conversations.find(c=>c.id===this.snapshot.activeId);
    const draft=chat?.drafts.find(d=>d.id===draftId);
    if(!chat || chat.deleting || chat.savingDraft || !draft?.textSource) return;
    if(draft.section || draft.newSection) return;
    const files=this.documentsOf(chat.id,draftId).filter(file=>!draft.historyAnswerId || "download" in file);
    if(files.length) return {draft,files,chatId:chat.id};
  }

  private recordSavedDraft(chatId:string,draft:ChatDraft,noteId:string,title:string) {
      const latest = this.snapshot.conversations.find(x => x.id === chatId);
      if (latest) this.update(chatId, {
        ...(latest.taskState ? { taskState: recordEvidence(latest.taskState, { tool: "draft_memory_fact", outcome: "saved", subject: draft.id, excerpt: "" }) } : {}),
        drafts: latest.drafts.filter(d => d.id !== draft.id), rows: [...latest.rows,
        { id: Crypto.randomUUID(), role: "info", text: "Сохранено в памяти.",
          memory: [{ id: noteId, title: title.trim() || "Открыть запись", via: "assistant" }] }] }, true);
  }

  setDraftPrivate(id: string, value: boolean) {
    const c = this.snapshot.conversations.find(c => c.id === this.snapshot.activeId);
    if (!c || c.deleting || c.savingDraft || this.disposed) return;
    this.updateDraft(c.id, { drafts: c.drafts.map(d => d.id === id ? { ...d, private: value || undefined } : d) });
  }
  async approve(approved: ChatDraft, includeOriginals?:boolean, documentIds:readonly string[]=[]) {
    const {id} = approved;
    const c = this.snapshot.conversations.find(c => c.id === this.snapshot.activeId);
    const draft = c?.drafts.find(d => d.id === id);
    if (!c || !draft || c.savingDraft || c.deleting || this.disposed) return;
    if (approved !== draft) {
      this.update(c.id, { draftError:{id,message:"Черновик изменился. Проверьте его и подтвердите ещё раз."} });
      return;
    }
    // A photo decision belongs to this tap only. A stale caller cannot
    // silently downgrade a photo draft to text or reuse an old opt-in.
    if (draft.photos && includeOriginals===undefined) {
      this.update(c.id,{draftError:{id,message:"Выберите сохранение с фото или только текста."}});
      return;
    }
    const linked = includeOriginals ? this.originalCandidates(id)?.files ?? [] : [];
    const documents = linked.filter(file => documentIds.includes(file.id));
    if (documents.length !== documentIds.length) {
      this.update(c.id,{draftError:{id,message:"Файл больше недоступен. Прикрепите его заново или сохраните только текст."}});
      return;
    }
    this.update(c.id, { savingDraft: draft.id, draftError: undefined });
    try {
      const rowId=draft.historyAnswerId;
      const verifySources=rowId===undefined ? undefined : async()=>{
        await this.checkReplySources({conversationId:c.id,rowId},true);
        if (!this.snapshot.conversations.find(chat=>chat.id===c.id)?.drafts.includes(draft) ||
            this.snapshot.activeId!==c.id || !localMemorySessionUnlocked() || this.disposed)
          throw new Error("Черновик изменился или недоступен.");
      };
      if (verifySources) await verifySources();
      if (includeOriginals && (!localMemorySessionUnlocked() || !draft.title.trim() && !draft.body.trim() ||
          draft.date && !validDate(draft.date) || photoNoteBody(draft).length>MAX_NOTE_BODY_CHARS))
        throw new Error("Проверьте доступ к памяти, дату и текст заметки.");
      const noteId = includeOriginals ? await this.notePhotos.save(this.profile,c.id,draft,documents,verifySources)
        : await saveApprovedNote(this.profile, draftNamesShown(draft, linked.length > 0) ? draft : {...draft, personAlias:undefined}, undefined, {conversationId:c.id,draftId:id});
      this.traceDecision(c.id,id,"create","applied");
      if (includeOriginals) this.forgetStoredPhotos(c.id,this.notePhotos.files(c.id,id));
      this.recordSavedDraft(c.id,draft,noteId,draft.title);
      this.afterSave?.();
    } catch (error) {
      this.update(c.id, { draftError: {id, message: memoryErrorMessage(error)} }, true);
    } finally { this.update(c.id, { savingDraft: undefined }); }
  }
  dispose() {
    this.clearDraftTimer();
    this.dismissPrivateOverlays();
    this.disposed = true;
    this.lifetime.abort();
    this.notePhotos.release();
    this.documents.clear();
    for (const request of this.requests.values()) request.abort();
    this.inboxTriage.revokeAll(); this.activeInboxTurns.clear(); this.stopInboxSessionWatch();
    this.requests.clear(); this.listeners.clear();
  }
}
