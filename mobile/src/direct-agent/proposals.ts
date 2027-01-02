/** ARCH-4: one typed presentation/confirmation adapter for existing user-approved
 * actions. These handlers DO NOT write storage themselves: they reuse the
 * canonical SQLCipher move/section writers with their existing ACL/CAS guards.
 *
 * Pending corrections stay in memory. Only the Undo reference is persisted.
 */
import {applyCorrection,withoutCorrection,type CorrectionProposal,type CorrectionReceipt} from "./note-correction";
import {applyCalendarChange,calendarName,changeLines,reminderText,repeatText,titleText,undoCalendarChange,whenText,withoutCalendarCard,type CalendarProposal,type CalendarReceipt,type CalendarUndoReview} from "./calendar-change";
import type { DiagnosticTrace } from "./diagnostics";
import { saveExport, summaryCoverage, type ExportProposal, type ExportReceipt } from "./knowledge-export";
import { confirmSaveFile, type SaveFileProposal, type SaveFileReceipt } from "./save-file";
import { SAVE_PLACES, type SavePlace } from "../media/save-file";
import { readableAttachmentSize } from "../media/attachmentPresentation";
import type { ChatRow } from "./conversations";
import type { ChatAttachment } from "./chat-attachments";
import type { InboxTriageProposal } from "./inbox-triage-proposal";
import { confirmInboxTriage, undoInboxTriage, type InboxTriageReceipt } from "./inbox-triage-actions";
import { confirmMove, undoMove, type ChatMoveProposal, type ChatMoveReceipt } from "./move-proposal";
import { confirmSectionAction, type ChatSectionProposal, type ChatSectionReceipt } from "./section-actions";
import { confirmDuplicateMerge, undoDuplicateMerge, type DuplicateMergeReceipt } from "./duplicate-merge-actions";
import { profileText } from "../local-memory/profile-texts";
import type { VerifiedDuplicateMergeRequest } from "./duplicate-merge-gate";

export type ProposalKind = "move_note" | "section" | "inbox_triage" | "merge_notes" | "correct_note" | "export_notes" | "calendar" | "save_file";
export type ProposalCardView = {
  heading: string;
  lines: string[];
  /** Photos that the confirmation adds. */
  photos?: ChatAttachment[];
  note?: string;
  confirmLabel: string;
  confirmIcon: string;
  danger: boolean;
  openNoteId?: string;
  workingLabel?: string;
  /** One button for each place instead of the single confirmation. */
  places?: typeof SAVE_PLACES;
};
export type ReceiptView = { text: string; undoable: boolean; undone: boolean; undoLabel?: string };

export interface ProposalHandler<P, R> {
  kind: ProposalKind;
  /** Several of one kind may stand in one answer. */
  fromRow(row: ChatRow): P | readonly P[] | undefined;
  receiptFromRow(row: ChatRow): R | readonly R[] | undefined;
  present(proposal: P): ProposalCardView;
  presentReceipt(receipt: R, row?: ChatRow): ReceiptView;
  confirm(profile: string, proposal: P, selectedIds?: readonly string[], active?:()=>boolean, trace?: DiagnosticTrace, place?: SavePlace): Promise<R>;
  undo?(profile: string, receipt: R, active?:()=>boolean, review?:(info:CalendarUndoReview)=>Promise<boolean>): Promise<R>;
  /** `replaced` is the confirmed proposal or the receipt that was undone. */
  withReceipt(row: ChatRow, receipt: R, replaced?: P | R): ChatRow;
  withoutProposal(row: ChatRow, proposal?: P): ChatRow;
  /** The existing exact chat notice/error messages are owned by the handler. */
  confirmNotice(receipt: R): string;
  dismissNotice: string;
  confirmErrorSuffix: string;
  undoNotice?(receipt: R): string;
  undoErrorSuffix?: string;
  clearedContextSection?(receipt: R): string | undefined;
}

const sectionPath = (value: { name: string; parentName: string | null }) =>
  value.parentName ? value.parentName + " / " + value.name : value.name;

