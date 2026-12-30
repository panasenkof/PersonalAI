import { scheduleAttachmentText } from "./saved-text";
import { checkedRecognitions, pdfCoverageRows, unknownSegments, writeRecognition } from "./recognition-evidence";
import { attachmentSourceIndex, noteWithoutFile, replaceFileText } from "./batch-recognition";
import { producerKind } from "./producers";
import * as Crypto from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { VerifiedOriginalLocator, EntityRecord } from '../local-memory/types';
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from '../local-memory/storage';
import { MemoryConflictError } from '../local-memory/types';
import { SqliteMemoryRepository } from '../local-memory/repository';
import { appendExtractionInTransaction, fingerprintExtractionSource } from '../local-memory/extractions';
import type { ExtractionSegmentInput } from '../local-memory/extractions';
import type { ImportFile } from './kinds';
import type { FileRecognition } from './batch-recognition';
import { mediaKind, newOriginalKind, MAX_ORIGINALS_PER_NOTE } from './kinds';
import { sharedLinkPreview } from './messenger-share-links';
import { validSourceCoverage, validTelegramTextObservation, type SourceCoverage, type TelegramTextObservation } from './source-provenance';

export const MAX_ORIGINAL_BYTES = 80 * 1024 * 1024;
export { MAX_ORIGINALS_PER_NOTE };
export const MAX_TOTAL_ORIGINAL_BYTES = 80 * 1024 * 1024;
const PART_BYTES = 256 * 1024;
export type Attachment = { id: string; entity_id: string; name: string; mime: string; size: number };
export type ShareReplay = { entityId: string; recordStatus: 'active' | 'archived' | 'trashed' };
/** Source identity is local protected data, never interpreted as a public Telegram URL. */
export type TelegramBotMessageRef = {
  botId:number;chatId:string;messageId:number;
  mediaGroupId?:string;messageIds?:number[];
};
/** A read-only TDLib self-chat identity. IDs are decimal strings (Telegram int64). */
export type TelegramSavedMessageRef = { chatId: string; messageId: string; date: number; kind: "messageText" | "messagePhoto" | "messageDocument" | "messageVideo" | "messageAudio" | "messageVoiceNote" | "messageAnimation" | "messageVideoNote" | "messageAlbum"; topicId?: string; mediaAlbumId?: string; messageIds?: string[] };
/** This is a notification only: the canonical saveMediaNote writer remains the only note writer. */
export type ShareReplayCallback = (replay: ShareReplay) => void;
const previewDirectory = () => new Directory(Paths.cache, 'persai-previews');
export function clearAttachmentPreviews() {
  for (const dir of [previewDirectory(), new Directory(Paths.cache, 'persai-incoming'),
    new Directory(Paths.cache, 'persai-pdf-page-previews')]) {
    if (dir.exists) dir.delete();
  }
}
function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Сохранение файла остановлено.');
  if (!localMemorySessionUnlocked()) throw new Error('application_locked');
}
async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const result = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, '0')).join('');
}
/** Snapshot content with bounded 256 KiB reads, independent of ephemeral Android URI.
 * Fingerprints are SHA-256 of the ordered SHA-256 part digests and byte count.
 * writeOriginal rechecks the snapshot before the DB transaction commits.
 */
