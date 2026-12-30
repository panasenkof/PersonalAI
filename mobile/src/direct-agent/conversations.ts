import { validSaveReceipt, type SaveFileProposal, type SaveFileReceipt } from "./save-file";
import { validCalendarReceipt, type CalendarProposal, type CalendarReceipt } from "./calendar-change";
import { calendarsClosed, parseCalendarSources, type CalendarSource } from "../calendar/access";
import { segmentSource, type NoteSource } from "../local-memory/types";
import { isRecordedInstant } from "../local-memory/temporal-claims";
import { HISTORY_PARTIAL, historyLinks } from "./history-sources";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { answerNotes, basisLost, historyMarks, visibleMessageText } from "./dialogue";
import { checkedChatAttachments, MAX_CHAT_FILES, type ChatAttachment } from "./chat-attachments";
import { parseConversationContext, parseContextChange, type ConversationContext, type ContextChange } from "./conversation-context";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { validCorrectionReceipt, type CorrectionProposal, type CorrectionReceipt } from "./note-correction";
import type { NoteProposal } from "./memory";
import { parseTaskState } from "./task-state";
import type { TaskState } from "./task-state";
import type { ArticleCoverageStatus } from "./article-read-coverage";
import { restoredProposal } from "./fact-tool";
import { validExportReceipt, type ExportProposal, type ExportReceipt } from "./knowledge-export";
import { validMoveProposal, validMoveReceipt, type ChatMoveProposal, type ChatMoveReceipt } from "./move-proposal";
import type { InboxTriageApproval } from "./inbox-triage";
import type { InboxTriageProposal } from "./inbox-triage-proposal";
import type { VerifiedDuplicateMergeRequest } from "./duplicate-merge-gate";
import { validDuplicateMergeReceipt, type DuplicateMergeReceipt } from "./duplicate-merge-actions";
import { validInboxTriageReceipt, type InboxTriageReceipt } from "./inbox-triage-actions";
import { validSectionProposal, validSectionReceipt, type ChatSectionProposal, type ChatSectionReceipt } from "./section-actions";

function noteRange(r:any) {
  if(r && Number.isSafeInteger(r.startChar) && Number.isSafeInteger(r.endChar) && r.startChar>=0 &&
    r.endChar>r.startChar && r.endChar-r.startChar<=6000) return {startChar:r.startChar,endChar:r.endChar};
}
// originRowId is local to automatic history selection. It never grants
// access or changes the validity check for a user-confirmed action.
export type ChatNoteSource = NoteSource & {originRowId?:string};

// An empty list means the row has lost its source proof. Never downgrade it
// into an unrestricted reply by ignoring malformed/missing records.
function parseNoteSources(raw:unknown):ChatNoteSource[] {
  if(!Array.isArray(raw)) return [];
  const result:ChatNoteSource[]=[];
  for(const item of raw) {
    if(!item || typeof item.id!=="string" || !item.id || item.id.length>128 ||
      !Number.isSafeInteger(item.version) || item.version<1) return [];
    const segment=segmentSource(item.segment);
    if("segment" in item && !segment) return [];
    const origin=item.originRowId;
    if(origin!==undefined && (typeof origin!=="string" || !origin || origin.length>128)) return [];
    result.push({id:item.id,version:item.version,...(segment?{segment}:{}),...(origin?{originRowId:origin}:{})});
  }
  return result;
}

/** `memory`: records the answer used, with how each was found («Из памяти»). */
export type ChatMemoryRef = Partial<NoteSource> & { id: string; title: string; section?: string; via: "search" | "rewrite" | "assistant"; photo?: boolean; photoAttachmentId?: string };
export type DialogueSummaryOrigin = {
  scope: "last10" | "all"; includedRows: number; totalRows: number;
  omittedAttachments: number; sourceChars: number; parts: number;
  firstRowId: string; lastRowId: string; model: string; provider: string; createdAt: string;
};
/** Read compatibility only: builds up to 884 stored a separate article shortlist.
 * Its handles still number the S references of those saved answers. */
export type ChatArticlePage = { selected: Array<{id:string;version:number}> };
/** Historical snapshot of canonical reads in one answer, NOT proof of current access.
 * Source text remains in versioned SQLCipher notes; links recheck ACL on opening. */
export type ChatArticleReadReport = {
  kind:"selected_saved_note_reads"|"cited_note_reads"; selectedCount:number;
  entries:Array<{selectedIndex:number;id:string;version:number;status:ArticleCoverageStatus;
    verifiedChars:number;totalChars?:number;title?:string;
    /** Merged non-overlapping UTF-16 offsets from actual canonical reads.
     * Older answer reports may lack ranges and therefore cannot make inline links. */
    textRanges?:Array<{startChar:number;endChar:number}>;
    ranges?:Array<{startChar:number;endChar:number}>}>;
};
/** Conditions of the last note list behind an answer. The model continues or
 * drops it itself. They never authorize a read, a new list is always run. */