/** The only note move still happens in confirmMove / undoMove. */
export const moveNoteHandler: ProposalHandler<ChatMoveProposal, ChatMoveReceipt> = {
  kind: "move_note",
  fromRow: row => row.role === "assistant" ? row.moveProposal : undefined,
  receiptFromRow: row => row.role === "assistant" ? row.moveReceipt : undefined,
  present: proposal => ({
    heading: "Предложение переноса — требуется подтверждение",
    lines: [
      proposal.title,
      "Из «" + proposal.fromName + "» → в «" + proposal.toName + "»",
      "Обоснование: " + proposal.reason,
    ],
    note: "Изменится только раздел и версия записи. Содержимое, " +
      proposal.attachmentCount + " вложений, комментарии, связи и история сохранятся." +
      (proposal.hasSource ? " Источник сохранится." : "") +
      " Предыдущие ограничения доступа сохраняются — перенос допустим только между обычными разделами.",
    confirmLabel: "Подтвердить перенос",
    confirmIcon: "check",
    danger: false,
    openNoteId: proposal.noteId,
  }),
  presentReceipt: receipt => ({
    text: (receipt.undone ? "Перенос отменён" :
      receipt.verified ? "Перенос выполнен" : "Перенос записан — проверьте результат") +
      "\n«" + receipt.title + "»: «" + receipt.fromName + "» → «" + receipt.toName + "»",
    undoable: !receipt.undone,
    undone: Boolean(receipt.undone),
  }),
  confirm: confirmMove,
  confirmNotice: receipt => receipt.verified
    ? "Перенос подтверждён: «" + receipt.title + "» → «" + receipt.toName + "». Доступна отмена."
    : "Перенос записан, но проверка результата не удалась. Доступна отмена; проверьте запись.",
  dismissNotice: "Предложение переноса отменено. Запись не изменена.",
  confirmErrorSuffix: " Проверьте запись и повторите поиск, если её версия или права изменились.",
  undoNotice: receipt => "Перенос отменён. «" + receipt.title + "» возвращена в раздел «" + receipt.fromName + "».",
  undoErrorSuffix: " Отмена не выполнена; проверьте актуальную версию и доступность разделов.",
  undo: async (profile, receipt) => {
    await undoMove(profile, receipt);
    return { ...receipt, undone: true };
  },
  withReceipt: (row, receipt) => {
    const { moveProposal: _discard, ...rest } = row;
    return { ...rest, moveReceipt: receipt };
  },
  withoutProposal: row => {
    const { moveProposal: _discard, ...rest } = row;
    return rest;
  },
};

/** Section creation and deletion still go through confirmSectionAction. */
export const sectionHandler: ProposalHandler<ChatSectionProposal, ChatSectionReceipt> = {
  kind: "section",
  fromRow: row => row.role === "assistant" ? row.sectionProposal : undefined,
  receiptFromRow: row => row.role === "assistant" ? row.sectionReceipt : undefined,
  present: proposal => ({
    heading: proposal.kind === "create" ? "Создать раздел?" : "Удалить пустой раздел?",
    lines: [sectionPath(proposal), "Причина: " + proposal.reason],
    note: proposal.kind === "delete"
      ? "Только пользовательский пустой раздел. Ни одна запись (включая архив и корзину) " +
        "и ни один вложенный раздел не будут удалены. Состояние перепроверяется при подтверждении."
      : "Создаётся только новый раздел в существующей памяти. Записи не изменятся.",
    confirmLabel: proposal.kind === "create" ? "Создать раздел" : "Удалить пустой раздел",
    confirmIcon: proposal.kind === "create" ? "check" : "trash-2",
    danger: proposal.kind === "delete",
  }),
  presentReceipt: receipt => ({
    text: (receipt.kind === "create" ? "Создание раздела" : "Удаление раздела") +
      (receipt.verified ? " выполнено" : " — результат не проверен") +
      "\n" + sectionPath(receipt),
    undoable: false,
    undone: false,
  }),
  confirm: confirmSectionAction,
  confirmNotice: receipt => receipt.kind === "create"
    ? receipt.verified ? "Раздел «" + receipt.name + "» создан." : "Создание записано, но проверка результата не удалась."
    : receipt.verified ? "Пустой раздел «" + receipt.name + "» удалён." : "Удаление записано, но проверка результата не удалась.",
  dismissNotice: "Изменение раздела отменено. Память не изменена.",
  confirmErrorSuffix: " Действие не подтверждено. Проверьте разделы; при изменении содержимого предложите операцию заново.",
  clearedContextSection: receipt => receipt.kind === "delete" ? receipt.slug : undefined,
  withReceipt: (row, receipt) => {
    const { sectionProposal: _discard, ...rest } = row;
    return { ...rest, sectionReceipt: receipt };
  },
  withoutProposal: row => {
    const { sectionProposal: _discard, ...rest } = row;
    return rest;
  },
};

