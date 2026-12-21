import type { ChatAttachment } from "../direct-agent/chat-attachments";
import type { ChatDraft } from "../direct-agent/conversations";
import type { CameraPhotoDraft83 } from "./vision-chat-camera";
import type { ImportFile } from "./kinds";

type Source = { chatId:string; photo:ChatAttachment; originalUri?:string; draftId?:string };
const same = (a:ChatAttachment,b:ChatAttachment) => a.id === b.id && a.data === b.data && a.mime === b.mime;

/** Temporary ownership only. The store drops the entire set on lock or logout.
 * Never put the sources (including camera paths) on a persisted ChatDraft. */
export class ChatNotePhotos {
  private readonly sources = new Map<string,Source>();
  private readonly saving = new Map<string,AbortController>();

  capture(chatId:string, camera:CameraPhotoDraft83) {
    const {attachment:photo, originalUri} = camera;
    if (this.sources.has(photo.id)) throw new Error("Снимок уже прикреплён.");
    this.sources.set(photo.id, {chatId,photo:{...photo},originalUri});
  }

  pendingBytes(chatId:string) {
    let size = 0;
    for (const item of this.sources.values()) {
      if (item.chatId===chatId && item.draftId) size += item.photo.size;
    }
    return size;
  }

  owner(chatId:string, photos:ChatAttachment[]) {
    const id = photos.length ? this.sources.get(photos[0].id)?.draftId : undefined;
    if (!id) return;
    const bound = this.files(chatId,id);
    if (bound.length===photos.length && photos.every((p,i)=>same(bound[i],p))) return id;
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
    for (const [key,item] of this.sources) {
      if ((chatId && item.chatId !== chatId) || keep?.(item.photo,item.draftId)) continue;
      if (item.draftId) this.saving.get(item.draftId)?.abort();
      if (item.originalUri) require("./vision-chat-camera").discardCameraPhotoDraft83(item.originalUri);
      this.sources.delete(key);
    }
  }

  files(chatId:string,draftId:string) {
    return [...this.sources.values()].filter(s=>s.chatId===chatId && s.draftId===draftId).map(s=>s.photo);
  }

  async save(profile:string,chatId:string,draft:ChatDraft):Promise<string> {
    const sources = [...this.sources.values()].filter(s=>s.chatId===chatId && s.draftId===draft.id);
    if (!draft.photos || !sources.length || draft.photos.count !== sources.length ||
        draft.photos.originals !== sources.filter(s=>s.originalUri).length || draft.section || draft.newSection)
      throw new Error("Фото недоступно. Прикрепите его заново или сохраните без фото.");
    const {stageChatImageForNote83,discardCameraPhotoDraft83}:typeof import("./vision-chat-camera") = require("./vision-chat-camera");
    const {saveMediaNote}:typeof import("./attachments") = require("./attachments");
    const controller = new AbortController();
    this.saving.set(draft.id, controller);
    const temporary:string[] = [];
    try {
      const files:ImportFile[] = [];
      for (const {photo,originalUri} of sources) {
        if (controller.signal.aborted) throw new Error("Сохранение отменено.");
        const uri = originalUri ?? await stageChatImageForNote83(photo);
        if (!originalUri) temporary.push(uri);
        files.push({uri,name:photo.name,mimeType:photo.mime});
      }
      if (controller.signal.aborted) throw new Error("Сохранение отменено.");
      return await saveMediaNote(profile, {
        title:draft.title,body:photoNoteBody(draft),files,sensitivity:"standard",
        onReplay: previous=>{
          if (previous.recordStatus !== "active") throw new Error("Такая запись уже в архиве или корзине.");
        },
      },controller.signal);
    } finally {
      this.saving.delete(draft.id);
      for (const uri of temporary) discardCameraPhotoDraft83(uri);
    }
  }
}

/** Media import creates one note. Show extra fields as text before approval. */
export function photoNoteBody(draft:ChatDraft) {
  return [draft.body.trim(),draft.date,draft.person].filter(Boolean).join("\n");
}
