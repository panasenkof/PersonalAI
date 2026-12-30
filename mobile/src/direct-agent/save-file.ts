import type { SavePlace } from "../media/save-file";
import { readAllowedRecord, type CatalogHandle } from "../local-memory/agent-catalog";
import { localMemorySessionUnlocked } from "../local-memory/storage";
import type { Attachment } from "../media/attachments";
import type * as SQLite from "expo-sqlite";

/** One original leaves PersAI after the owner's tap. The model sees its name and
 * size only; the content goes from the encrypted store straight to the place. */
export type SaveFileProposal = {
  name: string; mime: string; size: number;
  origin: { kind: "note"; attachment: Attachment; version: number; title: string } | { kind: "message"; key: string };
  /** Set for the confirmation alone: makes a private checked copy of the message's file. */
  stage?: () => Promise<PrivateCopy>;
};
export type PrivateCopy = { uri: string; close: () => void };
export type SaveFileReceipt = { name: string; place: SavePlace };
export type SaveFileChoice = { choose: { attachmentId: string; name: string; size: number }[] };

export async function previewNoteFile(db: Pick<SQLite.SQLiteDatabase, "getAllAsync" | "getFirstAsync">, note: Pick<CatalogHandle, "id"> & { version?: number },
  attachmentId: string | null): Promise<SaveFileProposal | SaveFileChoice | undefined> {
  // A photo found by its look has no read version. Access is checked just the same.
  const version = note.version ?? (await db.getFirstAsync<{ version: number }>("SELECT record_version AS version FROM memory_entities WHERE id=?", [note.id]))?.version;
  if (!version) return;
  const record = await readAllowedRecord(db, { id: note.id, version });
  if (!record) return;
  const files = await db.getAllAsync<Attachment>("SELECT * FROM memory_attachments WHERE entity_id=? ORDER BY created_at,id", [note.id]);
  const file = attachmentId === null ? files.length === 1 ? files[0] : undefined : files.find(f => f.id === attachmentId);
  if (!file) return { choose: files.map(({ id, name, size }) => ({ attachmentId: id, name, size })) };
  return { name: file.name, mime: file.mime, size: file.size,
    origin: { kind: "note", attachment: file, version, title: record.title?.trim() || "Без названия" } };
}

export async function confirmSaveFile(profile: string, proposal: SaveFileProposal, place: SavePlace, active: () => boolean): Promise<SaveFileReceipt> {
  const { saveOriginal, removeCopy }: typeof import("../media/save-file") = require("../media/save-file");
  const { origin, stage, name, mime, size } = proposal;
  const check = () => { if (!active() || !localMemorySessionUnlocked()) throw new Error("Действие устарело. Файл не записан."); };
  check();
  await saveOriginal(profile, place, { name, mime }, async () => {
    check();
    let copy: PrivateCopy | undefined;
    if (origin.kind === "note") {
      const { materializeAttachment }: typeof import("../media/attachments") = require("../media/attachments");
      const uri = await materializeAttachment(profile, origin.attachment, undefined, { attachmentId: origin.attachment.id, recordId: origin.attachment.entity_id,
        recordVersion: origin.version, name, mime, size, kind: "document", metadataOnly: true, originalTime: null, originalPage: null });
      copy = { uri, close: () => removeCopy(uri) };
    } else copy = await stage?.();
    if (!copy) throw new Error("Файл больше недоступен. Прикрепите его заново.");
    try { check(); } catch (error) { copy.close(); throw error; }
    return copy;
  });
  return { name, place };
}
export function validSaveReceipt(value: unknown): value is SaveFileReceipt {
  const r = value as SaveFileReceipt | undefined;
  return Boolean(r) && typeof r === "object" && typeof r!.name === "string" && r!.name.length > 0 && r!.name.length <= 255 &&
    (r!.place === "phone" || r!.place === "disk");
}
