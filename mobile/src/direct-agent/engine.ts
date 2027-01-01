import type { CatalogHandle, NoteFilter, NotePageOptions } from "../local-memory/agent-catalog";
import { checkedChatAttachments, type ChatAttachment } from "./chat-attachments";
import type { DirectAgentSettings } from "./settings";
import { anonymousLocalAllowed } from "./settings";
import { runCompatibleAgent } from "./compatible";
import type { UsedNote } from "./context";
import { scopeAgentInputs } from "./tool-catalog";
import type { TaskState } from "./task-state";
import { protectHistoryTurn } from "./history-sources";
import type { Phase, XhrFactory } from "./stream";
import type { Timeouts } from "./net";
import type { DiagnosticTrace } from "./diagnostics";
import { MAX_USER_PROMPT_CHARS } from "./limits";
import type { MemorySnippet, NoteProposal } from "./memory";

import type { MemorySection } from "./fact-tool";
import type { ChatListing, ChatNoteSource, ChatArticleReadReport, ChatMemoryRef, HistoryExcerpt, HistorySource } from "./conversations";
import type { ChatMoveProposal, MoveRequest } from "./move-proposal";
import type { InboxTriageApproval, InboxTriagePage } from "./inbox-triage";
import type { InboxTriageProposal } from "./inbox-triage-proposal";
import type { VerifiedDuplicateMergeRequest } from "./duplicate-merge-gate";
import type { DuplicateCandidatesPage, DuplicateMatchKind } from "../local-memory/agent-catalog";
import type { SectionActionRequest, ChatSectionProposal } from "./section-actions";
import type { ContextCandidate, ConversationContext } from "./conversation-context";


type HistoryReply = {rowId:string; sources:HistorySource[]};
export type AgentTurn = { sentAt?:string; /** The same message in the saved chat. */ rowId?:string; listing?:ChatListing; articleReadReport?:ChatArticleReadReport; noteSources?:ChatNoteSource[]; calendarSources?:import("../calendar/access").CalendarSource[]; historyReply?:HistoryReply; role: "user" | "assistant"; content: string; attachments?: ChatAttachment[];
  /** End of the owner's words, before any local notices appended for the model. */
  ownerTextChars?: number;
};
/** `notice` is shown to the user before the answer, e.g. why web search failed. */
/** `memory`: the records the answer was based on, shown under it («Из памяти»). */
export type DirectResult = { text: string; sources: string[]; requests: number; notice?: string;
  historySources?: HistorySource[]; historyCitations?: number[]; noteSources?:ChatNoteSource[];
  /** The attached photos were neither viewed nor used in a card this turn. */
  listing?: ChatListing;
  memory?: Array<UsedNote | ChatMemoryRef>; photoAction?: "model" | "import" | "prepare";
  taskState?: TaskState; proposalIds?: string[]; articleReadReport?: ChatArticleReadReport;
  correctionProposals?: readonly import("./note-correction").CorrectionProposal[];
  saveProposals?: readonly import("./save-file").SaveFileProposal[];
  calendarProposals?: readonly import("./calendar-change").CalendarProposal[]; calendarSources?: import("../calendar/access").CalendarSource[];
  exportProposal?: import("./knowledge-export").ExportProposal;
  moveProposal?: ChatMoveProposal; sectionProposal?: ChatSectionProposal; inboxApproval?: InboxTriageApproval; inboxTriageProposal?: InboxTriageProposal; duplicateMergeProposal?: VerifiedDuplicateMergeRequest; contextCandidate?: ContextCandidate };

/** An attached photo by its number from 1, or a photo saved with a note. */
/** A photo saved in a note that the local search found. The facts of the match
 * serve the current turn only, the chat keeps the plain reference. */