/** Inbox review reuses the same ARCH-4 lifecycle as move/section.
 * The row selection is supplied only by the user-facing checkbox card;
 * no default selection is accepted by the writer adapter. */
export const inboxTriageHandler: ProposalHandler<InboxTriageProposal,InboxTriageReceipt> = {
  kind:"inbox_triage",
  fromRow:row=>row.role==="assistant" ? row.inboxTriageProposal : undefined,
  receiptFromRow:row=>row.role==="assistant" ? row.inboxTriageReceipt : undefined,
  present:proposal=>({
    heading:"Разобрать «Входящие» — выберите записи",
    lines:proposal.items.map(item=>
      (item.displayTitle||"Заметка")+" → "+(item.targetSectionName||item.targetSectionSlug)),
    note:"После переноса выбранные записи станут доступны помощнику. Изменение можно отменить.",
    confirmLabel:"Применить выбранные",
    confirmIcon:"check",danger:false,
  }),
  presentReceipt:receipt=>({
    text:(receipt.undone ? "Разбор «Входящих» отменён"
      : "Разбор «Входящих» завершён") +
      "\nПеренесено: "+receipt.applied.length+
      (receipt.skipped.length ? "\nПропущено из-за изменившейся версии: "+receipt.skipped.length : "")+
      (receipt.undone ? "\nРазделы и уровни доступа восстановлены." : ""),
    undoable:receipt.applied.length>0&&!receipt.undone,
    undone:receipt.undone===true,
  }),
  confirm:confirmInboxTriage,
  undo:undoInboxTriage,
  confirmNotice:receipt=>"Из «Входящих» перенесено: "+receipt.applied.length+
    (receipt.skipped.length ? ". Пропущено из-за изменения: "+receipt.skipped.length : "")+
    (receipt.applied.length ? ". Доступна отмена." : ". Записи не изменены."),
  dismissNotice:"Предложение разбора отклонено. Записи не изменены.",
  confirmErrorSuffix:" Изменения не подтверждены: проверьте версии, права доступа и разделы.",
  undoNotice:receipt=>"Разбор отменён: "+receipt.applied.length+
    " записей возвращены во «Входящие», восстановлен доступ.",
  undoErrorSuffix:" Отмена не выполнена; проверьте версии записей.",
  withReceipt:(row,receipt)=>{
    const {inboxTriageProposal:_proposal,...rest}=row;
    return {...rest,inboxTriageReceipt:receipt};
  },
  withoutProposal:row=>{
    const {inboxTriageProposal:_proposal,...rest}=row;
    return rest;
  },
};

/** S9-2: model suggests one exact verified group, user taps to authorize.
 * No novel card framework: existing ARCH-4 receipt/Undo handles the batch. */
