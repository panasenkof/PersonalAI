import type { HistoryExcerpt, HistorySource } from "./conversations";

export const HISTORY_CHARS = 480;

/** Never restore cached text or trust source objects supplied by a model. */
export function historyLinks(rows:readonly HistorySource[]):HistorySource[] {
  const links:HistorySource[]=[];
  for (const row of rows) {
    if (!row || typeof row.conversationId!=="string" || !row.conversationId || row.conversationId.length>128 ||
        typeof row.rowId!=="string" || !row.rowId || row.rowId.length>128 ||
        (row.role!=="user" && row.role!=="assistant") ||
        typeof row.version!=="string" || !/^[a-f0-9]{64}$/.test(row.version) ||
        links.some(link=>link.conversationId===row.conversationId && link.rowId===row.rowId)) continue;
    const {conversationId,rowId,role,version}=row;
    links.push({conversationId,rowId,role,version});
    if (links.length===5) break;
  }
  return links;
}

/** Input is bounded, authorized and in repository order (latest first per
 * conversation). Never imply chronological order across different chats. */
export function historyEvidence(rows:readonly HistoryExcerpt[]) {
  const excerpts=rows.filter(row=>row && typeof row.text==="string" &&
    row.text.trim() && row.text.length<=HISTORY_CHARS);
  const links=historyLinks(excerpts);
  if (!links.length) return;
  const groups=new Map<string,number>();
  const entries=links.map(({conversationId,rowId,version,role},index)=>{
    if (!groups.has(conversationId)) groups.set(conversationId,groups.size+1);
    const excerpt=excerpts.find(row=>row.conversationId===conversationId && row.rowId===rowId && row.version===version)!;
    return {источник:index+1,беседа:groups.get(conversationId),
      автор:role==="user" ? "пользователь" : "помощник",
      текст:excerpt.text,...(excerpt.truncated ? {неполный:true} : {})};
  });
  const text="Прошлые беседы, от поздних сообщений к ранним в каждой беседе. "+
    "Порядок разных бесед и даты реплик неизвестны.\n"+JSON.stringify(entries);
  return {links,text};
}