async function incomingOriginalDigest(file: ImportFile, signal?: AbortSignal): Promise<string> {
  const handle = new File(file.uri).open(FileMode.ReadOnly);
  try {
    const size = handle.size;
    if (!size || size > MAX_ORIGINAL_BYTES) throw new Error('Выберите непустой файл размером до 80 МБ.');
    const parts: string[] = [];
    let read = 0;
    while (read < size) {
      check(signal);
      const bytes = handle.readBytes(Math.min(PART_BYTES, size - read));
      if (!bytes.length) throw new Error('Не удалось прочитать оригинал целиком.');
      parts.push(await hash(bytes));
      read += bytes.length;
    }
    check(signal);
    return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([size, parts]));
  } finally { handle.close(); }
}
function originalKind(file: ImportFile) {
  return file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name) ? 'document' : mediaKind(file);
}
export async function writeOriginal(db: Pick<SQLiteDatabase, 'runAsync'>, entityId: string, file: ImportFile, signal?: AbortSignal, expectedShareDigest?: string, id = Crypto.randomUUID()) {
  if (!/^(file|content):\/\//.test(file.uri)) throw new Error('Для оригинала нужен локальный файл.');
  originalKind(file);
  const source = new File(file.uri);
  const handle = source.open(FileMode.ReadOnly);
  try {
    const size = handle.size;
    if (!size || size > MAX_ORIGINAL_BYTES) throw new Error('Выберите непустой файл размером до 80 МБ.');
    await db.runAsync('INSERT INTO memory_attachments(id,entity_id,name,mime,size,created_at) VALUES (?,?,?,?,?,?)',
      [id, entityId, file.name.slice(0, 240), file.mimeType || 'application/octet-stream', size, new Date().toISOString()]);
    let total = 0, ord = 0;
    const shareParts: string[] = [];
    while (total < size) {
      check(signal);
      const bytes = handle.readBytes(Math.min(PART_BYTES, size - total));
      if (!bytes.length) throw new Error('Не удалось прочитать оригинал целиком.');
      const partHash = await hash(bytes);
      if (expectedShareDigest) shareParts.push(partHash);
      await db.runAsync('INSERT INTO memory_attachment_parts(attachment_id,ord,bytes,sha256) VALUES (?,?,?,?)', [id, ord++, bytes, partHash]);
      total += bytes.length;
    }
    check(signal);
    if (expectedShareDigest) {
      const actual = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
        JSON.stringify([size, shareParts]));
      if (actual !== expectedShareDigest) throw new Error('Оригинал изменился при сохранении. Поделитесь им ещё раз.');
    }
    return id;
  } finally { handle.close(); }
}
/** Source-v1 identity is independent of contents, target section and any downloaded bytes. */
export async function telegramSavedReceiptFingerprint(ref:TelegramSavedMessageRef):Promise<string>{
  const id=(v:unknown)=>typeof v==="string"&&/^[1-9][0-9]{0,15}$/.test(v)&&Number.isSafeInteger(Number(v));
  if(!id(ref.chatId)||!id(ref.messageId))throw new Error("invalid_telegram_saved_provenance");
  let parts:unknown[];
  if(ref.kind==="messageAlbum"){
    const ids=ref.messageIds;
    if(!ref.mediaAlbumId||! /^-?[1-9][0-9]{0,18}$/.test(ref.mediaAlbumId)||
      !Array.isArray(ids)||ids.length<2||ids.length>MAX_ORIGINALS_PER_NOTE||
      ids[0]!==ref.messageId||ids.some((v,i)=>!id(v)||(i>0&&Number(v)<=Number(ids[i-1]))))
      throw new Error("invalid_telegram_saved_provenance");
    parts=["telegram-saved-album-v1",ref.chatId,ref.mediaAlbumId,ids];
  }else{
    if(ref.mediaAlbumId!==undefined||ref.messageIds!==undefined)
      throw new Error("invalid_telegram_saved_provenance");
    parts=["telegram-saved-source-v1",ref.chatId,ref.messageId];
  }
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(parts));
}
/** Advisory pre-download check; the writer repeats the receipt check under SQLCipher. */
async function existingTelegramSaved(profile:string,ref:TelegramSavedMessageRef,signal?:AbortSignal){
  check(signal);
  const fingerprint=await telegramSavedReceiptFingerprint(ref);
  return withLocalMemoryDatabase(profile,async db=>{
    check(signal);
    const row=await db.getFirstAsync<{entity_id:string}>(
      "SELECT r.entity_id FROM memory_received_shares r JOIN memory_entities e ON e.id=r.entity_id "+
      "WHERE r.fingerprint=? LIMIT 1",[fingerprint]);
    check(signal);
    return Boolean(row);
  });
}
export const telegramSavedAlreadyImported=(profile:string,chatId:string,messageId:string,signal?:AbortSignal)=>
  existingTelegramSaved(profile,{chatId,messageId,date:0,kind:"messageText"},signal);
export const telegramSavedAlbumAlreadyImported=(profile:string,chatId:string,
  mediaAlbumId:string,messageIds:string[],signal?:AbortSignal)=>
  existingTelegramSaved(profile,{
    chatId,messageId:messageIds[0]||"",date:0,kind:"messageAlbum",mediaAlbumId,messageIds,
  },signal);

