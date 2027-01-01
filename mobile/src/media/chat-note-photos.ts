import type { ChatAttachment } from "../direct-agent/chat-attachments";
import type { ChatDraft } from "../direct-agent/conversations";
import type { CameraPhotoDraft83 } from "./vision-chat-camera";
import type { ImportFile } from "./kinds";
import type { PickedOriginal } from "./pickChatAttachments";
import type { File } from "expo-file-system";

/** A picker handle or a one-card download, never serialized into chat history. */
export type NoteDocument = PickedOriginal | {
  id:string; name:string; size:number; mimeType?:string; folder:string;
  download:(target:File,signal:AbortSignal)=>Promise<void>;
};

type Source = { chatId:string; photo:ChatAttachment; originalUri?:string; draftId?:string };
const same = (a:ChatAttachment,b:ChatAttachment) => a.id === b.id && a.data === b.data && a.mime === b.mime;

const UNAVAILABLE = "Фото недоступно. Прикрепите его заново или сохраните без фото.";

/** Temporary ownership only. The store drops the entire set on lock or logout.
 * Never put the sources (including camera paths) on a persisted ChatDraft. */
export class ChatNotePhotos {
  private readonly sources = new Map<string,Source>();
  private readonly saving = new Map<string,{chatId:string; controller:AbortController}>();

  capture(chatId:string, camera:CameraPhotoDraft83) {
    const {attachment:photo, originalUri} = camera;
    if (this.sources.has(photo.id)) throw new Error("Снимок уже прикреплён.");
    this.sources.set(photo.id, {chatId,photo:{...photo},originalUri});
  }

  /** The full camera file behind a photo of the message, if there is one. */
  original(chatId:string,photo:ChatAttachment) {
    const item=this.sources.get(photo.id);
    return item?.chatId===chatId && item.originalUri ? {uri:item.originalUri,name:item.photo.name,mime:item.photo.mime} : undefined;
  }

  pendingBytes(chatId:string) {
    let size = 0;
    for (const item of this.sources.values()) {
      if (item.chatId===chatId && item.draftId) size += item.photo.size;
    }
    return size;
  }

  bind(chatId:string, draftId:string, photos:ChatAttachment[]):ChatDraft["photos"] {
    if (!photos.length) return;
    const items:Source[] = photos.map(photo => this.sources.get(photo.id) ?? {chatId,photo});
    if (items.some((s,i)=>s.chatId!==chatId || s.draftId || !same(s.photo,photos[i]))) return;
    // Camera entries may predate gallery selection. Reinsert in reviewed message order.
    items.forEach(item=>{
      this.sources.delete(item.photo.id);
      this.sources.set(item.photo.id,{...item,draftId});
    });
    return {count:items.length, originals:items.filter(s=>s.originalUri).length};
  }

  /** Keep a camera file through Send until the result, retry or clarification takes over. */
  release(chatId?:string, keep?:(photo:ChatAttachment,draftId?:string)=>boolean) {
    // A documents-only write has no photo source to revoke below.
    if (!keep) for (const active of this.saving.values())
      if (!chatId || chatId===active.chatId) active.controller.abort();
    for (const [key,item] of this.sources) {
      if ((chatId && item.chatId !== chatId) || keep?.(item.photo,item.draftId)) continue;
      if (item.draftId) this.saving.get(item.draftId)?.controller.abort();
      // A closed card returns the photo to the chat that still keeps it.
      if (item.draftId && keep?.(item.photo)) { this.sources.set(key,{...item,draftId:undefined}); continue; }
      if (item.originalUri) require("./vision-chat-camera").discardCameraPhotoDraft83(item.originalUri);
      this.sources.delete(key);
    }
  }

  files(chatId:string,draftId:string) {
    return [...this.sources.values()].filter(s=>s.chatId===chatId && s.draftId===draftId).map(s=>s.photo);
  }