export type ChatListing = { conditions:Record<string,string|boolean|string[]>; received:number; hasMore:boolean };
export function parseListing(value:unknown):ChatListing|undefined {
  const v=value as ChatListing|undefined;
  if(!v || typeof v!=="object" || !v.conditions || typeof v.conditions!=="object" || Array.isArray(v.conditions) ||
    !Number.isSafeInteger(v.received) || v.received<1 || typeof v.hasMore!=="boolean")return;
  const entries=Object.entries(v.conditions);
  const text=(x:unknown)=>typeof x==="string" && x.length<=200;
  if(entries.length>20 || !entries.every(([key,x])=>/^[A-Za-z]{1,40}$/.test(key) &&
    (typeof x==="boolean" || text(x) || (Array.isArray(x) && x.length<=12 && x.every(text)))))return;
  return {conditions:Object.fromEntries(entries),received:v.received,hasMore:v.hasMore};
}
export type ChatRow = { listing?: ChatListing; id: string; role: "user" | "assistant" | "info"; text: string; sentAt?: string; photoCount?: number; error?: boolean; photoAction?: "model" | "import" | "prepare"; sources?: string[]; memory?: ChatMemoryRef[]; attachments?: ChatAttachment[]; dialogueSummary?: DialogueSummaryOrigin; articlePage?: ChatArticlePage; articleReadReport?: ChatArticleReadReport;
  /** A proposal answer has its own save action, including after reload. */
  memoryProposal?: boolean;
  /** Independent cards may coexist. Recheck the selected object and current rights at the click. */
  correctionProposals?: readonly CorrectionProposal[]; correctionReceipts?: readonly CorrectionReceipt[];
  /** The composition of a file is never restored; a receipt is only a mark. */
  exportProposal?: ExportProposal; exportReceipt?: ExportReceipt;
  saveProposals?: readonly SaveFileProposal[]; saveReceipts?: readonly SaveFileReceipt[];
  /** Cards are not restored. A receipt keeps the fields that undo compares. */
  calendarProposals?: readonly CalendarProposal[]; calendarReceipts?: readonly CalendarReceipt[];
  moveProposal?: ChatMoveProposal; moveReceipt?: ChatMoveReceipt;
  sectionProposal?: ChatSectionProposal; sectionReceipt?: ChatSectionReceipt; inboxApproval?: InboxTriageApproval;
  /** Permission and suggestion cards are in-memory; only the undo receipt survives reload. */
  inboxTriageProposal?: InboxTriageProposal; inboxTriageReceipt?: InboxTriageReceipt;
  /** Merge candidate authority is never restored; a receipt is only an undo token. */
  duplicateMergeProposal?: VerifiedDuplicateMergeRequest; duplicateMergeReceipt?: DuplicateMergeReceipt;
  /** A private Inbox result is displayed locally but never replayed to a future model. */
  inboxTriageResult?: boolean; contextChange?: ContextChange;
  /** A derived answer remains local even if no valid source links survive. */
  historySources?: HistorySource[]; noteSources?: ChatNoteSource[];
  /** Calendars whose events the answer rests on, never sent to a model. */
  calendarSources?: CalendarSource[];
  /** Valid links can still be opened locally if another dependency was lost. */
  incompleteHistorySources?:true;
  /** One-based, render-only positions. Missing only on old rows that showed all links. */
  historyCitations?:number[] };
const VIA = new Set(["search", "rewrite", "assistant"]);
export type ChatDraft = NoteProposal & { id: string; historyAnswerId?:string;
  textSource?:true; photos?:{count:number; originals:number} };
export type SavedConversation = {
  excludeFromHistory?: true;
  id: string; title: string; createdAt: string; updatedAt: string;
  attachments?: ChatAttachment[]; rows: ChatRow[]; drafts: ChatDraft[]; question: string; interrupted?: boolean; taskState?: TaskState;
  context?: ConversationContext;
};
/** Local selection only. Reads do not grant display or model access. The caller
 * supplies the currently permitted conversations, never an LLM-supplied scope. */
export type HistoryReadScope = {
  currentId:string;
  conversationIds:readonly string[];
  versions?:ReadonlyMap<string,string>;
  signal:AbortSignal;
  canRead:(profile:string,conversationId:string,rowId?:string)=>boolean;
};
/** A local reference contains no quote, permission, title or inferred date. */
export type HistorySource = {
  conversationId:string; rowId:string; role:"user"|"assistant"; version:string;
  /** Local to the replay window, just like ChatNoteSource.originRowId. */
  originRowId?:string;
};
export type HistoryExcerpt = HistorySource & {text:string; sentAt?:string; truncated?:true; startChar?:number;
  /** Local checks behind an old answer. Never sent to a model. */
  noteSources?:ChatNoteSource[]; historySources?:HistorySource[];
  marks?:import("./dialogue").HistoryMark[]};