/** Note + original + receipt commit together. Cancellation never leaves a partial note. */
export async function saveMediaNote(profile: string, input: { file?: ImportFile; files?: ImportFile[]; title: string; body: string; extractedText?: string; sensitivity: 'sensitive' | 'standard'; receipt?: string; onReplay?: ShareReplayCallback; allowSeparateCopy?: boolean; collectionId?: string; sourceUrl?: string; sourceCoverage?: SourceCoverage; indexEnrichmentOptOut?: boolean; telegramObservation?: TelegramTextObservation; botMessage?: TelegramBotMessageRef; telegramSavedMessage?: TelegramSavedMessageRef; publicationClaim?: {date:string;evidence:'html_meta';sourceAttribute:'article:published_time'|'datePublished'} }, signal?: AbortSignal): Promise<string> {
  let job: Parameters<typeof scheduleAttachmentText>[0] | undefined;
  const savedId = await withLocalMemoryDatabase(profile, async db => {
    check(signal);
    if (input.botMessage) {
      const ref=input.botMessage;
      if (!input.receipt || !Number.isSafeInteger(ref.botId) || ref.botId<=0 ||
          !/^[1-9][0-9]{0,15}$/.test(ref.chatId) || !Number.isSafeInteger(Number(ref.chatId)) ||
          !Number.isSafeInteger(ref.messageId) || ref.messageId<=0)
        throw new Error("invalid_telegram_bot_provenance");
      if(ref.mediaGroupId!==undefined||ref.messageIds!==undefined){
        const ids=ref.messageIds;
        if(typeof ref.mediaGroupId!=="string"||
          !/^[A-Za-z0-9_-]{1,128}$/.test(ref.mediaGroupId)||
          !Array.isArray(ids)||ids.length<2||ids.length>MAX_ORIGINALS_PER_NOTE||
          ids[0]!==ref.messageId||ids.some((id,i)=>
            !Number.isSafeInteger(id)||id<=0||(i>0&&id<=ids[i-1]))||
          !input.files||input.files.length!==ids.length||input.file||
          input.receipt!==("telegram-bot:"+ref.botId+":"+ref.chatId+":"+
            ref.messageId+":album:"+ref.mediaGroupId+":"+ids.join(",")))
          throw new Error("invalid_telegram_bot_album_provenance");
      }
    }
    if (input.telegramSavedMessage) {
      const ref = input.telegramSavedMessage;
      const validId = (id: string): boolean => /^[1-9][0-9]{0,15}$/.test(id) &&
        Number.isSafeInteger(Number(id));
      const validTopic = ref.topicId === undefined || (
        /^(0|-?[1-9][0-9]{0,15})$/.test(ref.topicId) &&
        Number.isSafeInteger(Number(ref.topicId)));
      const album = ref.kind === "messageAlbum";
      const supportedMedia = ["messagePhoto","messageDocument","messageVideo",
        "messageAudio","messageVoiceNote","messageAnimation","messageVideoNote"];
      const refs = ref.messageIds;
      const validAlbum = album && typeof ref.mediaAlbumId === "string" &&
        /^-?[1-9][0-9]{0,18}$/.test(ref.mediaAlbumId) &&
        Array.isArray(refs) && refs.length>=2 && refs.length<=MAX_ORIGINALS_PER_NOTE &&
        refs[0]===ref.messageId && refs.every((id,i)=>
          validId(id) && (i===0 || Number(id)>Number(refs[i-1]))) &&
        !input.file && Array.isArray(input.files) && input.files.length===refs.length &&
        input.receipt === 'telegram-saved:' + ref.chatId + ':' + ref.messageId +
          ':album:' + ref.mediaAlbumId + ':' + refs.join(',');
      const regular = ref.mediaAlbumId === undefined && ref.messageIds === undefined &&
        input.receipt === 'telegram-saved:' + ref.chatId + ':' + ref.messageId &&
        (ref.kind === "messageText" ? !input.file && input.files===undefined &&
          Boolean(input.body.trim()) :
          supportedMedia.includes(ref.kind) && Boolean(input.file) &&
            input.files===undefined);
      if(input.botMessage || !validId(ref.chatId) || !validId(ref.messageId) ||
        !validTopic || !Number.isSafeInteger(ref.date) || ref.date<0 ||
        input.allowSeparateCopy || !(album ? validAlbum : regular))
        throw new Error("invalid_telegram_saved_provenance");
    }
    const receiptCollectionId = input.collectionId || "";
    if (input.publicationClaim) {
      const claim=input.publicationClaim;
      const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(claim.date);
      if (!input.sourceUrl || !/^https:\/\//.test(input.sourceUrl) ||
          claim.evidence!=="html_meta" ||
          !["article:published_time","datePublished"].includes(claim.sourceAttribute) || !m)
        throw new Error("invalid_source_publication_claim");
      const year=Number(m[1]),month=Number(m[2]),day=Number(m[3]);
      const date=new Date(Date.UTC(year,month-1,day));
      if(year<1000 || date.getUTCFullYear()!==year ||
         date.getUTCMonth()!==month-1 || date.getUTCDate()!==day)
        throw new Error("invalid_source_publication_claim");
    }
    if (input.telegramObservation &&
        (!validTelegramTextObservation(input.sourceUrl,input.sourceCoverage,input.telegramObservation) ||
          !input.extractedText?.trim())) throw new Error("invalid_source_observation");
    if (input.sourceCoverage) {
      if (!input.sourceUrl || !validSourceCoverage(input.sourceCoverage))
        throw new Error("invalid_source_coverage");
      if (input.sourceCoverage === "telegram_post_text_only") {
        const link = sharedLinkPreview({shareType:"url",value:input.sourceUrl});
        if (link?.platform !== "telegram" || link.kind !== "public_post_candidate")
          throw new Error("invalid_source_coverage");
      }
    }
    // One canonical list for old single-file clients and future multi-picker UI.
    // Keep the single-file fingerprint identical to older app versions.
    if (input.file && input.files !== undefined) throw new Error('Передайте оригиналы одним способом.');
    const originals = input.files || (input.file ? [input.file] : []);
    if (originals.length > MAX_ORIGINALS_PER_NOTE) throw new Error('Не более 10 вложений в одной заметке.');
    const originalHashes: string[] = [];
    const receivedDigests: string[] = [];
    let combinedSize = 0;
    // Native MD5 is only a deduplication fingerprint; per-part SHA-256 verifies
    // decrypted originals. File bytes are never loaded into JS all at once.
    for (const original of originals) {
      if (!/^(file|content):\/\//.test(original.uri)) throw new Error('Для оригинала нужен локальный файл.');
      newOriginalKind(original);
      const source = new File(original.uri);
      if (!source.size || source.size > MAX_ORIGINAL_BYTES) throw new Error('Выберите непустой файл размером до 80 МБ.');
      combinedSize += source.size;
      if (combinedSize > MAX_TOTAL_ORIGINAL_BYTES) throw new Error('Размер вложений вместе не должен превышать 80 МБ.');
      const fingerprint = source.md5;
      if (!fingerprint) throw new Error('Не удалось прочитать оригинал. Выберите файл повторно.');
      originalHashes.push(fingerprint);
      if (input.receipt) receivedDigests.push(await incomingOriginalDigest(original, signal));
    }
    const contentHash: string | string[] | null = originals.length > 1 ? originalHashes : originalHashes[0] || null;
    // The old key is still checked so identical imports saved before MSG-6.B
    // remain idempotent. Only Android Share gets a new content-derived key.
    const legacyReceipt = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
      JSON.stringify([input.receipt || 'device-import', contentHash, input.title, input.body,
        input.extractedText || "", input.sensitivity, receiptCollectionId, input.sourceUrl || "",
      ]));
    const preview = input.receipt && input.sourceUrl ?
      sharedLinkPreview({ shareType: 'url', value: input.sourceUrl }) : null;
    const postKey = preview?.platform === 'telegram' &&
      preview.kind === 'public_post_candidate' && preview.messageKey
      ? 'telegram:' + preview.messageKey.toLowerCase() : null;
    // URL aliases identify the same syntactic public Telegram message, NOT
    // verified post content. Keep authored captions and original provenance.
    const onlyPostUrl = Boolean(postKey && input.sourceUrl &&
      input.body.trim() === input.sourceUrl.trim());
    const normalizedBody = onlyPostUrl ? postKey : input.body;
    const inferredFileTitle = originals.length === 1 && !input.body.trim() &&
      input.title.trim() === originals[0].name.slice(0, 160);
    const normalizedTitle = onlyPostUrl && (input.title === 'Ссылка' ||
      input.title === input.body.trim()) ? 'telegram-link' :
      inferredFileTitle ? 'incoming-file-untitled' : input.title;
    const receivedReceipt = input.telegramSavedMessage
      ? await telegramSavedReceiptFingerprint(input.telegramSavedMessage)
      : input.receipt
      ? await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([
          ...(input.botMessage ? ['telegram-bot-content-v1', input.botMessage.botId,
            input.botMessage.chatId, input.botMessage.messageId,
            ...(input.botMessage.mediaGroupId ? ['album',input.botMessage.mediaGroupId,
              ...(input.botMessage.messageIds||[])] : [])] : ['android-share-content-v2']),
          receivedDigests, originals.map(mediaKind),
          normalizedTitle, normalizedBody,
          input.extractedText || "", input.sensitivity, receiptCollectionId,
          // The last place belonged to a reading before the save. It stays so that
          // a material saved by an earlier release is still recognized.
          postKey || input.sourceUrl || "", null,
        ]))
      : legacyReceipt;
    async function replayIfFound(): Promise<string | null> {
      const old = await db.getFirstAsync<{ entity_id: string; record_status: ShareReplay['recordStatus'] }>(
        'SELECT r.entity_id,e.record_status FROM memory_received_shares r ' +
        'JOIN memory_entities e ON e.id=r.entity_id ' +
        'WHERE r.fingerprint IN (?,?) ORDER BY CASE WHEN r.fingerprint=? THEN 0 ELSE 1 END LIMIT 1',
        [receivedReceipt, legacyReceipt, receivedReceipt]);
      if (!old) return null;
      check(signal);
      input.onReplay?.({ entityId: old.entity_id, recordStatus: old.record_status });
      return old.entity_id;
    }
    // Never silently suppress intentional separate copies of the same media
    // (e.g. a photo sent in two different chats). This flag is set only after
    // the user's additional explicit confirmation in the import UI.
    const repeated = input.allowSeparateCopy ? null : await replayIfFound();
    if (repeated) return repeated;
    const receipt = input.allowSeparateCopy && input.receipt
      ? await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
          JSON.stringify([receivedReceipt, 'confirmed-separate-copy', Crypto.randomUUID()]))
      : receivedReceipt;
    const repo = new SqliteMemoryRepository(db);
    const slug = input.receipt ? 'inbox' : 'notes';
    let col = (await repo.listCollections()).find(c => input.collectionId ? c.id === input.collectionId : c.slug === slug);
    if (input.collectionId && !col) throw new Error("Раздел не найден.");
    if (!col) col = await repo.createCollection({ name: input.receipt ? 'Входящие' : 'Заметки', slug, sensitivity: input.receipt ? 'sensitive' : 'standard' });
    const title = input.title.trim().slice(0, 160) || originals[0]?.name || 'Входящая запись';
    // Bind stable identities in selection order, including for identical names.
    const attachmentIds = originals.map(() => Crypto.randomUUID());
    const targets = input.extractedText?.trim() ? [] : attachmentIds.map((id, index) => ({id, index}));
    let entity: EntityRecord;
    try {
      entity = await repo.createEntity({ collection_id: col.id, domain: 'notes', title,
      payload: { type: 'note', title, ...(input.indexEnrichmentOptOut ? {index_enrichment_opt_out:true} : {}),  ...(input.sourceUrl ? { source_url: input.sourceUrl } : {}), ...(input.sourceCoverage ? { source_text_coverage: input.sourceCoverage } : {}), ...(input.telegramObservation ? {source_observation:input.telegramObservation} : {}), ...(input.botMessage ? {source_bot_message:{service:'telegram',channel:'bot',...input.botMessage}} : {}), ...(input.telegramSavedMessage ? {source_telegram_saved:{service:'telegram',channel:'saved',...input.telegramSavedMessage}} : {}), ...(input.publicationClaim ? { source_publication_date:input.publicationClaim.date, source_publication_evidence:input.publicationClaim.evidence, source_publication_attribute:input.publicationClaim.sourceAttribute } : {}), body: input.body.trim(), ...(input.extractedText ? { extracted_text: input.extractedText.trim() } : {}), ...(originals.length ? { source_file: originals[0].name, source_media: mediaKind(originals[0]),
        ...(targets.length ? { source_unread_files: targets.map(t => t.index) } : {}),
        ...(originals.length > 1 ? { source_attachment_ids: attachmentIds, source_files: originals.map(f => f.name.slice(0,240)), source_media_types: originals.map(mediaKind) } : {}) } : {}) },
      sensitivity: input.sensitivity, source_kind: 'user', source_ref: input.telegramSavedMessage ? 'telegram-saved' : input.botMessage ? 'telegram-bot' : input.receipt ? 'android-share' : 'device-import',
    }, async (tx, entityId) => {
      for (const [index, original] of originals.entries()) await writeOriginal(tx, entityId, original, signal, receivedDigests[index], attachmentIds[index]);
      // Backward-compatible single-file fallback: never bind an edited
      // multi-file summary to a made-up original.
      const extracted = input.extractedText?.trim();
      if (attachmentIds.length === 1 && extracted) {
        await appendExtractionInTransaction(tx, {
          attachmentId: attachmentIds[0], producerKind: 'unknown',
          producerId: 'legacy-media-extract', producerRevision: 'unspecified-v1',
          status: 'partial', coverage: 'unknown',
          segments: unknownSegments(extracted),
        });
      }
      check(signal);
      await tx.runAsync('INSERT INTO memory_received_shares(fingerprint,entity_id) VALUES (?,?)', [receipt, entityId]);
    });
    } catch (error) {
      // A concurrent identical Share may win the unique receipt insert.
      // createEntity already rolled back its complete transaction. Never
      // leave a partially written note or report an unexplained failure.
      if (input.receipt && !input.allowSeparateCopy) {
        const winner = await replayIfFound();
        if (winner) return winner;
      }
      throw error;
    }
    // Already reviewed text belongs to the owner. Never re-read its originals
    // automatically, including when a user deliberately cleared a preview.
    if (targets.length) job={profile,id:entity.id,version:entity.record_version,total:originals.length,targets};
    return entity.id;
  });
  if (job && !signal?.aborted) scheduleAttachmentText(job,materializeAttachment);
  return savedId;
}
export async function attachmentForEntity(profile: string, entityId: string) {
  return withLocalMemoryDatabase(profile, db => db.getFirstAsync<Attachment>('SELECT * FROM memory_attachments WHERE entity_id=?', [entityId]));
}
/** Only the currently opened attachment is materialised; no original bytes enter LLM payloads. */
/** Only one original materializer. A locator from confirmed relation search
 * must be rechecked at USE time, not trusted because it appeared on an older
 * search card. Local manual note views still honor their normal profile scope.
 */
