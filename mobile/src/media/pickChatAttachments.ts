import { incomingName } from './kinds';
import { Platform } from "react-native";
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import { File, FileMode } from 'expo-file-system';
import { extractPdfPages, pdfCoverageMessage } from './pdf-pages';
import { readPdfTextWindows } from './pdf-window-reader';
import { readUtf8SourceSlices } from './document-chunks';
import { readFile, type FileReading } from './extract';
import { readerLabel } from './producers';
import { loadTransferPrompts, needsTransferPrompt, type TransferKind } from '../direct-agent/transfer-prompts';
import { localMemorySessionUnlocked } from '../local-memory/storage';
import { withNativeInteraction } from '../security/native-interaction';
import { chatAttachmentAdmissionIssue, checkedChatAttachments, MAX_CHAT_FILE_BYTES, MAX_CHAT_IMAGE_SOURCE_BYTES, MAX_CHAT_FILES, MAX_CHAT_TEXT_CHARS, type ChatAttachment } from '../direct-agent/chat-attachments';

/** Per-file picker failures never become chat attachments. The user can
 * select only failed files again; already accepted ones remain in the draft.
 * Share uses the existing strict readChatAttachments path until its own UI
 * can display failures per material (H3).
 */
export type ChatFileFailure = {name:string; reason:string};
/** Local handle only. Never put this in ChatAttachment, navigation or model data. */
export type PickedOriginal = {id:string; uri:string; name:string; mimeType?:string|null; size:number; md5:string};
export type ChatFilePickResult = {files:ChatAttachment[]; failures:ChatFileFailure[]; originals?:PickedOriginal[]};

/** Stable, privacy-safe diagnostics for picker and Android Share. */
export function safeChatFileFailure(error:unknown):string {
  const message=error instanceof Error ? error.message : "";
  // Only fixed human-readable phrases reach the UI. Never leak a provider URI,
  // a local cache path or an arbitrary native exception.
  if (message.startsWith("В чат можно прикрепить")) return "Формат файла не поддерживается в чате.";
  if (message.includes("Для работы офлайн") || message.startsWith("Google на телефоне")) return message;
  if (message.includes("20 МБ")) return "Аудиофайл превышает 20 МБ.";
  if (message.includes("Нет распознанной речи")) return "В аудио не удалось распознать речь.";
  if (message.includes("Текст записи превышает")) return "Расшифровка длиннее 60 000 символов. Она не обрезана и не добавлена, разделите запись.";
  if (message.includes("Длительность записи")) return "Запись длиннее 20 минут или длительность неизвестна.";
  if (message.includes("не удалось прочитать аудиофайл")) return "Не удалось прочитать аудио или кодек не поддерживается.";
  if (message.includes("не является PDF")) return "Файл не является настоящим PDF.";
  if (message.includes("текстовый слой")) return "В PDF нет читаемого текстового слоя.";
  if (message.includes("защищён паролем")) return "PDF защищён паролем.";
  if (message.includes("6 МБ")) return message.includes("PDF") ? "PDF превышает 6 МБ." : "Файл превышает 6 МБ.";
  if (message.includes("240 000") || message.includes("doc_text_memory_bound")) return "Документ превышает ресурсный предел защищённого черновика — 240 000 символов. Это не предел выбранной модели. Файл не прикреплён.";
  if (message.includes("80 МБ")) return "Фотография превышает 80 МБ.";
  if (message.includes("не поддерживается"))
    return "Формат файла не поддерживается в чате.";
  if (message.includes("UTF-8")) return "Не удалось прочитать текстовый файл UTF-8.";
  if (message.includes("Чтение страниц PDF") || message.includes("системным средством") ||
      message.includes("системного извлечения текста PDF"))
    return "Чтение PDF недоступно на этом устройстве.";
  return "Не удалось подготовить файл. Проверьте формат и доступ.";
}