/** An old answer that must not be sent. Its text only decides whether it matches a search. */
export type WithheldReply = {conversationId:string; text:string};
export type HistoryPage = {excerpts:HistoryExcerpt[]; incomplete:boolean; withheld?:WithheldReply[]};

export interface ConversationRepository {
  readHistory?(scope:HistoryReadScope):AsyncGenerator<HistoryPage>;
  readHistorySource?(scope:HistoryReadScope,source:HistorySource):Promise<HistoryExcerpt|undefined>;
  readHistorySources?(scope:HistoryReadScope,sources:readonly HistorySource[]):Promise<HistoryExcerpt[]>;
  load(): Promise<SavedConversation[]>;
  save(conversation: SavedConversation): Promise<void>;
  remove(id: string): Promise<void>;
  /** Includes unreadable chats, which have no id in the interface. */
  removeAll?(assertActive: () => void): Promise<void>;
}

const ROLES = new Set(["user", "assistant", "info"]);

/** Reads one stored conversation, keeping every intact message. A damaged
 * message or proposal is dropped; a conversation without its identity is
 * unreadable and returns null. One bad record never hides the others. */
export function parseConversation(json: string): SavedConversation | null {
  let value: any;
  try { value = JSON.parse(json); } catch { return null; }
  if (!value || typeof value !== "object" || typeof value.id !== "string" || !value.id ||
      typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") return null;
  try {
    checkedChatAttachments(value.attachments);
    for (const row of value.rows || []) checkedChatAttachments(row?.attachments);
  } catch { return null; } // Keep the unreadable snapshot in SQLCipher for recovery.
  const rows: ChatRow[] = (Array.isArray(value.rows) ? value.rows : []).flatMap((r: any): ChatRow[] => {
    if (!r || typeof r.id !== "string" || typeof r.text !== "string" || !ROLES.has(r.role)) return [];
    // Build 833 stored a technical coverage notification as a chat row.
    if (r.role==="info" && !r.error && r.text===HISTORY_PARTIAL) return [];
    const sources = Array.isArray(r.sources) ? r.sources.filter((url: unknown) => typeof url === "string" && url.startsWith("https://")) : undefined;
    // Photos have their own result budget. A cited note must not disappear
    // when the same answer is reopened from the encrypted snapshot.
    let photoCount=0;
    const memory = Array.isArray(r.memory) ? r.memory.filter((m: any) => m && typeof m.id === "string" && typeof m.title === "string" && VIA.has(m.via))
      .filter((m:any)=>!("segment" in m) || (segmentSource(m.segment) && !m.photo &&
        Number.isSafeInteger(m.version) && m.version>0 && noteRange(m.range) &&
        m.range.endChar<=6000 && m.range.endChar-m.range.startChar<=4000))
      .filter((m:any)=>m.photo!==true || ++photoCount<=40)
      .map((m: any) => ({ id: m.id, title: m.title.slice(0, 160), via: m.via,
          ...(Number.isSafeInteger(m.version) && m.version>0 ? {version:m.version,...(noteRange(m.range)?{range:noteRange(m.range)}:{})} : {}),
          ...(m.segment ? {segment:segmentSource(m.segment)} : {}),
          ...(m.photo === true ? { photo: true } : {}), ...(typeof m.photoAttachmentId === "string" && /^[A-Za-z0-9-]{1,128}$/.test(m.photoAttachmentId) ? { photoAttachmentId: m.photoAttachmentId } : {}), ...(typeof m.section === "string" ? { section: m.section.slice(0, 60) } : {}) })) : undefined;
    const selected=r.articlePage?.selected;
    const articlePage: ChatArticlePage | undefined = r.role==="assistant" && r.articlePage ? {
      selected:Array.isArray(selected) && selected.length<=24 &&
        selected.every((n:any)=>n && typeof n.id==="string" && /^[A-Za-z0-9:_-]{1,128}$/.test(n.id) &&
          Number.isSafeInteger(n.version) && n.version>0) &&
        new Set(selected.map((n:any)=>n.id)).size===selected.length
        ? selected.map((n:any)=>({id:n.id,version:n.version})) : [],
    } : undefined;
    // Do not trust serialized report pointers/counts. A report is valid only if
    // it maps one-to-one onto the same assistant row's validated selection.
    const rr = r.articleReadReport;
    const refs=r.role==="assistant" && "noteSources" in r ? parseNoteSources(r.noteSources):undefined;
    const ordinary=rr?.kind==="cited_note_reads" && Array.isArray(rr.entries) &&
      rr.entries.length>0 && refs && rr.entries.length<=refs.length &&
      new Set(rr.entries.map((e:any)=>e?.id)).size===rr.entries.length;
    const handles=ordinary ? rr.entries.map((e:any)=>refs?.find(n=>!n.originRowId && !n.segment &&
      n.id===e?.id && n.version===e?.version)) :
      rr?.kind==="selected_saved_note_reads" ? articlePage?.selected : undefined;
    const validStatuses = new Set<ArticleCoverageStatus>([
      "unread","partial_saved_note","complete_saved_note_text","link_only",
      "empty_saved_note","not_available_or_stale",
    ]);
    const validatedReportEntries: ChatArticleReadReport["entries"]|undefined =
      r.role==="assistant" && handles?.length &&
      Number.isSafeInteger(rr.selectedCount) && rr.selectedCount===handles.length &&
      Array.isArray(rr.entries) && rr.entries.length===rr.selectedCount &&
      rr.entries.every((e:any,i:number)=>{
        const selectedHandle=handles[i];
        if(!selectedHandle || (ordinary && (!e?.ranges?.length ||
          !["complete_saved_note_text","partial_saved_note"].includes(e.status))))return false;
        const full=e?.status==="complete_saved_note_text" ||
          e?.status==="empty_saved_note";
        const unknown=e?.status==="unread" || e?.status==="not_available_or_stale";
        const rs=e?.ranges;
        const rangesValid=rs===undefined || (
          Array.isArray(rs) && rs.length<=128 &&
          (e.totalChars===undefined ? rs.length===0 : rs.every((range:any,j:number)=>
            range && Number.isSafeInteger(range.startChar) &&
            Number.isSafeInteger(range.endChar) && range.startChar>=0 &&
            range.endChar>range.startChar && range.endChar<=e.totalChars &&
            (j===0 || rs[j-1].endChar<range.startChar))) &&
          rs.reduce((sum:number,range:any)=>sum+range.endChar-range.startChar,0)===e.verifiedChars &&
          (!unknown || rs.length===0) &&
          (!full || (e.totalChars===0 ? rs.length===0 :
            rs.length===1 && rs[0].startChar===0 && rs[0].endChar===e.totalChars))
        );
        const text=e?.textRanges;
        const textValid=text===undefined || (!unknown && Number.isSafeInteger(e.totalChars) &&
          Array.isArray(text) && text.length<=128 && text.every((s:any,j:number)=>
            s && Number.isSafeInteger(s.startChar) && Number.isSafeInteger(s.endChar) &&
            s.startChar>=0 && s.startChar<s.endChar && s.endChar<=e.totalChars &&
            (j===0||text[j-1].endChar<s.startChar)));
        return e && rangesValid && textValid && e.selectedIndex===i && e.id===selectedHandle.id &&
          e.version===selectedHandle.version && validStatuses.has(e.status) &&
          Number.isSafeInteger(e.verifiedChars) && e.verifiedChars>=0 &&
          e.verifiedChars<=2_000_000 &&
          (e.totalChars===undefined || (Number.isSafeInteger(e.totalChars) &&
            e.totalChars>=0 && e.totalChars<=2_000_000)) &&
          (!unknown || (e.verifiedChars===0 && e.totalChars===undefined)) &&
          (!full || (e.totalChars!==undefined && e.verifiedChars===e.totalChars)) &&
          (e.status!=="link_only" || (e.verifiedChars>0 && e.totalChars!==undefined && e.verifiedChars<=e.totalChars)) &&
          (e.status!=="partial_saved_note" || (e.totalChars!==undefined &&
            e.verifiedChars>0 && e.verifiedChars<e.totalChars)) &&
          (e.title===undefined || (typeof e.title==="string" && e.title.length<=160));
      })
      ? rr.entries.map((e:any)=>({selectedIndex:e.selectedIndex,id:e.id,version:e.version,
          status:e.status,verifiedChars:e.verifiedChars,
          ...(e.totalChars!==undefined?{totalChars:e.totalChars}:{}),
          ...(e.title?{title:e.title}:{}),
          ...(e.textRanges!==undefined ? {textRanges:e.textRanges.map((range:any)=>({
            startChar:range.startChar,endChar:range.endChar,
          }))} : {}),
          ...(e.ranges!==undefined ? {ranges:e.ranges.map((range:any)=>({
            startChar:range.startChar,endChar:range.endChar,
          }))} : {}),
        })) : undefined;
    const articleReadReport:ChatArticleReadReport|undefined = validatedReportEntries ?
      {kind:rr.kind,selectedCount:rr.selectedCount,entries:validatedReportEntries} : undefined;
    const d = r.dialogueSummary;
    const dialogueSummary: DialogueSummaryOrigin | undefined = r.role === "assistant" && d &&
      (d.scope === "all" || d.scope === "last10") &&
      [d.includedRows,d.totalRows,d.omittedAttachments,d.sourceChars,d.parts]
        .every(n => Number.isSafeInteger(n) && n >= 0 && n <= 240_000) &&
      typeof d.firstRowId === "string" && d.firstRowId.length <= 128 &&
      typeof d.lastRowId === "string" && d.lastRowId.length <= 128 &&
      typeof d.model === "string" && d.model.length <= 200 &&
      typeof d.provider === "string" && d.provider.length <= 100 &&
      typeof d.createdAt === "string" && d.createdAt.length <= 40 ? {
        scope:d.scope,includedRows:d.includedRows,totalRows:d.totalRows,
        omittedAttachments:d.omittedAttachments,sourceChars:d.sourceChars,parts:d.parts,
        firstRowId:d.firstRowId,lastRowId:d.lastRowId,
        model:d.model,provider:d.provider,createdAt:d.createdAt,
      } : undefined;
    const sectionProposal=r.role==="assistant"&&validSectionProposal(r.sectionProposal)
      ? {...r.sectionProposal} as ChatSectionProposal : undefined;
    const sectionReceipt=r.role==="assistant"&&!sectionProposal&&validSectionReceipt(r.sectionReceipt)
      ? {...r.sectionReceipt} as ChatSectionReceipt : undefined;
    const moveProposal=r.role==="assistant"&&validMoveProposal(r.moveProposal)
      ? {...r.moveProposal} as ChatMoveProposal : undefined;
    const moveReceipt=r.role==="assistant"&&!moveProposal&&validMoveReceipt(r.moveReceipt)
      ? {...r.moveReceipt} as ChatMoveReceipt : undefined;
    const duplicateMergeReceipt=r.role==="assistant"&&validDuplicateMergeReceipt(r.duplicateMergeReceipt)
      ? {...r.duplicateMergeReceipt} as DuplicateMergeReceipt : undefined;
    const inboxTriageReceipt=r.role==="assistant"&&validInboxTriageReceipt(r.inboxTriageReceipt)
      ? {...r.inboxTriageReceipt} as InboxTriageReceipt : undefined;
    const history=r.role==="assistant" && "historySources" in r
      ? Array.isArray(r.historySources) ? historyLinks(r.historySources) : [] : undefined;
    // Never shift a chosen position onto a neighbour if a damaged link was discarded.
    const historyCitations=history && "historyCitations" in r
      ? history.length && history.length===r.historySources.length && Array.isArray(r.historyCitations)
        ? history.map((_,i)=>i+1).filter(index=>r.historyCitations.includes(index)) : []
      : undefined;
    // Earlier versions kept the only receipt under correctionReceipt.
    const correctionReceipts:CorrectionReceipt[]=r.role==="assistant"
      ? (Array.isArray(r.correctionReceipts)?r.correctionReceipts:[r.correctionReceipt])
        // A saved edit has its own undo right, independent of today's proposal limit.
        .filter(validCorrectionReceipt).map((x:CorrectionReceipt)=>({...x})) : [];
    const saveReceipts=r.role==="assistant" && Array.isArray(r.saveReceipts)
      ? r.saveReceipts.filter(validSaveReceipt).map(({name,place}:SaveFileReceipt)=>({name,place})) : [];
    const calendarReceipts:CalendarReceipt[]=r.role==="assistant" && Array.isArray(r.calendarReceipts)
      ? r.calendarReceipts.filter(validCalendarReceipt) : [];
    const calendarSources=r.role==="assistant" ? parseCalendarSources(r.calendarSources) : undefined;
    const listing=r.role==="assistant" ? parseListing(r.listing) : undefined;
    return [{ id: r.id, role: r.role, text: r.text,
      ...(listing ? {listing} : {}),
      ...(isRecordedInstant(r.sentAt) ? {sentAt:r.sentAt} : {}),
      // Preserve the restriction even if every link is obsolete or malformed.
      ...(refs ? {noteSources:refs} : {}),
      ...(calendarSources ? {calendarSources} : {}),
      ...(history ? {historySources:history} : {}),
      ...(history && (r.incompleteHistorySources || history.length!==r.historySources?.length)
        ? {incompleteHistorySources:true as const} : {}),
      ...(historyCitations ? {historyCitations} : {}),
      ...(r.role === "user" && Number.isInteger(r.photoCount) && r.photoCount > 0 &&
          r.photoCount <= MAX_CHAT_FILES ? {photoCount:r.photoCount} : {}),
      ...(r.error === true && r.role === "info" ? { error: true } : {}), ...(["model","import","prepare"].includes(r.photoAction) ? {photoAction:r.photoAction} : {}), ...(r.attachments?.length ? {attachments:checkedChatAttachments(r.attachments)} : {}), ...(sources?.length ? { sources } : {}), ...(memory?.length ? { memory } : {}), ...(articlePage ? {articlePage} : {}), ...(articleReadReport ? {articleReadReport} : {}), ...(dialogueSummary ? {dialogueSummary} : {}),
      ...(correctionReceipts.length?{correctionReceipts}:{}),...(calendarReceipts.length?{calendarReceipts}:{}),
      ...(r.role==="assistant"&&validExportReceipt(r.exportReceipt)?{exportReceipt:{exported:r.exportReceipt.exported,...(r.exportReceipt.place==="disk"?{place:"disk" as const}:{})}}:{}),
      ...(saveReceipts.length?{saveReceipts}:{}),
      ...(moveProposal?{moveProposal}:{}),...(moveReceipt?{moveReceipt}:{}),
      ...(sectionProposal?{sectionProposal}:{}),...(sectionReceipt?{sectionReceipt}:{}),
      ...(inboxTriageReceipt?{inboxTriageReceipt}:{}),
      ...(duplicateMergeReceipt?{duplicateMergeReceipt}:{}),
      ...(r.role==="assistant" && r.memoryProposal===true ? {memoryProposal:true} : {}),
      ...(r.role==="assistant"&&r.inboxTriageResult===true?{inboxTriageResult:true}:{}),
      ...(r.role === "assistant" && parseContextChange(r.contextChange) ? {contextChange:parseContextChange(r.contextChange)} : {}) }];
  });
  const drafts: ChatDraft[] = (Array.isArray(value.drafts) ? value.drafts : []).filter((d: any) =>
    d && typeof d.id === "string" && typeof d.title === "string" && typeof d.body === "string")
    .map((d: any) => {
      // Re-validate the stored proposal exactly like a fresh one from the model.
      // Re-validated, not looked up again: the section was resolved when proposed.
      const proposal = restoredProposal(d);
      const photos = d.photos;
      return { id: d.id, title: d.title, body: d.body, ...proposal,
        ...("historyAnswerId" in d ? {historyAnswerId:typeof d.historyAnswerId==="string" ? d.historyAnswerId : ""} : {}),
        ...(d.textSource===true ? {textSource:true as const} : {}),
        ...(Number.isInteger(photos?.count) && photos.count>0 && photos.count<=MAX_CHAT_FILES &&
          Number.isInteger(photos.originals) && photos.originals>=0 && photos.originals<=photos.count
          ? {photos:{count:photos.count,originals:photos.originals}} : {}),
        ...(d.titleCheck === true ? {titleCheck:true as const} : {}),
        // Drafts of earlier versions: a date or a name left behind by an edited text is not saved.
        ...(d.reviewDate === true ? {date:undefined} : {}),
        ...(d.reviewPerson === true ? {person:undefined} : {}) };
    });
  return {
    id: value.id, title: typeof value.title === "string" && value.title ? value.title : "Диалог",
    createdAt: value.createdAt, updatedAt: value.updatedAt, rows, drafts, ...(value.attachments?.length ? {attachments:checkedChatAttachments(value.attachments)} : {}),
    ...(value.excludeFromHistory!=null && value.excludeFromHistory!==false ? {excludeFromHistory:true as const} : {}),
    question: typeof value.question === "string" ? value.question : "",
    ...(parseConversationContext(value.context) ? {context:parseConversationContext(value.context)} : {}),
    ...(parseTaskState(value.taskState) ? { taskState: parseTaskState(value.taskState) } : {}),
    ...(value.interrupted === true ? { interrupted: true } : {}),
  };
}

// Local read ceiling, not a provider context allowance. Reject oversized
// snapshots inside SQLite before they can cross the device bridge.
// An old chat may keep whole photos and files in its messages. The search does
// not use them, so without them the chat is no longer too large.
const LIGHT_SNAPSHOT_SQL = "(SELECT json_set(json_remove(snapshot_json,'$.attachments','$.drafts'),'$.rows',json(json_group_array(json(CASE type WHEN 'object' THEN json_remove(value,"+
  Array.from({length:MAX_CHAT_FILES},(_,i)=>`'$.attachments[${i}].data'`).join(",")+") ELSE 'null' END)))) FROM json_each(snapshot_json,'$.rows'))";
const HISTORY_PAGE_SIZE = 4;
const HISTORY_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const DIGEST_BATCH_SIZE = 24;
type HistorySnapshot = {id:string; updated_at:string; snapshot:string|null};

/** Old records did not have per-message timestamps. A conversation timestamp
 * is only a seek key. Only an answer on private notes stays out, the rest goes with marks. */
async function readHistorySnapshot(source:HistorySnapshot,scope:HistoryReadScope,profile:string,
  page:HistoryPage,opening?:HistorySource) {
  let snapshot;
  try { snapshot = source.snapshot && JSON.parse(source.snapshot); }
  catch { page.incomplete=true; return; }
  if (!snapshot || snapshot.id!==source.id || !Array.isArray(snapshot.rows) ||
      typeof snapshot.createdAt!=="string" || snapshot.updatedAt!==source.updated_at) {
    page.incomplete=true;
    return;
  }
  if (scope.versions && scope.versions.get(source.id)!==source.updated_at) return;
  if (snapshot.excludeFromHistory!=null && snapshot.excludeFromHistory!==false) return;
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const row of snapshot.rows) {
    if (typeof row?.id!=="string") continue;
    if (seen.has(row.id)) repeated.add(row.id);
    seen.add(row.id);
  }
  const pending:Promise<HistoryExcerpt>[]=[];
  // Rows go from the last to the first, so a hidden answer comes before its question.
  let hiddenAnswer=false;
  for (let i=snapshot.rows.length-1; i>=0; i--) {
    if (scope.signal.aborted) return;
    const row = snapshot.rows[i];
    if (opening && row?.id!==opening.rowId) continue;
    if (!row || typeof row.id!=="string" || !row.id || row.id.length>128 || repeated.has(row.id) ||
        typeof row.text!=="string" || !row.text.trim() ||
        !scope.canRead(profile,source.id,row.id)) continue;
    // The answer may cite notes with its own row as their origin. Here they are
    // direct dependencies of the excerpt.
    const notes=row.role==="assistant" && "noteSources" in row
      ? parseNoteSources(row.noteSources).map(({originRowId:_origin,...note})=>note) : undefined;
    // Links that can still be read keep their check. A damaged list is marked.
    // Origins belong to the old chat.
    const history=row.role==="assistant" && Array.isArray(row.historySources)
      ? historyLinks(row.historySources).map(({originRowId:_origin,...link})=>link) : undefined;
    if (row.role!=="user" && row.role!=="assistant") continue;
    const calendars=row.role==="assistant" ? parseCalendarSources(row.calendarSources) : undefined;
    // The review of «Входящие» rests on private notes and keeps no list of them.
    if (row.role==="assistant" && (row.inboxTriageResult || (calendars && calendarsClosed(profile,calendars)))) {
      if (!opening) (page.withheld ??= []).push({conversationId:source.id,text:row.text});
      hiddenAnswer=true;
      continue;
    }
    const marks=historyMarks(row);
    const refs=row.role==="assistant" ? answerNotes(row,notes,true) : [];
    if (basisLost(row,refs,!!history?.length && history.length===row.historySources.length && !row.incompleteHistorySources))
      marks.push("basis_lost");
    if (row.role==="user") {
      if (hiddenAnswer) marks.push("answer_hidden");
      hiddenAnswer=false;
    }
    // Hash the entire original, including any text beyond the excerpt. A
    // change to unrelated drafts or the chat's sort timestamp does not matter.
    // Keep the original digest for undated rows so old citations still open.
    const sentAt=isRecordedInstant(row.sentAt) ? row.sentAt : undefined;
    pending.push(digestStringAsync(CryptoDigestAlgorithm.SHA256,
      JSON.stringify([profile,source.id,row.id,row.role,row.text,...(sentAt ? [sentAt] : []),
        ...(history ? [history,notes] : [])])).then(version=>({
        conversationId:source.id,rowId:row.id,role:row.role,version,
        ...(sentAt ? {sentAt} : {}),
        text:visibleMessageText(row),
        ...(refs.length ? {noteSources:refs} : {}),
        ...(marks.length ? {marks} : {}),
        ...(history?.length ? {historySources:history} : {}),
      })));
    if (!opening && pending.length===DIGEST_BATCH_SIZE)
      page.excerpts.push(...await Promise.all(pending.splice(0)));
  }
  for (const item of await Promise.all(pending)) {
    if (opening && (opening.version!==item.version || opening.role!==item.role)) continue;
    page.excerpts.push(item);
  }
}

