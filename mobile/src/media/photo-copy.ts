import { File } from "expo-file-system";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_SOURCE_BYTES } from "../direct-agent/chat-attachments";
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
