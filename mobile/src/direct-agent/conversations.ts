import { checkedChatAttachments, MAX_CHAT_FILES, type ChatAttachment } from "./chat-attachments";
import { parseConversationContext, parseContextChange, type ConversationContext, type ContextChange } from "./conversation-context";
import { withLocalMemoryDatabase } from "../local-memory/storage";
import type { NoteProposal } from "./memory";
import { parseTaskState } from "./task-state";
import type { TaskState } from "./task-state";
import type { ArticleCoverageStatus } from "./article-read-coverage";
import { restoredProposal } from "./fact-tool";
import { validMoveProposal, validMoveReceipt, type ChatMoveProposal, type ChatMoveReceipt } from "./move-proposal";
import type { InboxTriageApproval } from "./inbox-triage";
import type { InboxTriageProposal } from "./inbox-triage-proposal";
import type { VerifiedDuplicateMergeRequest } from "./duplicate-merge-gate";
import { validDuplicateMergeReceipt, type DuplicateMergeReceipt } from "./duplicate-merge-actions";
import { validInboxTriageReceipt, type InboxTriageReceipt } from "./inbox-triage-actions";
import { validSectionProposal, validSectionReceipt, type ChatSectionProposal, type ChatSectionReceipt } from "./section-actions";

/** `memory`: records the answer used, with how each was found («Из памяти»). */
export type ChatMemoryRef = { id: string; title: string; section?: string; via: "search" | "rewrite" | "assistant"; photo?: boolean; photoAttachmentId?: string };
export type DialogueSummaryOrigin = {
  scope: "last10" | "all"; includedRows: number; totalRows: number;
  omittedAttachments: number; sourceChars: number; parts: number;
  firstRowId: string; lastRowId: string; model: string; provider: string; createdAt: string;
};
/** Lightweight saved-link shortlist continuation; content stays in existing SQLCipher notes. */
export type ChatArticlePage = {
  kind: "saved_ai_links" | "saved_topic_links"; dateMode?: "saved" | "published"; topic?: string; queryTerms?: string[]; savedFrom: string; savedBefore: string;
  startLocal: string; endLocal: string;
  nextCursor?: {beforeCreatedAt:string;beforeId:string};
  /** Actual IDs and revisions displayed by the canonical article reader; no copied article text. */
  selected?: Array<{id:string;version:number}>;
};
/** Historical snapshot of canonical reads in one answer, NOT proof of current access.
 * Source text remains in versioned SQLCipher notes; links recheck ACL on opening. */
export type ChatArticleReadReport = {
  kind:"selected_saved_note_reads"; selectedCount:number;
  entries:Array<{selectedIndex:number;id:string;version:number;status:ArticleCoverageStatus;
    verifiedChars:number;totalChars?:number;title?:string;
    /** Merged non-overlapping UTF-16 offsets from actual canonical reads.
     * Older answer reports may lack ranges and therefore cannot make inline links. */
    ranges?:Array<{startChar:number;endChar:number}>}>;
};
export type ChatRow = { id: string; role: "user" | "assistant" | "info"; text: string; photoCount?: number; error?: boolean; photoAction?: "model" | "import" | "prepare"; sources?: string[]; memory?: ChatMemoryRef[]; attachments?: ChatAttachment[]; dialogueSummary?: DialogueSummaryOrigin; articlePage?: ChatArticlePage; articleReadReport?: ChatArticleReadReport;
  /** A proposal answer has its own save action, including after reload. */
  memoryProposal?: boolean;
  /** Only one of these can exist on an assistant row; authorizations always
   * re-check CURRENT SQLCipher record and collection ACL on the user's click. */
  moveProposal?: ChatMoveProposal; moveReceipt?: ChatMoveReceipt;
  sectionProposal?: ChatSectionProposal; sectionReceipt?: ChatSectionReceipt; inboxApproval?: InboxTriageApproval;
  /** Permission and suggestion cards are in-memory; only the undo receipt survives reload. */
  inboxTriageProposal?: InboxTriageProposal; inboxTriageReceipt?: InboxTriageReceipt;
  /** Merge candidate authority is never restored; a receipt is only an undo token. */
  duplicateMergeProposal?: VerifiedDuplicateMergeRequest; duplicateMergeReceipt?: DuplicateMergeReceipt;
  /** A private Inbox result is displayed locally but never replayed to a future model. */
  inboxTriageResult?: boolean; contextChange?: ContextChange };
const VIA = new Set(["search", "rewrite", "assistant"]);
export type DraftField = "title" | "body" | "date" | "person";
export type ChatDraft = NoteProposal & { id: string; reviewDate?: boolean; reviewPerson?: boolean;
  textSource?:true; photos?:{count:number; originals:number; include?:true} };