async function* readHistory(profile:string,scope:HistoryReadScope,opening?:HistorySource):AsyncGenerator<HistoryPage> {
  const {currentId,signal,canRead} = scope;
  const active = ()=>!signal.aborted && localMemorySessionUnlocked();
  if (!active() || !currentId) return;
  // The iterator owns the continuation. A new task cannot supply a cursor
  // from another profile. Recheck permissions before each page and after IO.
  const allowed = new Set<string>();
  for (const id of scope.conversationIds) {
    if (!active()) return;
    if (opening && id!==opening.conversationId) continue;
    if (!id || id.length>128 || id===currentId || allowed.has(id) || !canRead(profile,id)) continue;
    allowed.add(id);
  }
  let cursor:Pick<HistorySnapshot,"id"|"updated_at"> | undefined;
  while (active() && allowed.size) {
    const page:HistoryPage = {excerpts:[],incomplete:false};
    const batch:HistorySnapshot[] = await withLocalMemoryDatabase(profile,async db=>{
      const ids = [...allowed].filter(id=>canRead(profile,id));
      if (!active() || !ids.length) return [];
      return db.getAllAsync<HistorySnapshot>(
        "SELECT id,updated_at,CASE WHEN length(CAST(snapshot AS BLOB))<=? THEN snapshot END AS snapshot FROM ("+
        "SELECT id,updated_at,CASE WHEN length(CAST(snapshot_json AS BLOB))<=? THEN snapshot_json "+
        "WHEN json_valid(snapshot_json) THEN "+LIGHT_SNAPSHOT_SQL+" END AS snapshot "+
        "FROM direct_conversations WHERE id IN (SELECT value FROM json_each(?)) "+
        (cursor ? "AND (updated_at<? OR (updated_at=? AND id>?)) " : "")+
        "ORDER BY updated_at DESC,id ASC LIMIT ?) ORDER BY updated_at DESC,id ASC",
        [HISTORY_SNAPSHOT_BYTES,HISTORY_SNAPSHOT_BYTES,JSON.stringify(ids),...(cursor?[cursor.updated_at,cursor.updated_at,cursor.id]:[]),HISTORY_PAGE_SIZE]);
    });
    if (!active() || !batch.length) return;
    for (const item of batch) {
      allowed.delete(item.id);
      if (!active()) return;
      if (canRead(profile,item.id)) await readHistorySnapshot(item,scope,profile,page,opening);
    }
    const last = batch[batch.length-1];
    cursor = {id:last.id,updated_at:last.updated_at};
    if (!active()) return;
    page.excerpts=page.excerpts.filter(item=>canRead(profile,item.conversationId) &&
      canRead(profile,item.conversationId,item.rowId));
    if (page.withheld) page.withheld=page.withheld.filter(item=>canRead(profile,item.conversationId));
    if (active() && (page.excerpts.length || page.incomplete || page.withheld?.length)) yield page;
    if (batch.length<HISTORY_PAGE_SIZE) return;
  }
}

