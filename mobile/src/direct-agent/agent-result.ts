/** ARCH-6a: pure interpretation of one completed model result.
 * This function does not create IDs, persist dialogue state or grant memory
 * access: the controller remains the only owner of the serialized write.
 */
import type { DirectResult } from "./engine";
import type { ChatRow, SavedConversation } from "./conversations";
import type { MemorySection } from "./fact-tool";
import { applyContextCandidate, type ContextChange, type ConversationContext } from "./conversation-context";

export type AssistantRowResult = {
  row: Omit<ChatRow, "id">;
  notices: string[];
  context?: ConversationContext;
  change?: ContextChange;
};

export function assistantRowFromResult(
  result: DirectResult, conversation: SavedConversation, sections: MemorySection[], now: string,
): AssistantRowResult {
  const proposed = result.contextCandidate
    ? applyContextCandidate(conversation.context, result.contextCandidate, sections, now) : undefined;
  const applied = proposed && "context" in proposed ? proposed : undefined;
  return {
    notices: result.notice ? [result.notice] : [],
    row: {
      // The card owns the decision, even if it was resolved before the reply.
      ...(result.proposalIds?.length ? { memoryProposal: true } : {}),
      role: "assistant", text: result.text, sources: result.sources, sentAt: now,
      ...(result.noteSources?.length ? {noteSources:result.noteSources} : {}),
      ...(result.historySources?.length ? { historySources:result.historySources,historyCitations:result.historyCitations ?? [] } : {}),
      ...(result.memory?.length ? { memory: result.memory } : {}),
      ...(result.photoAction ? { photoAction: result.photoAction } : {}),
      ...(result.correctionProposals?.length ? {correctionProposals:result.correctionProposals} : {}),
      ...(result.calendarProposals?.length ? {calendarProposals:result.calendarProposals} : {}),
      ...(result.calendarSources?.length ? {calendarSources:result.calendarSources} : {}),
      ...(result.exportProposal ? { exportProposal: result.exportProposal } : {}),
      ...(result.saveProposals?.length ? { saveProposals: result.saveProposals } : {}),
      ...(result.moveProposal ? { moveProposal: result.moveProposal } : {}),
      ...(result.sectionProposal ? { sectionProposal: result.sectionProposal } : {}),
      ...(result.inboxApproval ? { inboxApproval: result.inboxApproval } : {}),
      ...(result.inboxTriageProposal ? {inboxTriageProposal:result.inboxTriageProposal} : {}),
      ...(result.duplicateMergeProposal ? {duplicateMergeProposal:result.duplicateMergeProposal} : {}),
      ...(result.articleReadReport ? { articleReadReport: result.articleReadReport } : {}),
      ...(result.listing ? { listing: result.listing } : {}),
      ...(applied?.change ? { contextChange: applied.change } : {}),
    },
    ...(applied ? { context: applied.context } : {}),
    ...(applied?.change ? { change: applied.change } : {}),
  };
}


/** Pure failure-row description; the store owns publication and persistence.
 * ID creation is injected to preserve the original ordering and to make
 * cancellation/partial-output behavior deterministic in tests. */
export function interruptedAssistantPatch(input: {
  conversation: import("./chat-store").LiveConversation;
  taskState: NonNullable<import("./engine").DirectAgentOptions["taskState"]>;
  inboxTriageResult?: boolean;
  signalAborted: boolean;
  sentAt?: string;
  latest: string;
  error: unknown;
  newId: () => string;
}): Partial<import("./chat-store").LiveConversation> {
  const {conversation,taskState,inboxTriageResult,signalAborted,latest,error,newId} = input;
  const partial = signalAborted ? latest.trim() : "";
  const errorRowId = newId();
  return {
    taskState: {...(conversation.taskState || taskState),turnStatus:"interrupted"},
    rows: [...conversation.rows,
      ...(partial ? [{id:newId(),role:"assistant" as const,text:partial,
        ...(input.sentAt ? {sentAt:input.sentAt} : {}),
        ...(inboxTriageResult ? {inboxTriageResult:true} : {})}] : []),
      {id:errorRowId,role:"info",...(signalAborted ? {} : {error:true}),
        text:signalAborted ? (partial ? "Ответ остановлен" : "Запрос остановлен") : String((error as Error).message)}],
  };
}
