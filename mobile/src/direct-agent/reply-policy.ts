/** Facts are supplied only by the current turn's verified host operations.
 * A model can describe them, never manufacture a receipt or grant a right. */
export type ReplyFacts = {
  draft: boolean;
  otherPreview: boolean;
  photo: "absent" | "available" | "declined" | "local" | "viewed";
  textFile: boolean;
  webRead: boolean;
  edit: boolean;
};

type Conflict = "edit" | "draft" | "confirmation" | "saved" | "access" | "vision" | "file" | "web";

/** Ordinary provider text is untrusted. Check explicit assertions, not a
 * transcript, a question or quoted source material. No input from the user
 * is routed to a tool here. This is not a general fact checker. */
export function unsupportedClaim(answer:string, facts:ReplyFacts): Conflict | undefined {
  const prose=answer.replace(/«[^»\n]*»|"[^"\n]*"|“[^”\n]*”|^[ \t]*>.*$/gm," ").replace(/[*_]/g,"");
  // Avoid lookbehind on the Android JS runtime. Preserve question marks.
  for (const sentence of prose.replace(/([.!?…])\s+/gu,"$1\n").split(/\n+/)) {
    if (sentence.includes("?") || /^\s*(?:если |статус |например[, ]|if |status )/iu.test(sentence)) continue;
    const s=sentence.trim().toLowerCase()
      .replace(/(?:^|\s)не\s+(?:обновил|исправил|поправил|изменил|обновится|обновлена|изменена|исправлена|сохранил|записал|добавил|сохран[её]н)[аи]?(?=[\s,.!;]|$)/gu," ");
    if (!s) continue;
    if (facts.edit && /(?:обновил|исправил|поправил|изменил|обновится|обновлена|изменена|исправлена|после подтверждения)/.test(s)) return "edit";
    if (/приложение (?:ещ[её] |уже )?(?:жд[её]т|ожидает) (?:вашего )?подтверждения/.test(s) && !facts.draft && !facts.otherPreview)
      return "confirmation";
    // Access decisions are awaited, whereas a record preview can remain
    // pending. A real record cannot justify an unrelated access prompt.
    if (/(?:запросил[аи]? (?:у вас )?(?:доступ|разрешение)|запрос на (?:доступ|просмотр)|разрешите (?:доступ|просмотр)|requested (?:access|permission))/.test(s) &&
        /(?:жд[её]т|ожидает|подтвердите|разрешить|карточк|pending|waiting)/.test(s)) return "access";
    if (facts.photo!=="absent" && facts.photo!=="viewed" &&
        /^(?:я )?(?:вижу (?:на |во? |что )|(?:на (?:фото|снимке|изображении|скриншоте)\s+)(?:видно|изображ|вижу|написан)|(?:прочитал|распознал)[аи]? (?:снимок|фото|текст на )|i (?:can )?see (?:in|on) )/.test(s)) return "vision";
    if (!facts.webRead && /^(?:я )?(?:уже )?(?:(?:проверил|посмотрел|наш[её]л|поискал)[аи]? (?:.{0,42} )?(?:в интернете|в сети|онлайн)|i (?:searched|checked) (?:the web|online))/.test(s)) return "web";
    if (facts.textFile && /(?:файл|оригинал)\s+(?:будет |уже )?(?:прикрепл[её]н|приложен|сохран[её]н|войд[её]т в заметку)|(?:прикрепил|добавил)[аи]? (?:исходный )?файл/.test(s)) return "file";
    // The chat catalog has no note writer. Only a separate owner action
    // can save. Even a verified proposal cannot prove a committed write.
    if (/(?:^|[,.!—:;]\s+)(?:готово[,!]\s*)?(?:я )?(?:уже )?(?:успешно )?(?:(?:вс[её]|это|е[её]) )?(?:сохранил|записал)[аи]?(?: вс[её])?(?=[.!…,;]|$)/u.test(s)) return "saved";
    if (/(?:^|[,.!—]\s+)(?:готово[,!]\s*)?(?:я )?(?:уже )?(?:успешно )?(?:(?:сохранил|записал|добавил)[аи]? (?:.{0,32} )?(?:запись|заметку|в память)|(?:(?:ваша|твоя|новая|эта) )?(?:запись|заметк[ау]) (?:уже |успешно )?(?:сохран[её]н[ао]?|сохранил[аи]?|добавлена|записана)|i (?:have )?saved (?:the |your )?note)/.test(s)) return "saved";
    if (!facts.draft && /(?:^|[,—]\s+)(?:я )?(?:подготовил[аи]? (?:новый )?черновик|создал[аи]? (?:новый )?черновик|черновик (?:готов|создан|доступен|подготовлен|жд[её]т|ожидает)|(?:the )?draft is ready)/.test(s)) return "draft";
    if (!facts.draft && !facts.otherPreview &&
        /(?:^|[,—–]\s+)(?:(?:сейчас|ниже|уже|теперь) )?(?:карточка (?:для подтверждения )?(?:(?:сейчас|уже|пока) )?(?:(?:жд[её]т|ожидает) (?:вашего |твоего )?(?:подтверждения|разрешения|согласия)|открыта|готова|создана)|подтвердите .{0,40}карточк|(?:the )?(?:confirmation )?card is (?:waiting|ready|open))/.test(s)) return "confirmation";
  }
}

/** An unstructured clarification can keep an already attached image local
 * for one reply. A general follow-up question is not an attachment request. */
export function asksAboutAttachment(answer:string) {
  return /^(?:(?:уточните|подскажите)(?:, пожалуйста)?,? )?(?:что (?:нужно |вы хотите )?(?:сделать|проверить|узнать|сохранить)|как (?:использовать|обработать)|(?:для чего|зачем) (?:нуж(?:ен|на|но|ны) )?|what (?:should i|would you like me to) do)(?=[^?]{0,180}[?])/iu.test(answer.trim()) &&
    /(?:фото|файл|вложени|изображени|сним[ок]|картинк|скриншот|image|photo|attachment)/iu.test(answer);
}

export function verifiedReply(issue:Conflict,facts:ReplyFacts,answer="") {
  const draft=facts.draft ? "Черновик подготовлен. Сохранение требует вашего подтверждения." : "";
  const notice:Record<Conflict,string>={
    edit:"Автоматически изменить запись здесь нельзя. Откройте исходную запись в памяти и внесите исправление в ней.",
    access:"Сейчас нет запроса на доступ, который нужно подтвердить.",
    vision:"Фото не передано модели. Его содержимое не проверено.",
    web:"Результатов интернет-поиска для этого ответа нет.",
    file:"В заметку из чата можно включить текст файла. Для сохранения оригинала используйте импорт.",
    saved:draft ? "" : "Сохранение записи не подтверждено.",
    confirmation:"Карточка для подтверждения не создана.",
    draft:"Черновик для этой просьбы не создан.",
  };
  // Keep independent useful sentences. Never infer success from a rejected
  // clause or resubmit tools to repair a receipt.
  const retained=answer.replace(/([.!?…])\s+/gu,"$1\n").split(/\n+/u)
    .filter(line=>!unsupportedClaim(line,facts) && !/^\s*(?:готово|сделано)[.!…]*\s*$/iu.test(line)).join(" ").trim();
  return [retained,notice[issue],draft].filter(Boolean).join(" ");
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
