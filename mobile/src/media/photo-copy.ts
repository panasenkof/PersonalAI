import { toByteArray } from "base64-js";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { checkedChatAttachments, MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_SOURCE_BYTES, type ChatAttachment } from "../direct-agent/chat-attachments";
import { localMemorySessionUnlocked } from "../local-memory/storage";

/** One copy rule for every photo a model reads, in the chat or from a note.
 * Downsample only oversized images on-device. The source file is never
 * overwritten: an original saved as a note is kept byte-exact. Bounded JPEG
 * copies are disposable and are never sent to a provider without the user's
 * normal explicit send action.
 */
export async function photoForModel(uri:string, size:number, signal:AbortSignal):Promise<{uri:string;mime:string;temporary:boolean}>{
  if(size<=MAX_CHAT_FILE_BYTES)return {uri,mime:"",temporary:false};
  if(size>MAX_CHAT_IMAGE_SOURCE_BYTES)throw new Error("Для чата выберите фото до 80 МБ. Большие оригиналы сохраните как заметку.");
  const check=()=>{if(signal.aborted || !localMemorySessionUnlocked())throw new Error("Выбор файлов прерван.");};
  let previous="";
  try{
    // Never shrink an already suitable original. Quality is intentionally high;
    // only if needed, reduce dimensions to fit the bounded chat payload.
    for(const width of [2560, 2048, 1600, 1280]){
      check();
      const resized=await manipulateAsync(uri,[{resize:{width}}],{compress:0.88,format:SaveFormat.JPEG});
      if(previous) {try {const old=new File(previous);if(old.exists)old.delete();}catch {}}
      previous=resized.uri;
      check();
      const bytes=new File(previous).size;
      if(bytes>0 && bytes<=MAX_CHAT_FILE_BYTES){
        const ready=previous;
        previous="";
        return {uri:ready,mime:"image/jpeg",temporary:true};
      }
    }
    throw new Error("Не удалось подготовить фото для чата. Попробуйте сохранить оригинал в заметку.");
  }catch(e){
    if(e instanceof Error && e.message.startsWith("Не удалось подготовить фото"))throw e;
    if(signal.aborted || !localMemorySessionUnlocked())throw new Error("Выбор файлов прерван.");
    throw new Error("Не удалось уменьшить фотографию для чата. Оригинал не изменён.");
  }finally{
    if(previous) {try {const f=new File(previous);if(f.exists)f.delete();}catch {}}
  }
}

/** The copy that leaves for a picture search: upright, at most 1280 px and
 * re-encoded, so the place and time of shooting stay on the phone. */
export const photoForWebSearch=(photo:ChatAttachment, signal:AbortSignal)=>smallCopy(photo,signal,1280,0.8);

/** The small picture under a sent message. A chat keeps it instead of the photo:
 * full photos would soon make the chat too large to be searched. */
export async function photoThumbnail(photo:ChatAttachment, signal:AbortSignal):Promise<ChatAttachment>{
  const data=await smallCopy(photo,signal,320,0.7);
  return checkedChatAttachments([{...photo,mime:"image/jpeg",data}])[0];
}

async function smallCopy(photo:ChatAttachment, signal:AbortSignal, side:number, compress:number):Promise<string>{
  const check=()=>{if(signal.aborted || !localMemorySessionUnlocked())throw new Error("Поиск по снимку прерван.");};
  const item=checkedChatAttachments([photo])[0];
  if(item.kind!=="image")throw new Error("Для поиска нужен снимок.");
  check();
  const files:string[]=[];
  try{
    const directory=new Directory(Paths.cache,"persai-web-photo");
    directory.create({idempotent:true,intermediates:true});
    const source=new File(directory,Crypto.randomUUID()+(item.mime==="image/png" ? ".png" : item.mime==="image/webp" ? ".webp" : ".jpg"));
    files.push(source.uri);
    source.write(toByteArray(item.data));
    const save={compress,format:SaveFormat.JPEG};
    let copy=await manipulateAsync(source.uri,[],save);
    files.push(copy.uri);
    check();
    if(Math.max(copy.width,copy.height)>side){
      copy=await manipulateAsync(source.uri,[{resize:copy.width>=copy.height ? {width:side} : {height:side}}],save);
      files.push(copy.uri);
      check();
    }
    const data=await new File(copy.uri).base64();
    check();
    if(!data)throw new Error("Не удалось подготовить снимок для поиска.");
    return data;
  }finally{
    for(const uri of files)try{const file=new File(uri);if(file.exists)file.delete();}catch{/* disposable cache */}
  }
}
