import { File, FileMode } from "expo-file-system";
import { createDocumentAsync } from "../../modules/persai-export";
import { memoryErrorMessage } from "../local-memory/errors";
import { withNativeInteraction } from "../security/native-interaction";
import { saveToDisk } from "../yandex-disk/api";

/** The owner chooses the place with a button. The model never does. */
export type SavePlace = "phone" | "disk";
export const SAVE_PLACES: readonly { id: SavePlace; label: string; icon: "smartphone" | "hard-drive" }[] = [
  { id: "phone", label: "На телефон", icon: "smartphone" }, { id: "disk", label: "На Яндекс Диск", icon: "hard-drive" },
];
type Content = { write: (file: File) => void | Promise<void>; matches: (file: File) => boolean };
export type SaveReport = { stage: string; outcome: "saved" | "cancelled" | "failed"; cleanup?: "not_needed" | "deleted" | "failed" };

/** One new document in a folder the owner picks. `prepare` runs after the system
 * window, which may stay open for long: it repeats the checks and collects the
 * content. An existing file is never changed, a broken new one is removed. */
export async function saveToPhone(name: string, mime: string, prepare: () => Promise<Content>, report?: (result: SaveReport) => void): Promise<void> {
  let file: File | undefined;
  // Log the failed operation separately from cleanup. Never include a path,
  // error message, filename or note text in diagnostic metadata.
  let stage = "picker";
  try {
    await withNativeInteraction(async () => {
      const uri = await createDocumentAsync(name, mime);
      if (uri === null) { stage = "cancel"; return; }
      stage = "address";
      // Android returns a document URI. Never treat an Intent description as a path.
      if (!/^content:\/\/[^/\s]+\/\S+$/.test(uri))
        throw new Error("Не удалось получить адрес файла. Выберите место заново.");
      stage = "size";
      const chosen = new File(uri);
      // Cleanup is safe only after confirming we received an empty document.
      const size = chosen.size;
      if (size == null) throw new Error("Не удалось проверить размер файла. Файл не изменён.");
      if (size !== 0) throw new Error("Выбран файл, в котором уже есть данные. Он не изменён. Сохраните под другим именем.");
      file = chosen;
      stage = "recheck";
    });
    const picked = file as File | undefined;
    if (!picked) throw new Error("Место не выбрано. Файл не создан.");
    const content = await prepare();
    stage = "write";
    await content.write(picked);
    stage = "verify";
    if (!content.matches(picked)) throw new Error("written_file_differs");
  } catch (error) {
    const writing = stage === "write" || stage === "verify";
    let removed = true;
    try { (file as File | undefined)?.delete(); } catch { removed = false; }
    report?.({ stage, outcome: stage === "cancel" ? "cancelled" : "failed", cleanup: !file ? "not_needed" : removed ? "deleted" : "failed" });
    if (!removed) throw new Error(writing
      ? "Файл записан не полностью или не проверен, удалить его не удалось. Удалите его вручную."
      : memoryErrorMessage(error) + " В выбранном месте мог остаться пустой файл, удалите его вручную.");
    throw writing ? new Error("Не удалось записать файл. Неполный файл удалён.") : error;
  }
  report?.({ stage, outcome: "saved" });
}

/** 1 MB at a time: an original may take up to 80 MB. */
async function copyInto(source: File, target: File) {
  const input = source.open(FileMode.ReadOnly);
  try {
    const output = target.open(FileMode.WriteOnly);
    try {
      for (;;) {
        const bytes = input.readBytes(1024 * 1024);
        if (!bytes.length) break;
        output.writeBytes(bytes);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    } finally { output.close(); }
  } finally { input.close(); }
}

/** `open` rechecks access and returns a private readable copy; `close` removes it. */
export async function saveOriginal(profile: string, place: SavePlace, file: { name: string; mime: string },
  open: () => Promise<{ uri: string; close: () => void }>): Promise<void> {
  let copy: { uri: string; close: () => void } | undefined;
  try {
    if (place === "disk") {
      copy = await open();
      await saveToDisk(profile, new File(copy.uri), file.name);
      return;
    }
    await saveToPhone(file.name, file.mime || "application/octet-stream", async () => {
      copy = await open();
      const source = new File(copy.uri), size = source.size, md5 = source.md5;
      return { write: target => copyInto(source, target),
        matches: target => size > 0 && Boolean(md5) && target.size === size && target.md5 === md5 };
    });
  } finally { copy?.close(); }
}
export function removeCopy(uri: string) {
  try { const file = new File(uri); if (file.exists) file.delete(); } catch { /* A lock also clears private copies. */ }
}
