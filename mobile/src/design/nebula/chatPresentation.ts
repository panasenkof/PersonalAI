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
  const result: PresentedChatRow[] = [];
  for (const row of rows) {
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
    // Older APKs persisted the internal web-photo instruction as the visible
    // user text. Render those exact legacy turns in human language; leave the
    // encrypted original history untouched and never rewrite ordinary prompts.
    const visible = row.role === "user" && row.attachments?.some(file => file.kind === "image") &&
      row.text.startsWith("Найди в интернете сведения о том, что изображено на приложенной фотографии. Определи объект по фото,")
      ? { ...row, text: "Что изображено на фото? Найти информацию в интернете" }
      : row;
    if (row.role === "user") { turn = row.id; proposal = false; answered = false; reply = 0; }
    if (row.role === "assistant" && turn) {
      answered = true;
      result.push({ ...visible, ...(proposal ? { memoryProposal: true } : {}), viewKey: `reply:${turn}:${reply++}` });
      proposal = false;
    } else result.push({ ...visible, viewKey: row.id });
  }
  if (busy && turn && !answered && streamText) {
    result.push({ id: `reply:${turn}:0`, viewKey: `reply:${turn}:0`, role: "assistant", text: streamText, streaming: true } as PresentedChatRow);
  }
  return result;
}