  /** Stages every original bound to a card for one approved write, then removes the copies. */
  async withFiles<T>(chatId:string,draftId:string,expected:ChatDraft["photos"],documents:readonly NoteDocument[],
    write:(files:ImportFile[],signal:AbortSignal)=>Promise<T>):Promise<T> {
    const sources = [...this.sources.values()].filter(s=>s.chatId===chatId && s.draftId===draftId);
    if ((expected?.count ?? 0) !== sources.length || !sources.length && !documents.length ||
        (expected?.originals ?? 0) !== sources.filter(s=>s.originalUri).length)
      throw new Error(UNAVAILABLE);
    const {stageChatImageForNote83,discardCameraPhotoDraft83}:typeof import("./vision-chat-camera") = require("./vision-chat-camera");
    const controller = new AbortController();
    this.saving.set(draftId, {chatId,controller});
    const temporary:(()=>void)[] = [];
    try {
      const files:ImportFile[] = [];
      for (const {photo,originalUri} of sources) {
        if (controller.signal.aborted) throw new Error("Сохранение отменено.");
        const uri = originalUri ?? await stageChatImageForNote83(photo);
        if (!originalUri) temporary.push(()=>discardCameraPhotoDraft83(uri));
        files.push({uri,name:photo.name,mimeType:photo.mime});
      }
      for (const original of documents) {
        const uri = await stageDocument(original,controller.signal);
        temporary.push(()=>{
          const {File}:typeof import("expo-file-system") = require("expo-file-system");
          try { const file=new File(uri); if(file.exists) file.delete(); } catch { /* Also cleared on lock. */ }
        });
        files.push({uri,name:original.name,mimeType:original.mimeType});
      }
      if (controller.signal.aborted) throw new Error("Сохранение отменено.");
      return await write(files,controller.signal);
    } finally {
      this.saving.delete(draftId);
      for (const discard of temporary) discard();
    }
  }

  /** One note with the reviewed text and every chosen original of the message. */
  async save(profile:string,chatId:string,draft:ChatDraft,documents:NoteDocument[]=[],
    verifySources?:()=>Promise<void>):Promise<string> {
    if (draft.section || draft.newSection) throw new Error(UNAVAILABLE);
    const {saveMediaNote,MAX_TOTAL_ORIGINAL_BYTES}:typeof import("./attachments") = require("./attachments");
    if (documents.reduce((total,file)=>total+file.size,0)>MAX_TOTAL_ORIGINAL_BYTES)
      throw new Error("Размер вложений вместе не должен превышать 80 МБ.");
    return this.withFiles(chatId,draft.id,draft.photos,documents,async (files,signal)=>{
      // Even a confirmed draft can lose access to a source during a download.
      if (verifySources) await verifySources();
      if (signal.aborted) throw new Error("Сохранение отменено.");
      return saveMediaNote(profile, {
        title:draft.title,body:photoNoteBody(draft),files,sensitivity:draft.private ? "sensitive" : "standard",
        onReplay: previous=>{
          if (previous.recordStatus !== "active") throw new Error("Такая запись уже в архиве или корзине.");
        },
      },signal);
    });
  }
}

/** The chat keeps only a handle of the file. It must still be the same file. */
export async function stageDocument(original:NoteDocument,signal:AbortSignal):Promise<string> {
  if (signal.aborted) throw new Error("Сохранение отменено.");
  const {Directory,File,Paths}:typeof import("expo-file-system") = require("expo-file-system");
  const {copyAsync}:typeof import("expo-file-system/legacy") = require("expo-file-system/legacy");
  const directory = new Directory(Paths.cache,"persai-incoming");
  directory.create({intermediates:true,idempotent:true});
  const copy = new File(directory,original.id);
  try {
    if (copy.exists) copy.delete();
    if ("download" in original) {
      // The service adapter verifies both size and checksum before returning.
      await original.download(copy,signal);
    } else {
      await copyAsync({from:original.uri,to:copy.uri});
      if (copy.size!==original.size || copy.md5!==original.md5) throw new Error("changed");
    }
    if (signal.aborted) throw new Error("Сохранение отменено.");
    return copy.uri;
  } catch (error) {
    try { if (copy.exists) copy.delete(); } catch { /* Private cache only. */ }
    if (signal.aborted || "download" in original) throw error;
    throw new Error("Файл «"+original.name+"» изменился или недоступен. Прикрепите его заново или сохраните только текст.");
  }
}

/** Media import creates one note. Show extra fields as text before approval. */
export function photoNoteBody(draft:ChatDraft) {
  return [draft.body.trim(),draft.date,draft.person].filter(Boolean).join("\n");
}