export const duplicateMergeHandler:ProposalHandler<VerifiedDuplicateMergeRequest,DuplicateMergeReceipt>={
  kind:"merge_notes",
  fromRow:row=>row.role==="assistant"?row.duplicateMergeProposal:undefined,
  receiptFromRow:row=>row.role==="assistant"?row.duplicateMergeReceipt:undefined,
  present:proposal=>{
    const keep=proposal.records[0];
    const sources=proposal.records.slice(1);
    return {
      heading:"Объединить найденные дубли?",
      lines:[
        "Сохранится: "+keep.title+" ("+keep.section+")",
        ...sources.map(item=>"Объединить с: "+item.title+" ("+item.section+")"),
        "Вложений в группе: "+proposal.attachmentCount,
        "Основание: "+proposal.reason,
      ],
      note:"Исходные записи можно вернуть отменой. Перед переносом будут снова проверены версии, уровни доступа и связи.",
      confirmLabel:"Объединить "+proposal.noteIds.length+" записи",
      confirmIcon:"git-merge",danger:false,
    };
  },
  presentReceipt:receipt=>({
    text:receipt.undone ? "Объединение дублей отменено. Исходные записи и вложения восстановлены."
      : "Дубли объединены: "+receipt.mergedCount+
        ". Сохранённая запись и источники доступны в памяти.",
    undoable:!receipt.undone,
    undone:receipt.undone===true,
  }),
  confirm:confirmDuplicateMerge,
  undo:undoDuplicateMerge,
  confirmNotice:receipt=>"Объединено "+receipt.mergedCount+
    " записей. Исходники и вложения можно вернуть отменой.",
  dismissNotice:"Объединение дублей отклонено. Записи не изменены.",
  confirmErrorSuffix:" Объединение не выполнено: проверьте версии, доступ и связанные сведения.",
  undoNotice:receipt=>"Объединение отменено, восстановлено "+receipt.noteIds.length+" записей.",
  undoErrorSuffix:" Отмена не выполнена, проверьте версии и вложения.",
  withReceipt:(row,receipt)=>{
    const {duplicateMergeProposal:_proposal,...rest}=row;
    return {...rest,duplicateMergeReceipt:receipt};
  },
  withoutProposal:row=>{
    const {duplicateMergeProposal:_proposal,...rest}=row;
    return rest;
  },
};

const correctNoteHandler:ProposalHandler<CorrectionProposal,CorrectionReceipt>={
  kind:"correct_note",
  fromRow:row=>row.role==="assistant"?row.correctionProposals:undefined,
  receiptFromRow:row=>row.role==="assistant"?row.correctionReceipts:undefined,
  present:({title,change:c,transition,files})=>{
    if("rewrite" in c){
      const {before,after}=c.rewrite;
      return {heading:"Изменить «"+title+"»?",
        lines:[before ? "Было — «"+before+"»" : "Сейчас текст пуст.",after ? "Станет — «"+after+"»" : "Текст станет пустым."],
        note:"Помощник получает этот текст с каждым вашим сообщением. Новый вариант действует со следующего. История правок сохранится.",
        confirmLabel:"Сохранить текст",workingLabel:"Проверяю…",confirmIcon:"check",danger:false};
    }
    const attached="attach" in c && Boolean(c.attach);
    const named="alias" in c && Boolean(c.alias);
    const added="addition" in c || attached && !named && !("original" in c) && !("title" in c && c.title);
    const nameOnly=!added && !attached && !("original" in c) && !("title" in c && c.title);
    const filesNote=attached?" Файлы сохранятся вместе с записью.":"";
    return {
    heading:nameOnly?"Запомнить имя?":added?"Дополнить запись?":transition?"Отметить изменение в заметке?":"Исправить ошибку в заметке?",
    lines:[...(nameOnly?[]:[title]),...("original" in c?["Было — "+c.left+"«"+c.original+"»"+c.right,
      "Станет — "+c.left+"«"+c.replacement+"»"+c.right]:[]),
      ...("addition" in c?["Добавится — «"+c.addition+"»"]:[]),
      ...(files?.photos.length?["Добавится фото: "+files.photos.length]:[]),
      ...(files?.documents.length?["Добавятся файлы: "+files.documents.join(", ")]:[]),
      ...("title" in c && c.title?["Название было — «"+c.title.before+"»","Название станет — «"+c.title.after+"»"]:[]),
      ...("alias" in c && c.alias?[c.alias+" — это "+title]:[])],
    ...(files?.photos.length?{photos:files.photos}:{}),
    note:(nameOnly?"Новая запись не создаётся. По этому имени буду находить того же человека.":!("addition" in c) && added?"Текст записи останется как есть. Новая запись не создаётся.":added?"Текст добавится в конец этой записи, прежний останется как есть. Новая запись не создаётся.":transition?"Прежнее значение останется в скобках после нового. Дату изменения не уточняю. Остальные записи останутся как есть.":
      "Изменится только показанное, в том числе для вопросов о прошлом. История правок сохранится. Другие записи и вложения останутся как есть.")+filesNote,
    confirmLabel:nameOnly?"Запомнить":added?"Дополнить":transition?"Отметить изменение":"Исправить",workingLabel:"Проверяю…",confirmIcon:"check",danger:false,openNoteId:c.id,
  };},
  presentReceipt:(r,row)=>({text:[(r.undone?"Правка отменена":"Запись обновлена")+(profileText(r.id)?" — «"+profileText(r.id)!.title+"»":""),
    ...(r.files?[(r.undone?"Файлы убраны: ":"Добавлено файлов: ")+r.files.length]:[]),
    // Several receipts are told apart by the note they belong to.
    ...((row?.correctionReceipts?.length??0)+(row?.correctionProposals?.length??0)>1
      ?row!.memory?.filter(n=>n.id===r.id && n.title).slice(0,1).map(n=>n.title)??[]:[])].join("\n"),
    undoable:!r.undone,undone:Boolean(r.undone)}),
  confirm:(profile,p,_selected,active)=>applyCorrection(profile,p,active),
  undo:applyCorrection,
  confirmNotice:()=>"Запись обновлена. Доступна отмена.",
  dismissNotice:"Правка отклонена. Заметка не изменена.",
  undoNotice:()=>"Правка отменена. Прежний вид записи восстановлен.",
  confirmErrorSuffix:" Проверьте запись и её историю перед новой правкой.",
  undoErrorSuffix:" Проверьте доступ и последнюю версию записи.",
  withReceipt:(row,receipt,replaced)=>{
    const receipts=row.correctionReceipts??[];
    return replaced && "change" in replaced
      ? {...withoutCorrection(row,replaced),correctionReceipts:[...receipts,receipt]}
      : {...row,correctionReceipts:receipts.map(r=>r===replaced?receipt:r)};
  },
  withoutProposal:withoutCorrection,
};

