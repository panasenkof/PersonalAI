import { visibleMessageText } from "../../direct-agent/dialogue";
import type { ChatRow } from "../../direct-agent/conversations";

export type PresentedChatRow = ChatRow & { viewKey: string; streaming?: boolean };
/** UI identity survives the store's separate completion and finally publications.
 * SQLCipher IDs and persistence remain untouched. Never show footer + saved reply.
 */
export function presentChatRows(rows: ChatRow[], busy: boolean, streamText = ""): PresentedChatRow[] {
  let turn = "";
  let answered = false;
  let reply = 0;
  // Older builds stored transient prompts in history. Keep the originals and
  // hide only generated info rows, never user text, model replies or errors.
  let proposal = false;
  const consumed=new Set(rows.flatMap(r=>r.articlePage?.previous?[r.articlePage.previous.rowId]:[]));
  const result: PresentedChatRow[] = [];
  for (const original of rows) {
    const page=original.articlePage;
    const row=page?.nextCursor && (consumed.has(original.id) || page.partialOrder)
      ? {...original,articlePage:{...page,nextCursor:undefined}} : original;
    if (row.role === "info" && !row.error) {
      if (row.text === "Запись ещё не сохранена. Проверьте текст ниже." ||
          row.text === "Запись подготовлена, но ещё не сохранена. Подтвердите её в карточке предложения.") {
        proposal = true;
        continue;
      }
      if (row.text.startsWith("В памяти ничего не нашлось.")) continue;
      if (row.text.startsWith("Сохранено в разделе «")) {
        result.push({ ...row, text: "Сохранено в памяти.", viewKey: row.id });
        continue;
      }
    }
    const text=visibleMessageText(row);
    if (row.role === "user") { turn = row.id; proposal = false; answered = false; reply = 0; }
    if (row.role === "assistant" && turn) {
      answered = true;
      result.push({ ...row, ...(proposal ? { memoryProposal: true } : {}), viewKey: `reply:${turn}:${reply++}` });
      proposal = false;
    } else result.push({ ...row, text, viewKey: row.id });
  }
  if (busy && turn && !answered && streamText) {
    result.push({ id: `reply:${turn}:0`, viewKey: `reply:${turn}:0`, role: "assistant", text: streamText, streaming: true } as PresentedChatRow);
  }
  return result;
}
