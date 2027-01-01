import { MAX_CHAT_FILES, type ChatAttachment } from "../chat-attachments";
import type { DirectAgentOptions } from "../engine";
import { DiskError } from "../../yandex-disk/errors";
import type { DiskItem, DiskListing, DiskOriginal } from "../../yandex-disk/api";
import type { ToolSpec, TurnState } from "./types";

export const LIST_DISK = "list_disk_files", OPEN_DISK = "open_disk_file";
const ROWS = 50, PART_CHARS = 24_000;
const KINDS: Record<string, readonly string[]> = {
  document: ["document", "text", "spreadsheet", "book"], image: ["image"], audio: ["audio"],
};
const HINTS = {
  invalid_arguments: "folder — путь из прошлого ответа, \"/\" или null. nameContains — часть названия или null. kind — document, image, audio или null. order — name или newest. cursor — из прошлого ответа с теми же условиями или null.",
  unknown_folder: "Возьми путь папки из результата list_disk_files этого ответа или начни с \"/\".",
  unknown_file: "Возьми path файла из результата list_disk_files этого ответа.",
  unsupported_format: "Этот формат или размер PersAI не читает. Назови файл и папку, где он лежит, содержимое не додумывай.",
  permission_not_given: "Пользователь не разрешил читать этот файл. Не проси снова, продолжи без него.",
  file_limit: "За один ответ открывается не больше 3 файлов. Ответь по прочитанным и предложи продолжить.",
  invalid_offset: "offset — nextOffset из прошлой части этого файла или null для начала.",
};
const fail = (error: keyof typeof HINTS) => ({ error, hint: HINTS[error] });
/** Letter case and «ё» are spelling, not meaning. The words come from the model. */
const plain = (text: string) => text.normalize("NFC").toLocaleLowerCase("ru").replace(/ё/g, "е");

/** Only listed versions may become candidates on a note card. No file content
 * or access token is needed to propose saving the original. */