const DISK_NOTICE="Файл сохранён на Яндекс Диск, в папку приложения внутри «Приложений». Проверено по размеру и контрольной сумме.";
const SHOWN_TITLES=10; // The answer itself names the rest when it matters; the count is always exact.
const exportHandler:ProposalHandler<ExportProposal,ExportReceipt>={
  kind:"export_notes",
  fromRow:row=>row.role==="assistant"?row.exportProposal:undefined,
  receiptFromRow:row=>row.role==="assistant"?row.exportReceipt:undefined,
  present:p=>{
    const more=p.titles.length-SHOWN_TITLES;
    const coverage=summaryCoverage(p);
    return {
      heading:"Сохранить в файл?",
      lines:[p.title+(p.texts?". Полные тексты записей: ":". Только сводка и перечень источников: ")+p.members.length,...(p.summary?["Сводка — "+p.summary]:[]),...(coverage?[coverage]:[]),
        ...p.titles.slice(0,SHOWN_TITLES).map((title,i)=>(i+1)+". "+title),...(more>0?["и ещё "+more]:[]),
        ...(p.attachments?["Вложений: "+p.attachments+". В файл они не войдут."]:[])],
      note:"Это обычный текстовый файл без шифрования, его прочитает каждый, у кого есть к нему доступ. Закрытые записи в него не входят. Куда сохранить, выберите кнопкой.",
      confirmLabel:"Сохранить файл",workingLabel:"Сохраняю…",confirmIcon:"download",danger:false,places:SAVE_PLACES,
    };
  },
  presentReceipt:r=>({text:(r.place==="disk"?"Файл сохранён на Яндекс Диск. Записей: ":"Файл сохранён. Записей: ")+r.exported,undoable:false,undone:false}),
  confirm:(profile,p,_selected,active,trace,place)=>saveExport(profile,p,active,trace,place),
  confirmNotice:r=>r.place==="disk" ? DISK_NOTICE : "Файл сохранён в выбранном месте. Приложение им больше не управляет, удалить его можно в «Файлах».",
  dismissNotice:"Файл не создан.",
  confirmErrorSuffix:"",
  withReceipt:(row,receipt)=>{
    const {exportProposal:_discard,...rest}=row;
    return {...rest,exportReceipt:receipt};
  },
  withoutProposal:row=>{
    const {exportProposal:_discard,...rest}=row;
    return rest;
  },
};