/** No plaintext files or SecureStore-sized chat blobs: full messages, sources
 * and pending note proposals use the existing per-profile SQLCipher database.
 * Unreadable records stay in the database untouched and are only reported. */
export function conversationRepository(profile: string, onSkipped?: (count: number) => void) {
  return {
    readHistory:(scope:HistoryReadScope)=>readHistory(profile,scope),
    async readHistorySource(scope:HistoryReadScope,source:HistorySource) {
      for await (const page of readHistory(profile,scope,source)) return page.excerpts[0];
    },
    // Revalidate all pages before each transfer, once per chat instead of once
    // per citation. The caller checks the full version and the exact excerpt.
    async readHistorySources(scope:HistoryReadScope,sources:readonly HistorySource[]) {
      const requested=new Map<string,Set<string>>();
      for (const {conversationId,rowId} of sources) {
        if (!requested.has(conversationId)) requested.set(conversationId,new Set());
        requested.get(conversationId)!.add(rowId);
      }
      const rows:HistoryExcerpt[]=[];
      const canRead:HistoryReadScope["canRead"]=(owner,id,rowId)=>
        requested.has(id) && (!rowId || requested.get(id)!.has(rowId)) && scope.canRead(owner,id,rowId);
      for await (const page of readHistory(profile,{...scope,canRead})) rows.push(...page.excerpts);
      return rows;
    },
    load: () => withLocalMemoryDatabase(profile, async db => {
      const rows = await db.getAllAsync<{ snapshot_json: string }>(
        "SELECT snapshot_json FROM direct_conversations ORDER BY updated_at DESC, id",
      );
      const parsed = rows.map(row => parseConversation(row.snapshot_json));
      const conversations = parsed.filter((c): c is SavedConversation => c !== null);
      onSkipped?.(parsed.length - conversations.length);
      return conversations;
    }),
    save: conversation => withLocalMemoryDatabase(profile, async db => {
      await db.runAsync(
        `INSERT INTO direct_conversations(id,title,snapshot_json,created_at,updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`,
        [conversation.id, conversation.title, JSON.stringify(conversation), conversation.createdAt, conversation.updatedAt],
      );
    }),
    remove: id => withLocalMemoryDatabase(profile, async db => {
      await db.runAsync("DELETE FROM direct_conversations WHERE id=?", [id]);
    }),
    removeAll: assertActive => withLocalMemoryDatabase(profile, async db => {
      assertActive();
      await db.runAsync("DELETE FROM direct_conversations");
    }),
  } satisfies ConversationRepository;
}