export function diskTools(options: DirectAgentOptions, turn: TurnState) {
  const disk = options.disk;
  const listings = new Map<string, DiskListing>();
  const known = new Map<string, DiskItem>();
  const texts = new Map<string, { file: DiskItem; text: string }>();
  const opened = new Set<string>();
  let images: { file: ChatAttachment; allowed: () => boolean }[] = [];
  if (!disk) return { specs: [] as ToolSpec[], takeImages: () => [] as ChatAttachment[] };
  const {readable}=disk;
  function attachable(file?:DiskItem):file is DiskOriginal {
    return file?.type==="file" && !!file.size && !!file.md5 && readable(file);
  }
  function originals(paths:unknown) {
    // Older clients may omit the field on an unrelated note. After seeing
    // files the model must specify the chosen paths or explicitly send [].
    if (paths===undefined && !listings.size) return [];
    if (!Array.isArray(paths) || paths.length>MAX_CHAT_FILES || new Set(paths).size!==paths.length) return;
    const files:DiskOriginal[]=[];
    for (const path of paths) {
      const file=known.get(path);
      if (!attachable(file)) return;
      files.push(file);
    }
    return files;
  }

  async function guarded(work: () => Promise<Record<string, unknown>>) {
    try { return await work(); }
    catch (error) {
      if (!(error instanceof DiskError)) throw error;
      if (error.code === "file_changed" || error.code === "not_found") {
        listings.clear();
        known.clear();
        texts.clear();
      }
      return { error: error.code, hint: error.message + " Скажи об этом прямо, отсутствие файла это не доказывает." };
    }
  }
  const specs: ToolSpec[] = [{
    definition: { name: LIST_DISK,
      description: "Посмотреть папки и файлы на Яндекс Диске владельца. folder — папка, \"/\" — корень, null — файлы всего Диска без папок. nameContains ищет часть названия, внутри файлов не ищет. order=newest — сначала недавно изменённые. Результат — только названия и сведения о файлах.",
      parameters: { type: "object", properties: {
        folder: { type: ["string", "null"] }, nameContains: { type: ["string", "null"] },
        kind: { type: ["string", "null"], enum: ["document", "image", "audio", null] },
        order: { type: "string", enum: ["name", "newest"] }, cursor: { type: ["string", "null"] },
      }, required: ["folder", "nameContains", "kind", "order", "cursor"], additionalProperties: false } },
    effect: "read",
    execute: args => guarded(async () => {
      const { folder, nameContains, kind, order, cursor } = args;
      const start = cursor === null ? 0 : typeof cursor === "string" && /^\d{1,5}$/.test(cursor) ? Number(cursor) : -1;
      if ((folder !== null && typeof folder !== "string") || (order !== "name" && order !== "newest") || start < 0 ||
          (nameContains !== null && (typeof nameContains !== "string" || !nameContains.trim() || nameContains.length > 200)) ||
          (kind !== null && (typeof kind !== "string" || !KINDS[kind]))) return fail("invalid_arguments");
      const root = folder === "/" || folder === "disk:/";
      if (folder !== null && !root && known.get(folder)?.type !== "folder") return fail("unknown_folder");
      const place = folder === null ? "*" : root ? "disk:/" : folder;
      let listing = listings.get(place);
      if (!listing) {
        options.status?.("Смотрю файлы на Яндекс Диске");
        listing = await disk.list(folder === null ? null : place);
        listings.set(place, listing);
      }
      const part = typeof nameContains === "string" ? plain(nameContains.trim()) : "";
      const rows = listing.items.filter(f => (!part || plain(f.name).includes(part)) &&
        (kind === null || (f.type === "file" && KINDS[kind as string].includes(f.media ?? ""))))
        .sort((a, b) => order === "newest"
          ? (Date.parse(b.modified ?? "") || 0) - (Date.parse(a.modified ?? "") || 0) || a.path.localeCompare(b.path)
          : (a.type === b.type ? 0 : a.type === "folder" ? -1 : 1) || a.name.localeCompare(b.name, "ru") || a.path.localeCompare(b.path));
      if (start && start >= rows.length) return fail("invalid_arguments");
      const page = rows.slice(start, start + ROWS), more = start + ROWS < rows.length;
      for (const file of page) known.set(file.path, file);
      return { scope: "yandex_disk_names",
        items: page.map(file => ({ path:file.path, name:file.name, type:file.type, size:file.size, modified:file.modified,
          ...(file.type === "file" ? { readable: readable(file), attachable:attachable(file) } : {}) })),
        matched: rows.length, checked: listing.items.length, complete: listing.complete, more, cursor: more ? String(start + ROWS) : null,
        ...(!listing.complete ? { hint: "Просмотрена только часть Диска. Отсутствие файла в списке не доказывает, что его нет. Проверь нужную папку отдельно." } :
          !rows.length && part ? { hint: "Файла с такой частью названия здесь нет. Попробуй другое слово, короче или без окончания. Содержимое файлов этот поиск не проверяет." } : {}) };
    }),
    verify: r => r.scope === "yandex_disk_names" && Array.isArray(r.items) ? r.items.length ? "found" : "empty" : "failed",
  }, {
    definition: { name: OPEN_DISK,
      description: "Прочитать файл с Яндекс Диска по path из list_disk_files: PDF, текст, аудио или фото, если readable=true. Текст приходит частями, продолжение — с offset=nextOffset. Фото видно в следующем шаге. Разрешение на чтение приложение спросит само.",
      parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: ["integer", "null"] } },
        required: ["path", "offset"], additionalProperties: false } },
    effect: "read",
    execute: args => guarded(async () => {
      const file = typeof args.path === "string" ? known.get(args.path) : undefined;
      if (!file || file.type !== "file") return fail("unknown_file");
      const offset = args.offset ?? 0;
      let read = texts.get(file.path);
      if (!Number.isSafeInteger(offset) || Number(offset) < 0 || (Number(offset) > 0 && (!read || Number(offset) >= read.text.length)))
        return fail("invalid_offset");
      if (!read) {
        if (!disk.readable(file)) return fail("unsupported_format");
        if (!opened.has(file.path) && opened.size >= MAX_CHAT_FILES) return fail("file_limit");
        opened.add(file.path);
        options.status?.("Читаю файл с Яндекс Диска");
        const result = await disk.open(file);
        if (!result) return fail("permission_not_given");
        if ("unreadable" in result) return { error: "not_readable", hint: result.unreadable + " Содержимое не додумывай." };
        if (result.file.kind === "image") {
          images.push(result);
          return { scope: "yandex_disk_file", path: file.path, name: file.name, image: "next_step" };
        }
        read = { file, text: result.file.data };
        texts.set(file.path, read);
        turn.openedTexts.push(read.text);
      }
      const end = Math.min(read.text.length, Number(offset) + PART_CHARS);
      return { scope: "yandex_disk_file", path: file.path, name: file.name, modified: file.modified,
        content: read.text.slice(Number(offset), end), offset: Number(offset), totalChars: read.text.length,
        hasMore: end < read.text.length, ...(end < read.text.length ? { nextOffset: end } : {}) };
    }),
    verify: r => r.scope === "yandex_disk_file" && (typeof r.content === "string" || r.image === "next_step") ? "read" : "failed",
  }];
  return { specs, originals,
    /** The picture goes once, with the next request, if sending is still allowed. */
    takeImages() {
      const ready = images.filter(image => image.allowed()).map(image => image.file);
      images = [];
      return ready;
    } };
}