const saveFileHandler:ProposalHandler<SaveFileProposal,SaveFileReceipt>={
  kind:"save_file",
  fromRow:row=>row.role==="assistant"?row.saveProposals:undefined,
  receiptFromRow:row=>row.role==="assistant"?row.saveReceipts:undefined,
  present:p=>({
    heading:"Куда сохранить файл?",
    lines:[p.name+" · "+readableAttachmentSize(p.size),p.origin.kind==="note"?"Из записи «"+p.origin.title+"»":"Из вашего сообщения"],
    note:"Сохранится исходный файл без шифрования, его увидит каждый, у кого есть доступ к этому месту. В PersAI он останется.",
    confirmLabel:"Сохранить файл",workingLabel:"Сохраняю…",confirmIcon:"download",danger:false,places:SAVE_PLACES,
  }),
  presentReceipt:r=>({text:(r.place==="disk"?"Файл сохранён на Яндекс Диск":"Файл сохранён на телефон")+"\n"+r.name,undoable:false,undone:false}),
  confirm:(profile,p,_selected,active,_trace,place="phone")=>confirmSaveFile(profile,p,place,active??(()=>false)),
  confirmNotice:r=>r.place==="disk" ? DISK_NOTICE : "Файл сохранён в выбранном месте. Приложение этой копией не управляет.",
  dismissNotice:"Файл не сохранён.",
  confirmErrorSuffix:"",
  withReceipt:(row,receipt,replaced)=>({...withoutSaved(row,replaced as SaveFileProposal),saveReceipts:[...(row.saveReceipts??[]),receipt]}),
  withoutProposal:(row,proposal)=>withoutSaved(row,proposal),
};
function withoutSaved(row:ChatRow,proposal?:SaveFileProposal):ChatRow {
  const {saveProposals,...rest}=row,left=saveProposals?.filter(p=>p!==proposal) ?? [];
  return left.length ? {...rest,saveProposals:left} : rest;
}
const calendarHandler:ProposalHandler<CalendarProposal,CalendarReceipt>={
  kind:"calendar",
  fromRow:row=>row.role==="assistant"?row.calendarProposals:undefined,
  receiptFromRow:row=>row.role==="assistant"?row.calendarReceipts:undefined,
  present:({action,fields:f,event,calendar,overlaps})=>{
    const past=f.start<Date.now() && !f.rule?["Дата уже прошла"]:[], where="Календарь — "+calendarName(calendar);
    const reminder=f.reminders.length?"Напоминание — "+f.reminders.map(reminderText).join(", "):"Без напоминания";
    const busy=overlaps.map(o=>"В это время уже есть «"+o.title+"», "+(o.start.length>10?o.start.slice(11)+"–"+o.end.slice(11):"весь день"));
    if(action==="open")return {heading:"Изменить в приложении календаря",lines:[titleText(f),whenText(f),
      event!.hasGuests?"В событии есть другие участники. PersAI такие события не меняет.":"Это событие из серии. PersAI может удалить одно занятие, остальное меняется в календаре."],
      confirmLabel:"Открыть в календаре",workingLabel:"Открываю…",confirmIcon:"external-link",danger:false};
    if(action==="delete")return {heading:event!.repeats?"Удалить одно занятие?":"Удалить из календаря?",lines:[titleText(f),whenText(f),
      ...(event!.repeats?["Остальные занятия серии останутся"]:[]),where],note:"Вернуть событие из PersAI не получится.",
      confirmLabel:"Удалить",workingLabel:"Удаляю…",confirmIcon:"trash-2",danger:true};
    if(action==="update")return {heading:"Изменить событие?",lines:[titleText(event!),...(changeLines(event!,f)),
      ...(f.start!==event!.start?past:[]),where,...busy],
      confirmLabel:"Изменить",workingLabel:"Изменяю…",confirmIcon:"calendar",danger:false};
    return {heading:"Добавить в календарь?",
      lines:[f.title,whenText(f),...past,...(f.rule?["Повтор — "+repeatText(f.rule)]:[]),reminder,
        ...(f.location?["Место — "+f.location]:[]),...(f.notes?["Описание — "+f.notes]:[]),where,...busy],
      confirmLabel:"Добавить",workingLabel:"Добавляю…",confirmIcon:"calendar",danger:false};
  },
  presentReceipt:r=>{
    if(r.state==="done")return {text:(r.action==="delete"?"Удалено из календаря":"Открыто в календаре телефона")+"\n«"+r.title+"»\n"+r.when,undoable:false,undone:false};
    if(r.state==="unknown")return {text:"Не удалось проверить, "+(r.action==="create"?"добавлено":"изменено")+" ли событие\n«"+r.title+"». Откройте календарь телефона.",undoable:false,undone:false};
    const create=r.action==="create", {event}=r;
    return {text:(r.undone?create?"Событие удалено из календаря":"Прежнее событие возвращено"
        :(create?r.state==="verified"?"Добавлено в календарь":"Событие добавлено, но календарь сохранил не всё, как на карточке"
          :r.state==="verified"?"Событие изменено":"Событие изменено, но календарь сохранил не всё, как на карточке"))+
      "\n«"+titleText(r.undone && r.before || event)+"»\n"+whenText(r.undone && r.before || event)+
      (r.state==="differs" && !r.undone?"\n"+(event.reminders.length?"Напоминание — "+event.reminders.map(reminderText).join(", "):"Без напоминания"):""),
      undoable:!r.undone,undone:Boolean(r.undone),
      undoLabel:!create?"Вернуть как было":event.repeats?"Отменить создание серии":"Убрать из календаря"};
  },
  confirm:(profile,p,_selected,active)=>applyCalendarChange(profile,p,active),
  undo:undoCalendarChange,
  confirmNotice:r=>r.state==="done"?r.action==="delete"?"Удалено из календаря.":"Событие открыто в календаре телефона."
    :r.state==="unknown"?"Не удалось проверить, "+(r.action==="create"?"добавлено":"изменено")+" ли событие. Откройте календарь телефона."
    :(r.action==="create"?"Добавлено в календарь.":"Событие изменено.")+(r.state==="verified"?" Доступна отмена.":" Проверьте его в календаре."),
  dismissNotice:"Календарь не изменён.",
  confirmErrorSuffix:"",
  undoNotice:r=>r.action==="create"?"Событие удалено из календаря.":"Прежнее событие возвращено.",
  undoErrorSuffix:"",
  withReceipt:(row,receipt,replaced)=>{
    const receipts=row.calendarReceipts??[];
    return replaced && "fields" in replaced
      ? {...withoutCalendarCard(row,replaced),calendarReceipts:[...receipts,receipt]}
      : {...row,calendarReceipts:receipts.map(r=>r===replaced?receipt:r)};
  },
  withoutProposal:withoutCalendarCard,
};

