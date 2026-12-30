import * as Crypto from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_SOURCE_BYTES, type ChatAttachment } from "../direct-agent/chat-attachments";
import { chatFileFormat, readChatAttachments, safeChatFileFailure } from "../media/pickChatAttachments";
import type { TransferKind } from "../direct-agent/transfer-prompts";
import { downloadFromDisk, type DiskItem } from "./api";
import { DiskError } from "./errors";

/** The same formats and limits as a file attached to a message. */
export function diskFileFormat(file: DiskItem): { kind: TransferKind; max: number } | undefined {
  if (file.type !== "file") return;
  try {
    const { kind } = chatFileFormat({ name: file.name, mimeType: file.mime });
    return kind === "image" ? { kind: "photo", max: MAX_CHAT_IMAGE_SOURCE_BYTES } :
      kind === "audio" ? { kind: "audio", max: 20 * 1024 * 1024 } : { kind: "document", max: MAX_CHAT_FILE_BYTES };
  } catch { return; }
}
export const diskFileReadable = (file: DiskItem) => {
  const format = diskFileFormat(file);
  return Boolean(format && file.size !== 0 && (file.size ?? 0) <= format.max);
};
/** A temporary copy for one reading; it is deleted before the result is returned. */
export async function readDiskFile(profile: string, file: DiskItem, signal: AbortSignal): Promise<ChatAttachment | { unreadable: string }> {
  const format = diskFileFormat(file);
  if (!format) return { unreadable: "Формат файла не поддерживается." };
  const copy = new File(Paths.cache, "disk-" + Crypto.randomUUID() + (file.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? ""));
  try {
    await downloadFromDisk(profile, file, copy, format.max, signal);
    try { return (await readChatAttachments([{ uri: copy.uri, name: file.name, mimeType: file.mime }], signal, profile))[0]; }
    catch (error) {
      if (signal.aborted) throw error;
      return { unreadable: safeChatFileFailure(error) };
    }
  } catch (error) {
    if (signal.aborted || error instanceof DiskError) throw error;
    return { unreadable: safeChatFileFailure(error) };
  } finally { try { if (copy.exists) copy.delete(); } catch { /* The system clears its cache. */ } }
}