const formats = {
  photo: ['image/jpeg','image/png','image/webp'],
  document: ['application/pdf','text/*','application/json'],
  audio: ['audio/mpeg','audio/mp3','audio/mp4','audio/x-m4a','audio/wav','audio/x-wav','audio/ogg','audio/flac','audio/aac','audio/x-aac'],
};
export type ChatFileCategory = keyof typeof formats | "all";

// Android providers can omit or understate the size. Bound the actual read,
// yield periodically for lock/cancel and always close both descriptors.
async function stageContent(uri:string, copy:File, max:number, reason:string, check:()=>void) {
  const input=new File(uri).open(FileMode.ReadOnly);
  try {
    copy.create();
    const output=copy.open(FileMode.WriteOnly);
    try {
      let total=0;
      for (;;) {
        check();
        const bytes=input.readBytes(Math.min(128*1024,max+1-total));
        if(!bytes.length) break;
        total+=bytes.length;
        if(total>max) throw new Error(reason);
        output.writeBytes(bytes);
        if(total%(1024*1024)===0) await new Promise<void>(resolve=>setTimeout(resolve,0));
      }
      if(!total) throw new Error("empty");
    } finally { output.close(); }
  } finally { input.close(); }
}

/** A bad file must not discard the other selections. Lock and abort cancel
 * the entire pick. No file is sent until the user sends the message. */
export async function pickChatAttachmentsWithResults(signal:AbortSignal, onAudioPreparing?:()=>void,
  category:ChatFileCategory="all",existing:ChatAttachment[]=[],profile=""):Promise<ChatFilePickResult> {
  let assets: DocumentPicker.DocumentPickerAsset[] = [];
  const keepGrant=Platform.OS==="android" && Boolean(FileSystem.cacheDirectory);
  const originals:PickedOriginal[]=[];
  const check = () => { if (signal.aborted || !localMemorySessionUnlocked()) throw new Error('Выбор файлов прерван.'); };
  try {
    check();
    await withNativeInteraction(async () => {
      const type=category==="all" ? Object.values(formats).flat() : formats[category];
      const result=await DocumentPicker.getDocumentAsync({type,multiple:true,copyToCacheDirectory:!keepGrant});
      if(!result.canceled) assets=result.assets.map((asset,index)=>({
        ...asset,name:incomingName(asset.name,asset.mimeType,existing.length+index)
      }));
    });
    check();
    const files:ChatAttachment[] = [], failures:ChatFileFailure[] = [];
    for(const asset of assets){
      check();
      if(existing.length+files.length>=MAX_CHAT_FILES) {
        failures.push({name:asset.name.replace(/[\r\n\t]/g,' ').slice(0,90),
          reason:'К одному сообщению можно прикрепить до 3 файлов. Этот файл не был прочитан и отправлен.'});
        continue;
      }
      let copy:File|undefined;
      try {
        // Use the SAME validation, format reader, and transport budget as the
        // strict path. Checking the aggregate here prevents a later invalid
        // item from discarding earlier valid selections.
        const {kind}=chatFileFormat(asset);
        const group=kind==="image" ? "photo" : kind==="audio" ? "audio" : "document";
        if(category!=="all" && category!==group) throw new Error("Формат не поддерживается");
        const max=kind==="image" ? MAX_CHAT_IMAGE_SOURCE_BYTES : kind==="audio" ? 20*1024*1024 : MAX_CHAT_FILE_BYTES;
        const reasonTooLarge=kind==="image" ? "80 МБ" : kind==="audio" ? "20 МБ" : kind==="pdf" ? "PDF 6 МБ" : "6 МБ";
        if(asset.size && asset.size>max) throw new Error(reasonTooLarge);
        if(kind==="audio")onAudioPreparing?.();
        // The native PDF and audio readers require file://. Stage only
        // for the read. Keep at most a revocable Android content handle.
        const content=keepGrant && asset.uri.startsWith("content://");
        if(content) {
          const suffix=asset.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] || "";
          copy=new File(FileSystem.cacheDirectory!+"chat-"+Crypto.randomUUID()+suffix);
          await stageContent(asset.uri,copy,max,reasonTooLarge,check);
          check();
        }
        const [file]=await readChatAttachments([copy ? {...asset,uri:copy.uri} : asset],signal,profile);
        check();
        const reason=chatAttachmentAdmissionIssue([...existing,...files],file);
        if(reason) { failures.push({name:asset.name.replace(/[\r\n\t]/g,' ').slice(0,90),reason}); continue; }
        files.push(file);
        if(copy && file.kind==="text") {
          // A missing fingerprint must not block sending extracted text.
          try {
            const md5=copy.md5;
            if(md5) originals.push({id:file.id,uri:asset.uri,name:asset.name,mimeType:asset.mimeType,size:copy.size,md5});
          } catch {}
        }
      } catch(error) {
        check(); // Lock/abort is global; never report it as an item error.
        failures.push({name:asset.name.replace(/[\r\n\t]/g,' ').slice(0,90),reason:safeChatFileFailure(error)});
      } finally {
        try { if(copy?.exists) copy.delete(); } catch {}
      }
    }
    return {files,failures,...(originals.length?{originals}:{})};
  } finally {
    if(!keepGrant) for (const asset of assets) if (FileSystem.cacheDirectory && asset.uri.startsWith(FileSystem.cacheDirectory)) {
      try { const file = new File(asset.uri); if (file.exists) file.delete(); } catch { /* Picker copy only. */ }
    }
  }
}

