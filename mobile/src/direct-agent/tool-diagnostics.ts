/** Count only evidence returned by the host. A requested sum may be rejected,
 * and a model can answer after a plain read without asking for arithmetic. */
export function diagnosticMemoryOperation(name: string, args: Record<string, unknown> | null,
  result: Record<string, unknown>) {
  // Fixed host codes. Quotes, titles, search phrases and dates stay private.
  const reason = typeof result.reason === "string" ? { reason: result.reason } : {};
  // Whether a photo was found, shown or refused, and why. Host codes and counts only.
  if (name === "search_local_photos" || name === "request_photo_access" || name === "search_web") {
    const count = Array.isArray(result.photoAttachmentIds) ? result.photoAttachmentIds.length
      : Array.isArray(result.photos) ? result.photos.length : undefined;
    return { ...(typeof result.error === "string" ? { error: result.error } : {}),
      ...(name === "search_local_photos" && !("error" in result) ? { mode: args?.mode, count, coverage: result.coverage, compared: result.compared, total: result.total } : {}),
      ...(name === "request_photo_access" ? { source: typeof args?.noteId === "string" ? "note" : "message", approved: result.approved, count } : {}),
      ...(name === "search_web" ? { source: typeof args?.noteId === "string" ? "note" : args?.photo != null ? "message" : "words" } : {}) };
  }
  if (name === "list_disk_files" || name === "open_disk_file") return "error" in result ? { error: result.error }
    : { matched: result.matched, checked: result.checked, complete: result.complete, totalChars: result.totalChars, more: result.more ?? result.hasMore };
  if (name === "propose_note_correction" || name === "propose_calendar_change" || name === "count_local_notes") return reason;
  if (name === "list_calendar_events") return { ...reason,
    ...(Array.isArray(result.events) ? { count: result.events.length, more: result.more } : {}) };
  if (name !== "read_local_note" && name !== "list_local_notes") return {};
  const operation = name === "list_local_notes" ? (result.contentIncluded || args?.readPage ? "page" : "list")
    : args?.totals != null ? "totals" : args?.shown != null ? "shown" : "read";
  if ("error" in result) return { operation, catalogChanged: result.error === "catalog_changed", ...reason };
  if (result.scope === "checked_note_quantities" || result.scope === "shown_note_items")
    return { operation, verifiedResult: result.scope };
  const rows = Array.isArray(result.records) ? result.records : Array.isArray(result.entries) ? result.entries : [result];
  return {
    operation, records: rows.length, more: typeof result.hasMore === "boolean" ? result.hasMore : undefined,
    completeTexts: rows.filter(r => (r?.status ?? r?.readCoverage) === "complete_saved_note_text").length,
    partialTexts: rows.filter(r => (r?.status ?? r?.readCoverage) === "partial_saved_note").length,
    quantities: rows.reduce((n, r) => n + (Array.isArray(r?.quantities) ? r.quantities.length : 0), 0),
  };
}

/** Provider-neutral boundary: approved Inbox excerpts must never be serialized into
 * diagnostic files, even when optional content logging is enabled.
 * The LLM tool response itself is unchanged; only the diagnostic copy is removed.
 */
export function diagnosticToolResultContent(
  toolName: string, result: unknown,
): Record<string, string> | undefined {
  if (toolName === "propose_save_file" || toolName === "list_disk_files" || toolName === "open_disk_file" || toolName === "list_calendar_events" || toolName === "propose_calendar_change" || toolName === "get_setup_status" || toolName === "list_inbox_for_triage" || toolName === "search_local_photos" || toolName === "find_duplicate_candidates" || toolName === "propose_merge_notes") return undefined;
  return { result: JSON.stringify(result) };
}

/** Model's private proposal reasons and tags are equally sensitive: don't
 * preserve model arguments when the optional diagnostic content flag is on. */
export function diagnosticToolArguments(
  name: string, args: unknown,
): Record<string, string> | undefined {
  if (args && typeof args==="object" && "diskPaths" in args) return undefined;
  if (name==="propose_note_correction" || name==="propose_export_notes" || name==="list_disk_files" || name==="open_disk_file")return undefined;
  if (name==="read_local_note" && args && typeof args==="object" && "correction" in args && args.correction!=null)return undefined;
  if (name === "list_calendar_events" || name === "propose_calendar_change" || name === "get_setup_status" || name === "list_inbox_for_triage" || name === "propose_inbox_triage" ||
      name === "find_duplicate_candidates" || name === "propose_merge_notes")
    return undefined;
  return { arguments: JSON.stringify(args) || "" };
}