export async function materializeAttachment(
  profile: string, attachment: Attachment, signal?: AbortSignal,
  verified?: VerifiedOriginalLocator,
): Promise<string> {
  return withLocalMemoryDatabase(profile, async db => {
    check(signal);
    if(verified && (attachment.id!==verified.attachmentId ||
       attachment.entity_id!==verified.recordId ||
       !Number.isSafeInteger(verified.recordVersion) || verified.recordVersion<1 ||
       verified.metadataOnly!==true))
      throw new Error('memory_source_not_available_or_stale');
    const actual = await db.getFirstAsync<Attachment>(
      'SELECT a.* FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id '+
      'JOIN memory_collections c ON c.id=e.collection_id '+
      'WHERE a.id=? AND a.entity_id=?'+
      (verified ? " AND e.record_status='active' AND e.record_version=? "+
       "AND e.sensitivity IN ('standard','inherit') AND c.sensitivity='standard'" : ''),
      verified ? [attachment.id,attachment.entity_id,verified.recordVersion] :
        [attachment.id,attachment.entity_id]);
    if(!actual || (verified && (
      actual.name!==verified.name || actual.mime!==verified.mime ||
      actual.size!==verified.size)))
      throw new Error(verified?'memory_source_not_available_or_stale':'Оригинал не найден.');
    if (actual.size <= 0 || actual.size > MAX_ORIGINAL_BYTES) throw new Error('Некорректный размер оригинала.');
    const dir = previewDirectory(); dir.create({ intermediates: true, idempotent: true });
    const extension = actual.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] || '';
    const file = new File(dir, Crypto.randomUUID() + extension); file.create();
    const handle = file.open(FileMode.WriteOnly);
    try {
      let total = 0, ord = 0;
      while (total < actual.size) {
        check(signal);
        const part = await db.getFirstAsync<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }>('SELECT bytes,sha256 FROM memory_attachment_parts WHERE attachment_id=? AND ord=?', [actual.id, ord++]);
        if (!part?.bytes.length || part.bytes.length > PART_BYTES || await hash(part.bytes) !== part.sha256) throw new Error('Оригинал повреждён: проверка целостности не пройдена.');
        handle.writeBytes(part.bytes); total += part.bytes.length;
      }
      if (total !== actual.size) throw new Error('Размер оригинала не совпадает.');
      check(signal);
      if(verified){
        // A separate edit or sensitivity change made during decryption must
        // discard the preview before control returns to the caller.
        const current=await db.getFirstAsync<{id:string}>(
          "SELECT a.id FROM memory_attachments a "+
          "JOIN memory_entities e ON e.id=a.entity_id "+
          "JOIN memory_collections c ON c.id=e.collection_id "+
          "WHERE a.id=? AND e.id=? AND e.record_status='active' "+
          "AND e.record_version=? AND e.sensitivity IN ('standard','inherit') "+
          "AND c.sensitivity='standard' AND a.name=? AND a.mime=? AND a.size=?",
          [verified.attachmentId,verified.recordId,verified.recordVersion,
           verified.name,verified.mime,verified.size]);
        if(!current)throw new Error('memory_source_not_available_or_stale');
      }
      check(signal);
      return file.uri;
    } catch (e) { handle.close(); if (file.exists) file.delete(); throw e; }
    finally { try { handle.close(); } catch {} }
  });
}