// Registry order is presentation order only. A live proposal/receipt object
// is the identity of the rendered button. It is never accepted from the model.
export const proposalHandlers: ProposalHandler<any, any>[] = [
  sectionHandler, inboxTriageHandler, duplicateMergeHandler, moveNoteHandler, correctNoteHandler, exportHandler, calendarHandler, saveFileHandler,
];

const listed=(value:any):any[]=>Array.isArray(value)?value:value?[value]:[];

export function rowProposals(row:ChatRow) {
  return proposalHandlers.flatMap(handler=>{
    return listed(handler.fromRow(row)).map(proposal=>({handler,proposal}));
  });
}

export function rowReceipts(row:ChatRow) {
  return proposalHandlers.flatMap(handler=>{
    return listed(handler.receiptFromRow(row)).map(receipt=>({handler,receipt}));
  });
}

/** Older single-card callers can omit the target only when unambiguous. */
export function rowProposal(row:ChatRow, target?:object) {
  const actions=rowProposals(row);
  return target ? actions.find(a=>a.proposal===target)
    : !row.inboxApproval && !row.correctionProposals?.length && actions.length===1 ? actions[0] : undefined;
}

export function rowReceipt(row:ChatRow, target?:object) {
  const receipts=rowReceipts(row);
  return target ? receipts.find(a=>a.receipt===target)
    : !row.correctionReceipts?.length && receipts.length===1 ? receipts[0] : undefined;
}

export function targetsInbox(row:ChatRow, target?:object) {
  return Boolean(row.inboxApproval && (target ? target===row.inboxApproval : !rowProposals(row).length));
}