export type FoundPhoto = ChatMemoryRef & {addedAt?:string; similarity?:number};
export type PhotoSample = {photo:number} | {noteId:string; photoAttachmentId?:string};
export type WebRequest = { provider:import("./settings").SearchProvider; kind:"search"|"read"|"photo"; value:string };
export type DirectAgentOptions = {
  readSetup?:(feature:import("./tools/setup").SetupDestination)=>Promise<readonly {feature:string;state:string}[]>;
  /** Recheck a pending transfer against the same active, unlocked turn. */
  transferAvailable?: (kind?: import("./transfer-prompts").TransferKind) => boolean;
  /** One local decision for the exact external operation, never model arguments. */
  confirmWeb?: (request: WebRequest) => Promise<boolean>;
  settings: DirectAgentSettings;
  prompt: string;
  history: AgentTurn[];
  promptSentAt?: string;
  /** Re-read with fresh scoped permissions, preserving order. No default grant. */
  /** withheld: answers that match the query but must not be sent. */
  approvedHistory?: (query?:string,room?:number) => Promise<{rows:readonly HistoryExcerpt[]; incomplete?:boolean; more?:boolean; withheld?:number}>;
  refineHistory?: (query:string,nextPage?:boolean) => Promise<{evidence?:string; incomplete:boolean; more?:boolean; withheld?:string}>;
  /** Installed internally only after prior messages are actually selected. */
  verifyHistory?: () => Promise<void>;
  verifyPreviousReplies?: (replies:HistoryReply[])=>Promise<void>;
  /** One fresh set per turn, separate from the display limit on memory links. */
  verifyNotes?: (refs:ChatNoteSource[])=>Promise<void>;
  /** The notes behind an earlier answer as they are now; nothing for a closed or deleted one. */
  currentNotes?: (refs:readonly ChatNoteSource[])=>Promise<({source:ChatNoteSource;changed:boolean}|undefined)[]>;
  /** Undefined result until a count or page (including an empty one) is used. */
  verifyCatalog?: ()=>Promise<void>|undefined;
  noteSources?: ChatNoteSource[];
  /** Checked background references, separate from the model's H numbers. */
  historyDependencies?: HistorySource[];
  attachments?: ChatAttachment[];
  /** Restricted imports and document synthesis skip personal-memory prefetch. */
  skipLocalMemory?: boolean;
  taskState?: TaskState;
  onTaskState?: (state: TaskState) => void;
  pendingNotes?: Array<NoteProposal & { id: string; photoNumbers?: number[] }>;
  /** Links of the sources shown under earlier answers of this conversation,
   * newest answer first: «открой первую ссылку» means the first of them. */
  previousSources?: string[];
  signal?: AbortSignal;
  lookup: (query: string) => Promise<MemorySnippet[]>;
  /** Safe 9T2 read-only proposal; this callback NEVER writes a note. */
  previewCorrection?: (request:import("./note-correction").CorrectionRequest,sources:readonly ChatNoteSource[])=>
    Promise<import("./note-correction").CorrectionProposal|{rejected:import("./note-correction").CorrectionRejection}>;
  /** Counts and names of one file; no text leaves the phone and nothing is written. */
  previewExport?: (request:import("./knowledge-export").ExportRequest) =>
    Promise<import("./knowledge-export").ExportProposal|{rejected:import("./knowledge-export").ExportRejection}>;
  /** Present only when the owner opened the phone calendar to the assistant. */
  calendar?: {list:(period:import("../calendar/phone-calendar").CalendarPeriod,offset:number,limit:number)=>
    Promise<import("../calendar/phone-calendar").CalendarPage|{rejected:import("../calendar/phone-calendar").CalendarRejection}>;
    /** Checks a change and prepares its card. Nothing is written. */
    preview:(request:import("./calendar-change").CalendarRequest)=>ReturnType<typeof import("./calendar-change").previewCalendarChange>};
  /** Whether an earlier answer rests on a calendar closed to the assistant. */
  calendarsClosed?: (sources:readonly import("../calendar/access").CalendarSource[])=>boolean;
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
  /** Messages of this chat before the ones in `history`. */
  earlierMessages?: number;
  /** Names of the message's documents whose originals the app still holds, in message order. */
  messageDocuments?: readonly string[];
  /** Photos already placed in an open draft card. */
  draftedPhotos?: number[];
  /** Earlier messages of this chat had photos that are no longer at hand. */
  photosGone?: boolean;
  /** The owner's own texts for the model. They are not sources of an answer. */
  profileTexts?: readonly import("../local-memory/profile-texts").ProfileText[];
  draftIsActive?: (id:string)=>boolean;
  /** A one-request capability, rechecked immediately before serialization.
   * Neither the capability nor the images are tool results. */
  requestPhotoAccess?: (photos?:number[]) => Promise<(() => ChatAttachment[]) | undefined>;
  /** One photo for one picture search. Asks about this photo and this
   * recipient, then returns a copy without shooting data. For a note with
   * several photos and none chosen returns their ids and asks nothing; for a
   * closed or changed note the list is empty. */
  openPhotoForSearch?: (sample:PhotoSample,request:WebRequest) => Promise<string | {choose:string[]} | undefined>;
  /** The same one-request capability for photos of a note found in this turn.
   * Undefined when the note is closed, changed or has no such photo. */
  requestSavedPhotos?: (noteId:string,photoAttachmentId?:string) => Promise<{
    ids:string[]; otherIds:string[]; photos?:()=>ChatAttachment[];
  } | undefined>;
  /** Originals the owner may save outside PersAI: files of open notes and of this message. */
  saveFile?: {
    note: (id:string,version:number|undefined,attachmentId:string|null) =>
      Promise<import("./save-file").SaveFileProposal | import("./save-file").SaveFileChoice | undefined>;
    documents: readonly string[];
    message: (kind:"photo"|"document",number:number) => import("./save-file").SaveFileProposal | undefined;
  };
  /** The owner's connected Yandex Disk. `open` asks before a transfer; undefined is a refusal. */
  disk?: {
    list: (folder: string | null) => Promise<import("../yandex-disk/api").DiskListing>;
    readable: (file: import("../yandex-disk/api").DiskItem) => boolean;
    bind: (draftId:string, files:readonly import("../yandex-disk/api").DiskOriginal[]) => void;
    open: (file: import("../yandex-disk/api").DiskItem) => Promise<{file:ChatAttachment; allowed:()=>boolean} | {unreadable:string} | undefined>;
  };
  searchPhotos?: (query: {mode:"text"|"image";description:string;photo?:number}) => Promise<{
    text: string; memory: FoundPhoto[];
    /** Whether every open photo was compared, and how many of them. */
    coverage?: "complete" | "partial";
    compared?: number; total?: number;
    /** Closest matches are listed, further ones were cut off. */
    more?: boolean;
    photoAction?: "model" | "import" | "prepare";
  }>;
  /** Recheck access and record version before reading a source excerpt. */
  read?: (id: string, version: number, offset?: number, budget?: number) => Promise<Record<string, unknown>>;
  /** Earlier texts of the same current note. */
  readVersions?: (id:string,version:number,budget:number) =>
    ReturnType<typeof import("./memory").readApprovedVersions>;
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
  propose: (note: NoteProposal, photoNumbers?: number[], files?:readonly import("../yandex-disk/api").DiskOriginal[]) => string | void;
  /** Stage locally until a source-checked reply, without publishing or writing. */
  stageHistoryDraft?: (note:NoteProposal, photoNumbers?:number[], files?:readonly import("../yandex-disk/api").DiskOriginal[])=>string;
  /** Permitted destinations for the separately authorized import only. */
  sections?: MemorySection[];
  /** One encrypted dialogue label; never a memory-record ACL or an instruction to move notes. */
  context?: ConversationContext;
  /** Only ordinary user chat turns may ask the LLM to classify a dialogue. */
  contextClassificationEnabled?: boolean;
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

/** Stateless: the phone keeps the conversation, the service gets one checked turn. */
export async function runDirectAgent(options: DirectAgentOptions): Promise<DirectResult> {
  const historyInput = options.history.length;
  options=scopeAgentInputs(options);
  const scopedHistory = options.history.length;
  const { settings } = options;
  if (!settings.model || (!settings.apiKey && !anonymousLocalAllowed(settings))) throw new Error("Сначала настройте API-ключ и модель");
  // Validate the same complete turn before any lookup or provider-specific work.
  const prompt = options.prompt.trim();
  const attachments = checkedChatAttachments(options.attachments);
  if (!prompt && !attachments.length && !options.localPhotoCount) throw new Error("Введите вопрос");
  if (prompt.length > MAX_USER_PROMPT_CHARS) throw new Error("Сообщение слишком длинное. Разделите текст на части.");
  options = { ...options, prompt, attachments, noteSources:undefined, historyDependencies:undefined };
  // Only reintroduce a dependent answer after checking every underlying
  // record. Preserve independent messages even if an old source is gone.
  let removedByHistoryCheck=0;
  if(options.history.some(turn=>turn.noteSources || turn.calendarSources || turn.historyReply)) {
    const history:AgentTurn[]=[];
    const replies:HistoryReply[]=[];
    const verify=options.verifyPreviousReplies;
    // The model must not take a question for an unanswered one.
    const hide=()=>{
      const question=history.at(-1);
      if(question?.role==="user") history[history.length-1]={...question,ownerTextChars:question.ownerTextChars ?? question.content.length,
        content:question.content+"\n[Помощник ответил на это сообщение. Ответ скрыт от тебя, пользователь видит его выше.]"};
    };
    for(let turn of options.history) {
      if(turn.calendarSources && options.calendarsClosed?.(turn.calendarSources)!==false) { hide(); continue; }
      if(turn.noteSources) {
        if(!options.verifyNotes || !turn.noteSources.length) { hide(); continue; }
        try { await options.verifyNotes(turn.noteSources); }
        catch {
          const now=await options.currentNotes?.(turn.noteSources).catch(()=>undefined);
          if(!now?.length || !now.every(n=>n)) { hide(); continue; }
          const {articleReadReport:_ranges,...rest}=turn;
          turn={...rest,noteSources:now.map(n=>n!.source),
            content:turn.content.replace(/\[\[[SN]\d+:\d+-\d+\]\]/g,"")+(now.some(n=>n!.changed)
              ? "\n[Запись, на которой основан этот ответ, с тех пор изменилась. Сверь с её текущим текстом.]" : "")};
        }
      }
      if(turn.historyReply) {
        const reply=turn.historyReply;
        if(!verify || !settings.allowHistory || turn.role!=="assistant" || !reply.sources.length) {
          removedByHistoryCheck++;
          hide();
          continue;
        }
        try { await verify([reply]); } catch { removedByHistoryCheck++; hide(); continue; }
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
  return runCompatibleAgent(options);
}