export async function attachmentsForEntity(profile: string, entityId: string): Promise<Attachment[]> {
  return withLocalMemoryDatabase(profile, db => db.getAllAsync<Attachment>('SELECT * FROM memory_attachments WHERE entity_id=? ORDER BY created_at,id', [entityId]));
}

type AddedFile={id:string;index:number};
/** The note with its new originals: the payload and the writer for the same revision.
 * One rule for the note card and for a correction confirmed in the chat. */
export async function addedFiles(db: Pick<SQLiteDatabase,'getAllAsync'>, note: Pick<EntityRecord,'id'|'payload'>, files: readonly ImportFile[], signal?: AbortSignal) {
  const targets:AddedFile[]=[];
  const existing = await db.getAllAsync<Attachment>('SELECT * FROM memory_attachments WHERE entity_id=? ORDER BY created_at,id', [note.id]);
  if (existing.length + files.length > MAX_ORIGINALS_PER_NOTE) throw new Error('Не более 10 вложений в одной заметке, включая сохранённые.');
  let bytes = existing.reduce((sum, item) => sum + item.size, 0);
  const kinds = files.map(file => {
    if (!/^(file|content):\/\//.test(file.uri)) throw new Error('Для оригинала нужен локальный файл.');
    const kind = originalKind(file), size = new File(file.uri).size;
    if (!size || size > MAX_ORIGINAL_BYTES) throw new Error('Выберите непустой файл размером до 80 МБ.');
    bytes += size; return kind;
  });
  if (bytes > MAX_TOTAL_ORIGINAL_BYTES) throw new Error('Размер всех вложений заметки вместе не должен превышать 80 МБ.');
  // Never reconstruct a new batch's selection order from timestamps. Old
  // notes may only have filenames, so keep ambiguous legacy slots unbound.
  const priorNames = Array.isArray(note.payload.source_files) && note.payload.source_files.length === existing.length
    ? note.payload.source_files.map(String) : existing.map(a => a.name);
  const priorIds = note.payload.source_attachment_ids;
  const ids = priorNames.map((name,i) => {
    const match = existing.filter(a => a.name === name);
    return match.length === 1 ? match[0].id :
      Array.isArray(priorIds) && match.some(a => a.id === priorIds[i]) ? priorIds[i] : null;
  });
  const unread = note.payload.source_unread_files;
  files.forEach((_,i) => targets.push({id:Crypto.randomUUID(),index:existing.length+i}));
  const previousKinds = priorNames.map((name,i) => existing.find(a => a.id === ids[i]) || existing.find(a => a.name === name) || existing[i]).map(item => { try { return originalKind({ uri: '', name: item.name, mimeType: item.mime }); } catch { return 'document'; } });
  const payload = { ...note.payload, source_file: note.payload.source_file || existing[0]?.name || files[0].name,
    source_media: note.payload.source_media || previousKinds[0] || kinds[0],
    source_attachment_ids: [...ids, ...targets.map(t => t.id)],
    source_unread_files: [...Array.isArray(unread) ? unread : [], ...targets.map(t => t.index)],
    source_files: [...priorNames, ...files.map(item => item.name.slice(0,240))], source_media_types: [...previousKinds, ...kinds] };
  return { payload, targets, write: async (tx: Pick<SQLiteDatabase,'runAsync'|'getFirstAsync'>, id: string) => {
    check(signal);
    for (const [i,file] of files.entries()) await writeOriginal(tx,id,file,signal,undefined,targets[i].id);
    const totals = await tx.getFirstAsync<{ count: number; bytes: number }>('SELECT COUNT(*) AS count, COALESCE(SUM(size),0) AS bytes FROM memory_attachments WHERE entity_id=?', [id]);
    if (!totals || totals.count > MAX_ORIGINALS_PER_NOTE || totals.bytes > MAX_TOTAL_ORIGINAL_BYTES) throw new Error('Лимит вложений: 10 файлов и 80 МБ на заметку.');
    check(signal);
  } };
}

/** The new originals are read on the phone after the commit. */
export function readAddedFiles(profile: string, note: Pick<EntityRecord,'id'|'record_version'|'record_status'>, targets: AddedFile[]) {
  if (note.record_status==="active" && targets.length)
    scheduleAttachmentText({profile,id:note.id,version:note.record_version,targets,
      total:targets[0].index+targets.length},materializeAttachment);
}

/** The note without the named originals. `kept`: text read from one of them could not be told apart. */
export async function withoutFiles(db: Pick<SQLiteDatabase,'getAllAsync'>, note: Pick<EntityRecord,'id'|'title'|'payload'>, ids: readonly string[]) {
  let files = await db.getAllAsync<Attachment>('SELECT * FROM memory_attachments WHERE entity_id=? ORDER BY created_at,id', [note.id]);
  let payload = note.payload, kept = false;
  for (const id of ids) {
    const file = files.find(item => item.id === id);
    if (!file) throw new Error('Файл не найден.');
    const next = noteWithoutFile({...note,payload}, files, file);
    payload = next.payload; kept ||= next.text === "kept";
    files = files.filter(item => item !== file);
  }
  return { payload, kept, write: async (tx: Pick<SQLiteDatabase,'runAsync'>, id: string) => {
    check();
    for (const file of ids) await tx.runAsync('DELETE FROM memory_attachments WHERE id=? AND entity_id=?', [file, id]);
  } };
}

/** Commit the originals first. Only the new attachment IDs enter the local reader. */
export async function appendNoteAttachments(profile: string, entityId: string, expectedVersion: number, files: ImportFile[], signal?: AbortSignal) {
  let targets:AddedFile[]=[];
  const updated=await withLocalMemoryDatabase(profile, async db => {
    check(signal);
    if (!files.length) throw new Error('Выберите файлы для добавления.');
    const repo = new SqliteMemoryRepository(db), note = await repo.entity(entityId);
    if (!note) throw new Error('Запись не найдена.');
    if (note.record_version !== expectedVersion) throw new MemoryConflictError('stale_memory_version');
    if (!['active', 'archived'].includes(note.record_status)) throw new Error('Сначала восстановите запись из корзины.');
    const added = await addedFiles(db, note, files, signal);
    targets = added.targets;
    return repo.reviseEntity(entityId, expectedVersion, added.payload, `Добавлены вложения: ${files.length}`, undefined, undefined, added.write);
  });
  if (!signal?.aborted) readAddedFiles(profile,updated,targets);
  return updated;
}

/** Deletes one original for good, with the text read from it. Its bytes, readings
 * and photo vector go by cascade in the same transaction as the new revision. */
export async function removeNoteAttachment(profile: string, entityId: string, expectedVersion: number, attachmentId: string): Promise<EntityRecord> {
  return withLocalMemoryDatabase(profile, async db => {
    check();
    const repo = new SqliteMemoryRepository(db), note = await repo.entity(entityId);
    if (!note || note.domain !== 'notes') throw new Error('Запись не найдена.');
    if (note.record_version !== expectedVersion) throw new MemoryConflictError('stale_memory_version');
    if (!['active', 'archived'].includes(note.record_status)) throw new Error('Сначала восстановите запись из корзины.');
    const {payload, write} = await withoutFiles(db, note, [attachmentId]);
    return repo.reviseEntity(entityId, expectedVersion, payload, 'Удалён файл', undefined, undefined, write);
  });
}

/** Re-recognition reuses the existing entity writer and extraction evidence.
 * A candidate is volatile UI state until a separate explicit acceptance.
 * NEVER overwrite an original, user body/comment, or other attachments.
 */
export async function savedOriginalRevision(profile: string, attachment: Attachment): Promise<string> {
  return withLocalMemoryDatabase(profile, async db => {
    const current = await db.getFirstAsync<{id:string}>(
      "SELECT a.id FROM memory_attachments a JOIN memory_entities e ON e.id=a.entity_id "+
      "WHERE a.id=? AND a.entity_id=? AND e.record_status='active'",
      [attachment.id,attachment.entity_id]);
    if (!current) throw new MemoryConflictError('stale_memory_version');
    return fingerprintExtractionSource(db, attachment.id);
  });
}

export async function applyRecognitionCandidate(repo: SqliteMemoryRepository, input: {
  note: EntityRecord; attachment: Attachment; expectedSourceVersion: string;
  text: string; producer: string;
  segments?: ExtractionSegmentInput[];
  pdfCoverage?: FileRecognition["pdfCoverage"];
}): Promise<EntityRecord> {
  const { note, attachment } = input;
  if (note.domain !== "notes" || note.record_status !== "active" ||
      attachment.entity_id !== note.id || !input.expectedSourceVersion ||
      !input.text.trim() || input.text.length > 60_000) throw new Error("invalid_recognition_candidate");
  const kind = mediaKind({uri:"file:///original",name:attachment.name,mimeType:attachment.mime});
  const segments = input.segments ?? unknownSegments(input.text);
  if (segments.length > 128 || !segments.length) throw new Error("invalid_recognition_segments");
  const names = Array.isArray(note.payload.source_files) ? note.payload.source_files.map(String) : [attachment.name];
  const index = attachmentSourceIndex(note.payload,attachment);
  if (index < 0)
    throw new Error("Не удалось однозначно определить файл. Текущий текст сохранён.");
  const unread = Array.isArray(note.payload.source_unread_files) ? note.payload.source_unread_files : [];
  const payload:Record<string,unknown> = {...note.payload,
    extracted_text: replaceFileText(String(note.payload.extracted_text || ""), names, index, input.text.trim(), unread),
    source_unread_files: unread.filter(i=>i!==index)};
  if (kind==="document") {
    const verified=checkedRecognitions([{uri:"",name:attachment.name,mimeType:attachment.mime}],
      [{index:0,name:attachment.name,status:"success",text:input.text,producer:input.producer,segments:input.segments,pdfCoverage:input.pdfCoverage}]);
    const old=note.payload.source_pdf_coverage;
    payload.source_pdf_coverage=[...Array.isArray(old) ? old.filter(row=>row?.index!==index) : [],
      ...(pdfCoverageRows(verified) || []).map(row=>({...row,index}))];
  }
  return repo.reviseEntity(note.id,note.record_version,payload,"Повторное распознавание оригинала",
    undefined,undefined,async (tx,entityId) => {
      const current = await tx.getFirstAsync<{id:string;record_status:string}>(
        "SELECT a.id,e.record_status FROM memory_attachments a "+
        "JOIN memory_entities e ON e.id=a.entity_id "+
        "WHERE a.id=? AND a.entity_id=? AND e.id=?",
        [attachment.id,entityId,note.id]);
      if (!current || current.record_status !== "active" ||
          await fingerprintExtractionSource(tx,attachment.id) !== input.expectedSourceVersion)
        throw new MemoryConflictError("stale_memory_version");
      await appendExtractionInTransaction(tx,{
        attachmentId:attachment.id,
        producerKind:producerKind(kind,input.producer),producerId:input.producer,producerRevision:"file-reading-v2",
        status:"partial",coverage:input.pdfCoverage?"partial":"unknown",segments,
      });
    });
}