/** Downsample only oversized chat images on-device. The source file is never
 * overwritten: an original saved as a note is kept byte-exact. Bounded JPEG
 * copies are disposable and are never sent to a provider without the user's
 * normal explicit send action.
 */
async function prepareChatPhoto(uri:string, size:number, signal:AbortSignal):Promise<{uri:string;mime:string;temporary:boolean}>{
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

/** Read already-owned local files; the caller owns their cleanup. Shared by picker and Android Share. */
export async function readChatAttachments(assets: Array<{uri:string; name:string; mimeType?:string|null}>, signal: AbortSignal, profile: string): Promise<ChatAttachment[]> {
  const check = () => { if (signal.aborted || !localMemorySessionUnlocked()) throw new Error('Выбор файлов прерван.'); };
  check();
    if (assets.length > MAX_CHAT_FILES) throw new Error('К сообщению можно прикрепить до 3 файлов.');
    const files: ChatAttachment[] = [];
    for (const asset of assets) {
      check();
      if (!/^(file|content):\/\//.test(asset.uri)) throw new Error('Выберите локальный файл.');
      const size = new File(asset.uri).size;
      const {kind,mime} = chatFileFormat(asset);
      if (!size || (kind === 'image' && size > MAX_CHAT_IMAGE_SOURCE_BYTES))
        throw new Error('Фото для чата должно быть непустым и не больше 80 МБ.');
      if (kind === 'audio' && size > 20*1024*1024)
        throw new Error('Аудиофайл превышает 20 МБ. Оригинал можно сохранить в память.');
      if (kind === 'pdf' && size > MAX_CHAT_FILE_BYTES)
        throw new Error('Для чата выберите PDF до 6 МБ. Большой документ сохраните в память.');
      // Bound text reads as well as image reads before bringing bytes into JS.
      if (kind === 'text' && size > MAX_CHAT_FILE_BYTES) throw new Error('Текстовый файл превышает ресурсный предел 6 МБ.');
      const prepared = kind === 'image'
        ? await prepareChatPhoto(asset.uri,size,signal)
        : {uri:asset.uri,mime:"",temporary:false};
      try {
        check();
        const data = kind === 'pdf'
          ? await pdfChatText(profile, asset.uri, asset.name, signal)
          : kind === 'audio' ? await audioChatText(profile, asset, signal)
          : kind === 'text' && size > 96000 ? await largeUtf8ChatText(prepared.uri, check)
          : await FileSystem.readAsStringAsync(prepared.uri, {encoding:kind === 'image' ? FileSystem.EncodingType.Base64 : FileSystem.EncodingType.UTF8});
        check();
        files.push({id:Crypto.randomUUID(), name:kind === 'pdf' ? ('Текст PDF: ' + asset.name).slice(0,240)
            : kind === 'audio' ? ('Транскрипт аудио: '+asset.name).slice(0,240) : asset.name.slice(0,240),
          kind:kind === 'pdf' || kind === 'audio' ? 'text' : kind,
          mime:kind === 'text' || kind === 'pdf' || kind === 'audio' ? 'text/plain' : prepared.mime || mime, data,
          size:kind === 'image' ? new File(prepared.uri).size : kind === 'pdf' || kind === 'audio' ? data.length * 3 : size});
      } finally {
        if(prepared.temporary)try {const f=new File(prepared.uri);if(f.exists)f.delete();}catch {}
      }
    }
    return checkedChatAttachments(files);
}

/** Limit retained plaintext in RAM, not the model context. The original file
 * is processed incrementally; neither truncated text nor partial PDF can be
 * presented as a complete attachment. */
async function largeUtf8ChatText(uri:string,check:()=>void):Promise<string>{
  const parts:string[]=[];
  let chars=0;
  for await(const slice of readUtf8SourceSlices(uri,check)){
    chars+=slice.text.length;
    if(chars>MAX_CHAT_TEXT_CHARS)throw new Error("doc_text_memory_bound");
    parts.push(slice.text);
  }
  check();
  return parts.join("");
}

/** The one reading setting. Before Send the owner has not agreed to show this
 * file to anyone, so with questions on the phone reads it. */
async function readForChat(profile:string, file:{uri:string;name:string;mimeType?:string|null}, kind:TransferKind, signal:AbortSignal):Promise<FileReading> {
  await loadTransferPrompts(profile);
  return readFile(profile,file,signal,async()=>localMemorySessionUnlocked() && !needsTransferPrompt(profile,kind));
}
async function audioChatText(profile:string, file:{uri:string;name:string;mimeType?:string|null}, signal:AbortSignal):Promise<string> {
  const read=await readForChat(profile,file,"audio",signal);
  if (signal.aborted || !localMemorySessionUnlocked())throw new Error('Выбор файлов прерван.');
  const text='Расшифровка речи из аудиофайла ('+readerLabel(read.producer)+'). Возможны ошибки распознавания.\n\n'+read.text;
  if (text.length>MAX_CHAT_TEXT_CHARS)throw new Error('doc_text_memory_bound');
  return text;
}

/** A PDF is sent only as explicit extracted text. The original file is NEVER
 * embedded in a chat block and the user must still press Send.
 */
async function pdfChatText(profile: string, uri: string, name: string, signal: AbortSignal): Promise<string> {
  const file = new File(uri);
  const handle = file.open(FileMode.ReadOnly);
  try {
    const head = handle.readBytes(5);
    if (head.length !== 5 || String.fromCharCode(...head) !== '%PDF-')
      throw new Error('Выбранный файл не является PDF. Проверьте формат и повторите выбор.');
  } finally { handle.close(); }
  if (signal.aborted || !localMemorySessionUnlocked()) throw new Error('Выбор файлов прерван.');
  const check=()=>{if(signal.aborted || !localMemorySessionUnlocked())throw new Error('Выбор файлов прерван.');};
  try {
    // Fast legacy path remains unchanged for small PDFs.
    const file = {uri,name,mimeType:'application/pdf'};
    const layer = await extractPdfPages(file,signal).catch(error => {
      if (!String((error as Error)?.message).includes("текстовый слой")) throw error;
    });
    check();
    // A scan, or a document with scanned pages, is read like a photo.
    const read = layer && !layer.missingPages.length ? undefined :
      await readForChat(profile,file,"document",signal).catch(error => { if (!layer) throw error; });
    check();
    const pages = read?.pdfCoverage ?? layer;
    const text = (read ? 'Текст PDF, сканы распознаны ('+readerLabel(read.producer)+'), возможны ошибки.\n' : 'Текст PDF.\n') +
      (pages ? pdfCoverageMessage(pages, read ? "result" : "text-layer") + '\n\n' : '') + (read ?? layer)!.text;
    if(text.length>MAX_CHAT_TEXT_CHARS)throw new Error("doc_text_memory_bound");
    return text;
  } catch(error){
    check();
    const message=String((error as Error)?.message||"");
    if(!/128 страниц|60 000 символов|pdf_page_limit_exceeded|pdf_text_limit_exceeded|pdf_segment_limit_exceeded/.test(message))
      throw error;
  }
  let result="Только извлечённый текст PDF. Исходный файл в модель не отправляется.\n";
  let seen=0, missing=0, total=0, listed:number[]=[];
  for await(const window of readPdfTextWindows({uri,name,mimeType:'application/pdf'},check)){
    total=window.pageCount;seen+=window.pages.length;missing+=window.missingPages.length;
    if(listed.length<12)listed.push(...window.missingPages.slice(0,12-listed.length));
    for(const page of window.pages){
      const entry="\n\nСтраница "+page.page+":\n"+page.text;
      if(result.length+entry.length>MAX_CHAT_TEXT_CHARS)throw new Error("doc_text_memory_bound");
      result+=entry;
    }
  }
  check();
  if(!seen)throw new Error("В PDF нет читаемого текстового слоя.");
  const cover="Текст PDF: "+seen+" из "+total+" стр. "+
    (missing ? "Без текстового слоя: стр. "+listed.join(", ")+
      (missing>listed.length?" и ещё "+(missing-listed.length):"")+
      ". OCR не проводился." :
      "На всех страницах найден текстовый слой, но полнота символов не гарантирована.");
  const complete=result+"\n\n"+cover;
  if(complete.length>MAX_CHAT_TEXT_CHARS)throw new Error("doc_text_memory_bound");
  return complete;
}

export function chatFileFormat(asset: {name:string; mimeType?:string|null}): {kind:'image'|'text'|'pdf'|'audio';mime:string} {
  const ext=asset.name.split('.').pop()?.toLowerCase();
  const declared=asset.mimeType?.toLowerCase() || '';
  // A misleading extension must not send binary data through the text reader.
  if(declared && declared!=="application/octet-stream" && ext!=="pdf" &&
    !declared.startsWith("text/") && !formats.document.includes(declared) &&
    !formats.audio.includes(declared) && !formats.photo.includes(declared))
    throw new Error("Формат файла не поддерживается в чате.");
  const mime=(!declared || declared==='application/octet-stream') ? ({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',pdf:'application/pdf'} as Record<string,string>)[ext || ''] || declared : declared;
  // An extension or declared PDF MIME never passes through the UTF-8 reader:
  // the actual magic bytes and native parser must both accept the original.
  if (ext === 'pdf' || declared === 'application/pdf') return {kind:'pdf',mime:'application/pdf'};
  const audioExts=['mp3','m4a','wav','ogg','flac','aac'];
  if(audioExts.includes(ext || '') || formats.audio.includes(declared))return {kind:'audio',mime:declared||'audio/mpeg'};
  if (formats.photo.includes(mime)) return {kind:'image',mime};
  if (mime.startsWith('text/') || mime==='application/json' || ['txt','md','csv','json','log','srt','vtt'].includes(ext || '')) return {kind:'text',mime:'text/plain'};
  throw new Error('В чат можно прикрепить фото JPEG/PNG/WebP, текст UTF-8, PDF или аудио. Видео пока доступно в памяти.');
}
