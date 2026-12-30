import {localMemoryRepository} from "../local-memory/repository";
import {collectionPath,ensureSections} from "../local-memory/sections";
import {proposableMemorySections} from "../direct-agent/memory";
import {loadTelegramTargetId,saveTelegramTargetId,type TelegramImportChannel} from "./settings";

export type TelegramImportTarget={collectionId:string};
/** The owner's explicit choice of the private Inbox. Nothing chosen means ordinary Notes. */
export const TELEGRAM_INBOX="inbox";
export type TelegramTargetOption={id:string;name:string};

/** Validate against the same authoritative collection/ACL view as the assistant. */
export async function telegramTargetOptions(profile:string):Promise<TelegramTargetOption[]>{
  const repo=await localMemoryRepository(profile);
  const collections=await repo.listCollections();
  const proposals=await proposableMemorySections(profile,repo);
  const allowed=new Set(proposals.map(p=>p.path||p.name));
  return collections.filter(c=>c.sensitivity==="standard"&&
    allowed.has(collectionPath(c,collections))).map(c=>({
      id:c.id,name:collectionPath(c,collections),
    }));
}
export async function requireTelegramTarget(profile:string,target?:TelegramImportTarget):Promise<{
  collectionId?:string;sensitivity:"standard"|"sensitive";
}>{
  if(!target){
    const sections=await ensureSections(await localMemoryRepository(profile));
    const notes=sections.find(c=>c.slug==="notes");
    if(!notes)throw new Error("telegram_target_unavailable");
    return {collectionId:notes.id,sensitivity:"standard"};
  }
  // Without a section saveMediaNote resolves or creates the private Inbox.
  if(target.collectionId===TELEGRAM_INBOX)return {sensitivity:"sensitive"};
  if(!target.collectionId||!((await telegramTargetOptions(profile)).some(x=>x.id===target.collectionId)))
    throw new Error("telegram_target_unavailable");
  return {collectionId:target.collectionId,sensitivity:"standard"};
}
export async function loadTelegramImportTarget(profile:string,channel:TelegramImportChannel):
 Promise<TelegramImportTarget|undefined>{
  const id=await loadTelegramTargetId(profile,channel);
  if(!id)return undefined;
  if(id===TELEGRAM_INBOX)return {collectionId:id};
  return (await telegramTargetOptions(profile)).some(x=>x.id===id)?{collectionId:id}:undefined;
}
export async function chooseTelegramImportTarget(profile:string,channel:TelegramImportChannel,id:string){
  if(id)await requireTelegramTarget(profile,{collectionId:id});
  await saveTelegramTargetId(profile,channel,id);
}

// Used only at a write boundary: do not silently reroute a previously selected
// section into another one when its ACL has changed.
export async function loadTelegramTargetForWrite(profile:string,channel:TelegramImportChannel):
 Promise<TelegramImportTarget|undefined>{
  const id=await loadTelegramTargetId(profile,channel);
  if(!id)return undefined;
  return requireTelegramTarget(profile,{collectionId:id}).then(()=>({collectionId:id}));
}
