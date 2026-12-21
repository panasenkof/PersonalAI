/** Metadata only. Never copy a row, block, provider error or arbitrary key to the log. */
import type { ChatRow } from "./conversations";
import type { AgentTurn } from "./engine";

export function historyEvidence(rows: ChatRow[], history: AgentTurn[]) {
  const last = rows.at(-1);
  // Report source flags separately from visible citations. An empty source array
  // is also protected. Do not match previous messages by text or role alone.
  return {
    storedRows: rows.length, previousRole: last?.role ?? null,
    previousTurn: last?.role === "assistant" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(last.id)
      ? last.id : undefined,
    previousChars: last?.text.length ?? 0,
    previousHistoryGuard: Boolean(last?.historySources),
    previousHistorySources: last?.historySources?.length ?? 0,
    previousHistoryLinks: last?.historyCitations?.length ?? 0,
    previousNoteSources: last?.noteSources?.length ?? 0,
    previousReport: Boolean(last?.articleReadReport),
    previousInbox: Boolean(last?.inboxTriageResult),
    preparedRoles: history.map(t => t.role),
    preparedReport: Boolean(history.at(-1)?.articleReadReport),
  };
}

type Fields = Record<string, unknown>;
function record(x: unknown): Fields | undefined {
  return x && typeof x === "object" ? x as Fields : undefined;
}

/** Inspect the final provider envelope, not options.history. Tool calls on
 * subsequent iterations are assistant messages too, but are not earlier replies. */
export function requestEvidence(payload: Fields) {
  const rows = payload.input ?? payload.messages;
  if (!Array.isArray(rows)) return { items: 0 };
  const roles: string[] = [];
  let assistants = 0, users = 0, operations = 0;
  for (const raw of rows) {
    const row = record(raw);
    let kind = "other";
    if (row?.type === "function_call" || row?.type === "function_call_output" ||
        row?.role === "tool" || Array.isArray(row?.tool_calls) ||
        (Array.isArray(row?.content) && row.content.some(block =>
          record(block)?.type === "tool_use" || record(block)?.type === "tool_result"))) {
      kind = "tool";
      operations++;
    } else if (row?.type === "message" && row.role === "assistant") {
      // Responses API can replay a generated message alongside a tool call.
      kind = "generated";
    } else if (row?.role === "assistant") {
      kind = "assistant";
      assistants++;
    } else if (row?.role === "user") {
      kind = "user";
      users++;
    } else if (row?.role === "system") kind = "system";
    if (roles.length < 20) roles.push(kind);
  }
  return { items: rows.length, roles, omittedRoles: rows.length - roles.length,
    assistants, users, toolMessages: operations,
    tools: Array.isArray(payload.tools) ? payload.tools.length : 0 };
}

export function usageEvidence(response: unknown) {
  const usage = record(record(response)?.usage);
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  return { inputTokens: count(usage?.input_tokens ?? usage?.prompt_tokens),
    outputTokens: count(usage?.output_tokens ?? usage?.completion_tokens) };
}
