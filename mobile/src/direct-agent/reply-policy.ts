/** What the app itself knows about the current turn. */
export type TurnFacts = {
  draft: boolean;
  otherPreview: boolean;
  /** Correction cards shown in this answer, one per note. */
  corrections: number;
  photo: "absent" | "available" | "declined" | "local" | "partial" | "viewed";
  /** The photo came with an earlier message of this chat. */
  photoKept?: boolean;
};

/** Facts for the model before each request, so that it decides whether to go
 * on and describes its own actions truthfully. The app does not judge the
 * wording of the answer. `left`: requests remaining after this one. */
export function turnStatus(left:number,facts:TurnFacts,canDraft:boolean,canEdit=false) {
  return " Состояние хода по данным приложения. " +
    (left ? "Поиск и действия можно продолжить, после этого обращения доступно ещё "+left+". Сам реши, продолжать или ответить сейчас. "
      : "Это последнее обращение по текущему вопросу, инструменты больше недоступны. Ответь обычным текстом по полученным данным. Если нужное осталось непроверенным, назови это и предложи продолжить в следующем сообщении. ") +
    (facts.draft ? "Черновик заметки создан, но запись ещё не сохранена, её подтверждает пользователь."
      : facts.otherPreview ? "Предложенное действие показано карточкой, но ещё не выполнено, его подтверждает пользователь."+
        (facts.corrections ? " Карточек правки в этом ответе: "+facts.corrections+", каждая меняет только одну запись."+
          (canEdit ? " Если просьба пользователя касается и других прочитанных записей, создай карточку для каждой из них." : "") : "")
      : "Карточка для сохранения или изменения записи в этом ответе не создана, в память ничего не записано. Не говори пользователю, что записал, запомнил, сохранил или подготовил карточку: на экране её нет, подтверждать нечего. " +
        (canDraft ? "Если сведения нужно сохранить и пользователь не просил этого не делать, до ответа создай карточку. "+
          (canEdit ? "Если найденная запись о том же, дополни или исправь её вызовом propose_note_correction, иначе вызови draft_memory_fact." : "Вызови draft_memory_fact.") : "Если он просил сохранить, прямо скажи, что запись не создана.")) +
    (facts.photo==="absent" || facts.photo==="viewed" ? "" :
      facts.photo==="partial" ? " Тебе показаны не все приложенные фото, содержимое остальных неизвестно." :
      facts.photoKept ? " Фото из прошлого сообщения в этом ответе тебе не показано, о его содержимом суди только по уже сказанному в чате." : " Приложенное фото тебе не передано, его содержимое неизвестно.");
}

// A textual tool imitation is never a call. Keep the provider's raw buffer
// for protocol validation only. A partial control sequence must not be
// published on cancellation either.
export function malformedToolText(text:string) {
  return /[<＜]\s*\/?\s*(?:[|｜\s]*DSML|tool_calls?\s*[>＞]|function_call\s*[>＞])/iu.test(text);
}

export function visibleProse(text:string,partial=false,serviceIds?:ReadonlySet<string>) {
  if (partial) {
    if (malformedToolText(text)) return "";
    text=text.replace(/\b(recordId|id)\s*[:=]?\s*([\da-f-]{1,36})$/iu,
      (match,key:string,part:string)=>key.toLowerCase()==="recordid" ||
        Array.from(serviceIds || []).some(id=>id.startsWith(part)) ? "" : match).replace(/[<＜][^>＞\n]*$/u,"").replace(/\[\[[^\]]*\]?$/u,"");
  }
  // Structured article references [[S1:0-20]] have their own checked renderer.
  const stripped=text.replace(/\[\[\s*evidence\b[^\]]*(?:\]\]|\]?$)/gi,"")
    .replace(/\b(recordId|id)\s*[:=]?\s*([\da-f]{8}-[\da-f-]{27,36})(,?\s*(?:версия|version|recordVersion)\s*[:=]?\s*\d+(?:,?\s*\d+\s*[-–]\s*\d+)?)?/giu,
      (match,key:string,id:string,version:string|undefined)=>version || key.toLowerCase()==="recordid" ||
        serviceIds?.has(id) ? "" : match);
  if (stripped===text) return text;
  const cleaned=stripped.replace(/ +([,.;])/gu,"$1").replace(/ +\( *\)(?=[., ]|$)/gu,"");
  return partial ? cleaned : cleaned.trimEnd();
}