export type SavedConversation = {
  id: string; title: string; createdAt: string; updatedAt: string;
  attachments?: ChatAttachment[]; rows: ChatRow[]; drafts: ChatDraft[]; question: string; interrupted?: boolean; taskState?: TaskState;
  context?: ConversationContext;
};
export interface ConversationRepository {
  load(): Promise<SavedConversation[]>;
  save(conversation: SavedConversation): Promise<void>;
  remove(id: string): Promise<void>;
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
    const sources = Array.isArray(r.sources) ? r.sources.filter((url: unknown) => typeof url === "string" && url.startsWith("https://")) : undefined;
    const memory = Array.isArray(r.memory) ? r.memory.filter((m: any) => m && typeof m.id === "string" && typeof m.title === "string" && VIA.has(m.via))
      .slice(0, r.memory.some((m: any) => m?.photo === true) ? 40 : 8).map((m: any) => ({ id: m.id, title: m.title.slice(0, 160), via: m.via, ...(m.photo === true ? { photo: true } : {}), ...(typeof m.photoAttachmentId === "string" && /^[A-Za-z0-9-]{1,128}$/.test(m.photoAttachmentId) ? { photoAttachmentId: m.photoAttachmentId } : {}), ...(typeof m.section === "string" ? { section: m.section.slice(0, 60) } : {}) })) : undefined;
    const ap = r.articlePage;
    const iso = (v:unknown) => typeof v === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
      Number.isFinite(Date.parse(v));
    const day = (v:unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const cur = ap?.nextCursor;
    const validCursor = cur === undefined || (cur && iso(cur.beforeCreatedAt) &&
      typeof cur.beforeId === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(cur.beforeId));
    const topicOk = ap?.kind === "saved_ai_links" || (ap?.kind === "saved_topic_links" &&
      typeof ap.topic === "string" && ap.topic.length >= 2 && ap.topic.length <= 70 &&
      /^[а-яёa-z0-9][а-яёa-z0-9\s+.#-]*$/iu.test(ap.topic) &&
      Array.isArray(ap.queryTerms) && ap.queryTerms.length === 1 && ap.queryTerms[0] === ap.topic);
    const articlePage: ChatArticlePage | undefined = r.role === "assistant" &&
      (ap?.dateMode===undefined || ap.dateMode==="saved" || ap.dateMode==="published") && topicOk &&
      (ap?.kind === "saved_ai_links" || ap?.kind === "saved_topic_links") && iso(ap.savedFrom) && iso(ap.savedBefore) &&
      ap.savedFrom < ap.savedBefore && day(ap.startLocal) && day(ap.endLocal) &&
      validCursor ? {kind:ap.kind,savedFrom:ap.savedFrom,savedBefore:ap.savedBefore,
        startLocal:ap.startLocal,endLocal:ap.endLocal,
        ...(ap.dateMode==="published" ? {dateMode:"published" as const} : {}),
        ...(ap.kind === "saved_topic_links" ? {topic:ap.topic,queryTerms:[ap.topic]} : {}),
        ...(cur ? {nextCursor:{beforeCreatedAt:cur.beforeCreatedAt,beforeId:cur.beforeId}} : {})} : undefined;
    const selected=Array.isArray(ap?.selected) && ap.selected.length<=24 &&
      ap.selected.every((n:any)=>n && typeof n.id==="string" && /^[A-Za-z0-9:_-]{1,128}$/.test(n.id) &&
        Number.isSafeInteger(n.version) && n.version>0) &&
      new Set(ap.selected.map((n:any)=>n.id)).size===ap.selected.length
      ? (ap.selected as Array<{id:string;version:number}>).map(n=>({id:n.id,version:n.version})) : undefined;
    if(articlePage && selected?.length)articlePage.selected=selected;
    // Do not trust serialized report pointers/counts. A report is valid only if
    // it maps one-to-one onto the same assistant row's validated selection.
    const rr = r.articleReadReport;
    const validStatuses = new Set<ArticleCoverageStatus>([
      "unread","partial_saved_note","complete_saved_note_text","link_only",
      "empty_saved_note","not_available_or_stale",
    ]);
    const validatedReportEntries: ChatArticleReadReport["entries"]|undefined =
      r.role==="assistant" && articlePage?.selected?.length &&
      rr?.kind==="selected_saved_note_reads" &&
      Number.isSafeInteger(rr.selectedCount) && rr.selectedCount===articlePage.selected.length &&
      Array.isArray(rr.entries) && rr.entries.length===rr.selectedCount &&
      rr.entries.every((e:any,i:number)=>{
        const selectedHandle=articlePage.selected![i];
        const full=e?.status==="complete_saved_note_text" ||
          e?.status==="link_only" || e?.status==="empty_saved_note";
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
        return e && rangesValid && e.selectedIndex===i && e.id===selectedHandle.id &&
          e.version===selectedHandle.version && validStatuses.has(e.status) &&
          Number.isSafeInteger(e.verifiedChars) && e.verifiedChars>=0 &&
          e.verifiedChars<=2_000_000 &&
          (e.totalChars===undefined || (Number.isSafeInteger(e.totalChars) &&
            e.totalChars>=0 && e.totalChars<=2_000_000)) &&
          (!unknown || (e.verifiedChars===0 && e.totalChars===undefined)) &&
          (!full || (e.totalChars!==undefined && e.verifiedChars===e.totalChars)) &&
          (e.status!=="partial_saved_note" || (e.totalChars!==undefined &&
            e.verifiedChars>0 && e.verifiedChars<e.totalChars)) &&
          (e.title===undefined || (typeof e.title==="string" && e.title.length<=160));
      })
      ? rr.entries.map((e:any)=>({selectedIndex:e.selectedIndex,id:e.id,version:e.version,
          status:e.status,verifiedChars:e.verifiedChars,
          ...(e.totalChars!==undefined?{totalChars:e.totalChars}:{}),
          ...(e.title?{title:e.title}:{}),
          ...(e.ranges!==undefined ? {ranges:e.ranges.map((range:any)=>({
            startChar:range.startChar,endChar:range.endChar,
          }))} : {}),
        })) : undefined;
    const articleReadReport:ChatArticleReadReport|undefined = validatedReportEntries ?
      {kind:"selected_saved_note_reads",selectedCount:rr.selectedCount,entries:validatedReportEntries} : undefined;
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
    return [{ id: r.id, role: r.role, text: r.text,
      ...(r.role === "user" && Number.isInteger(r.photoCount) && r.photoCount > 0 &&
          r.photoCount <= MAX_CHAT_FILES ? {photoCount:r.photoCount} : {}),
      ...(r.error === true && r.role === "info" ? { error: true } : {}), ...(["model","import","prepare"].includes(r.photoAction) ? {photoAction:r.photoAction} : {}), ...(r.attachments?.length ? {attachments:checkedChatAttachments(r.attachments)} : {}), ...(sources?.length ? { sources } : {}), ...(memory?.length ? { memory } : {}), ...(articlePage ? {articlePage} : {}), ...(articleReadReport ? {articleReadReport} : {}), ...(dialogueSummary ? {dialogueSummary} : {}),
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
      // An unfinished manual date must stay visible and block approval after restart.
      const photos = d.photos;
      return { id: d.id, title: d.title, body: d.body, ...proposal,
        ...(d.textSource===true ? {textSource:true as const} : {}),
        ...(Number.isInteger(photos?.count) && photos.count>0 && photos.count<=MAX_CHAT_FILES &&
          Number.isInteger(photos.originals) && photos.originals>=0 && photos.originals<=photos.count
          ? {photos:{count:photos.count,originals:photos.originals,...(photos.include===true ? {include:true as const} : {})}} : {}),
        ...(typeof d.date === "string" && d.date && d.date.length <= 10 ? { date:d.date } : {}),
        ...(d.reviewDate === true && typeof d.date === "string" && d.date && d.date.length <= 10 ? { reviewDate:true } : {}),
        ...(d.reviewPerson === true && proposal.person ? { reviewPerson:true } : {}) };
    });
  return {
    id: value.id, title: typeof value.title === "string" && value.title ? value.title : "Диалог",
    createdAt: value.createdAt, updatedAt: value.updatedAt, rows, drafts, ...(value.attachments?.length ? {attachments:checkedChatAttachments(value.attachments)} : {}),
    question: typeof value.question === "string" ? value.question : "",
    ...(parseConversationContext(value.context) ? {context:parseConversationContext(value.context)} : {}),
    ...(parseTaskState(value.taskState) ? { taskState: parseTaskState(value.taskState) } : {}),
    ...(value.interrupted === true ? { interrupted: true } : {}),
  };
}

/** No plaintext files or SecureStore-sized chat blobs: full messages, sources
 * and pending note proposals use the existing per-profile SQLCipher database.
 * Unreadable records stay in the database untouched and are only reported. */
export function conversationRepository(profile: string, onSkipped?: (count: number) => void): ConversationRepository {
  return {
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
  };
}
