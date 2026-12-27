import { File } from "expo-file-system";
import { MAX_CHAT_FILES, type ChatAttachment } from "../direct-agent/chat-attachments";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { STANDARD_COLLECTIONS_SQL } from "../local-memory/sections";
import type { Attachment } from "./attachments";

/** Saved photos the owner's model may be shown. The same rule as for sending a
 * saved original from its card: the note and its section are both open. */
const FROM_OPEN_PHOTOS =
  "FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id " +
  "JOIN memory_collections c ON c.id=e.collection_id " +
  "WHERE e.record_status='active' AND e.domain='notes' AND e.sensitivity='standard' " +
  "AND c.sensitivity='standard' AND e.collection_id IN " + STANDARD_COLLECTIONS_SQL +
  " AND a.mime IN ('image/jpeg','image/png','image/webp') ";

export async function savedPhotoCounts(profile:string,ids:readonly string[]):Promise<Map<string,number>> {
  if (!ids.length) return new Map();
  const rows = await withLocalMemoryDatabase(profile, db => db.getAllAsync<{id:string;photos:number}>(
    "SELECT e.id AS id, COUNT(*) AS photos " + FROM_OPEN_PHOTOS +
    "AND e.id IN (" + ids.map(()=>"?").join(",") + ") GROUP BY e.id", [...ids]));
  return new Map(rows.map(row=>[row.id,row.photos]));
}

export type SavedPhotos = {
  title:string;
  total:number;
  /** Attachment ids: shown now, then the ones the model may ask for next. */
  ids:string[];
  otherIds:string[];
  /** Decrypts the originals. Access and the note version are checked again. */
  read:()=>Promise<ChatAttachment[]>;
};

/** Undefined when the note is closed, changed or has no such photo. */
export async function savedPhotos(profile:string,noteId:string,photoAttachmentId:string|undefined,
  signal:AbortSignal):Promise<SavedPhotos|undefined> {
  const check=()=>{ if (signal.aborted || !localMemorySessionUnlocked()) throw new Error("application_locked"); };
  check();
  const rows = await withLocalMemoryDatabase(profile, db =>
    db.getAllAsync<Attachment & {note_title:string|null;note_version:number}>(
      "SELECT a.*, e.title AS note_title, e.record_version AS note_version " + FROM_OPEN_PHOTOS +
      "AND e.id=? ORDER BY a.created_at,a.id", [noteId]));
  check();
  const chosen = photoAttachmentId ? rows.filter(row=>row.id===photoAttachmentId) : rows.slice(0,MAX_CHAT_FILES);
  if (!chosen.length) return;
  return {
    title:(rows[0].note_title?.trim() || "Без названия").slice(0,160),
    total:rows.length,
    ids:chosen.map(row=>row.id),
    otherIds:rows.filter(row=>!chosen.includes(row)).map(row=>row.id),
    async read() {
      const {materializeAttachment}:typeof import("./attachments") = require("./attachments");
      const {readChatAttachments}:typeof import("./pickChatAttachments") = require("./pickChatAttachments");
      const photos:ChatAttachment[] = [];
      for (const row of chosen) {
        check();
        const uri = await materializeAttachment(profile,row,signal,{
          attachmentId:row.id, recordId:noteId, recordVersion:row.note_version,
          name:row.name, mime:row.mime, size:row.size, kind:"image",
          metadataOnly:true, originalTime:null, originalPage:null,
        });
        try {
          photos.push(...await readChatAttachments([{uri,name:row.name,mimeType:row.mime}],signal,profile));
        } finally {
          try { const file=new File(uri); if (file.exists) file.delete(); } catch { /* AppLock also purges previews. */ }
        }
      }
      check();
      return photos;
    },
  };
}
