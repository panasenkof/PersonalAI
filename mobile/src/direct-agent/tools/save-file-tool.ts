import type { DirectAgentOptions } from "../engine";
import type { SaveFileProposal } from "../save-file";
import type { ToolSpec, TurnState } from "./types";

export const SAVE_FILE = "propose_save_file";
/** The same number of independent cards as for note corrections. */
const MAX_CARDS = 5;
const HINTS = {
  invalid_arguments: "Для файла из записи передай noteId, а attachmentId — если нужный файл не единственный. Для файла из сообщения передай только photo или только document. Остальное — null.",
  unknown_note: "Этой записи не было в результатах текущего ответа. Сначала найди её через search_local_notes, list_local_notes или search_local_photos.",
  not_available: "Запись закрыта, изменилась или файла в ней нет. Повтори поиск.",
  original_missing: "Оригинал этого файла больше не доступен приложению. Попроси прикрепить его снова. Текст или уменьшенную копию вместо него не сохраняй.",
  already_proposed: "Карточка этого файла уже показана.",
  save_limit: "За один ответ до 5 карточек. Назови оставшиеся файлы и предложи продолжить следующим сообщением.",
};
const fail = (error: keyof typeof HINTS) => ({ error, hint: HINTS[error] });
const fileKey = ({ origin }: SaveFileProposal) => origin.kind === "note" ? origin.attachment.id : origin.key;

/** One card for one original. The place is the owner's choice on the card. */
export function saveFileTool(options: DirectAgentOptions, turn: TurnState) {
  const proposals: SaveFileProposal[] = [], save = options.saveFile;
  const photos = options.localPhotoCount || 0, documents = save?.documents ?? [];
  const nullable = (type: string, description: string) => ({ type: [type, "null"], description });
  const fields = {
    noteId: nullable("string", "id записи с файлом из результатов этого ответа. Для файла из сообщения null."),
    attachmentId: nullable("string", "Какой файл записи. null, если он один или id неизвестен: приложение вернёт список."),
    ...(photos ? { photo: nullable("integer", "Номер фото из сообщения от 1 до " + photos + " или null.") } : {}),
    ...(documents.length ? { document: nullable("integer", "Номер файла из сообщения: " + documents.map((name, i) => (i + 1) + " — " + JSON.stringify(name)).join(", ") + ". Или null.") } : {}),
  };
  const specs: ToolSpec[] = save && !options.skipLocalMemory ? [{
    effect: "proposal",
    definition: { name: SAVE_FILE,
      description: "Предложить сохранить один исходный файл, фото или скан из записи либо из сообщения на телефон или на Яндекс Диск. Один вызов — один файл, до 5 за ответ. Место выбирает пользователь кнопкой на карточке. Содержимое файла тебе не показывается.",
      parameters: { type: "object", properties: fields, required: Object.keys(fields), additionalProperties: false } },
    async execute(args) {
      const { noteId, attachmentId, photo = null, document = null } = args;
      const source = photo !== null ? { value: photo, count: photos } : { value: document, count: documents.length };
      if (Object.keys(args).some(key => !Object.hasOwn(fields, key)) || [noteId, photo, document].filter(v => v !== null).length !== 1 ||
          (attachmentId !== null && (typeof attachmentId !== "string" || noteId === null)) ||
          (noteId !== null ? typeof noteId !== "string" : !Number.isInteger(source.value) || Number(source.value) < 1 || Number(source.value) > source.count))
        return fail("invalid_arguments");
      if (proposals.length >= MAX_CARDS) return fail("save_limit");
      let proposal: SaveFileProposal | undefined;
      if (typeof noteId === "string") {
        const version = turn.noteHandles.get(noteId);
        if (!version && !turn.photoMatches.some(match => match.id === noteId)) return fail("unknown_note");
        const found = await save.note(noteId, version, attachmentId as string | null);
        if (!found || ("choose" in found && !found.choose.length)) return fail("not_available");
        if ("choose" in found) return { error: "choose_file", files: found.choose, hint: "Выбери файл по просьбе пользователя и передай attachmentId. Если выбор неясен, спроси, назвав файлы." };
        proposal = found;
      } else {
        proposal = save.message(photo !== null ? "photo" : "document", Number(source.value));
        if (!proposal) return fail("original_missing");
      }
      if (proposals.some(p => fileKey(p) === fileKey(proposal))) return fail("already_proposed");
      proposals.push(Object.freeze(proposal));
      return { status: "awaiting_user_confirmation", saved: false, requiresUserTap: true, name: proposal.name, size: proposal.size,
        places: ["На телефон", "На Яндекс Диск"] };
    },
    verify: r => r.status === "awaiting_user_confirmation" && r.saved === false ? "pending_confirmation" : "failed",
  }] : [];
  return { specs, proposals: () => proposals };
}
