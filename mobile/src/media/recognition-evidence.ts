import { appendExtractionInTransaction, type ExtractionSegmentInput } from "../local-memory/extractions";
import { mediaKind, type ImportFile, type MediaKind } from "./kinds";
import type { FileRecognition } from "./batch-recognition";

/** UTF-16-safe bounded segments; avoids fabricating PDF pages or audio times.
 * <=3000 codepoints keeps UTF-16 .length <=6000 even with astral characters.
 */
export function unknownSegments(text: string) {
  const characters = Array.from(text);
  const segments: Array<{ text: string; location: { kind: 'unknown' } }> = [];
  for (let pos = 0; pos < characters.length; pos += 3000) {
    segments.push({ text: characters.slice(pos, pos + 3000).join(''), location: { kind: 'unknown' } });
  }
  return segments;
}
/** The recognition was produced separately for each saved original, before
 * the user edited the combined note. Do not infer page/time or trust filenames
 * alone: indexes and file names must match the ORIGINAL selection order. */
export function checkedRecognitions(originals: ImportFile[], values?: FileRecognition[]) {
  if (values === undefined) return undefined;
  if (!Array.isArray(values) || !originals.length || values.length > originals.length) throw new Error('invalid_recognition_sources');
  const used = new Set<number>();
  let total = 0;
  return values.map(item => {
    if (!Number.isSafeInteger(item.index) || item.index < 0 || item.index >= originals.length ||
        used.has(item.index) || item.name !== originals[item.index].name ||
        !['success','error'].includes(item.status)) throw new Error('invalid_recognition_sources');
    used.add(item.index);
    if (item.status === 'error') {
      if (item.text !== undefined) throw new Error('invalid_recognition_sources');
      return { index: item.index, status: 'error' as const };
    }
    if (typeof item.text !== 'string' || !item.text.trim()) throw new Error('invalid_recognition_sources');
    const text = item.text.trim();
    // Only offline OCR is allowed to produce PDF page evidence; image-only
    // modes cannot be forged for audio/documents.
    if (item.imageMode !== undefined &&
      !((mediaKind(originals[item.index]) === 'image' &&
         ['describe','document-text','offline-ocr'].includes(item.imageMode)) ||
        (mediaKind(originals[item.index]) === 'document' && item.imageMode === 'offline-ocr')))
      throw new Error('invalid_image_recognition_mode');
    if (item.asrProducerId !== undefined &&
        ((mediaKind(originals[item.index]) !== 'audio' &&
          !(mediaKind(originals[item.index]) === 'video' && item.asrProducerId === 'local-whisper')) ||
         !['local-whisper','openai:gpt-transcribe','openai:whisper-1','openai:gpt-4o-transcribe','openai:gpt-4o-mini-transcribe'].includes(item.asrProducerId)))
      throw new Error('invalid_asr_producer');
    total += text.length;
    if (total > 60_000) throw new Error('recognition_source_text_too_large');
    // Timestamp ranges are accepted only for audio and only when a processor
    // supplied ALL of them. They mark source intervals, not word-level proof.
    const segments = item.segments;
    if (segments !== undefined) {
      const sourceKind=mediaKind(originals[item.index]);
      if (!['audio','document'].includes(sourceKind) ||
          !Array.isArray(segments) || !segments.length || segments.length > 128) {
        throw new Error('invalid_recognition_segments');
      }
      let previousEnd = 0, totalSegmentChars = 0;
      for (const part of segments) {
        const loc = part?.location;
        const validTime = sourceKind === 'audio' && loc?.kind === 'time' &&
          Number.isSafeInteger(loc.startMs) && Number.isSafeInteger(loc.endMs) &&
          loc.startMs >= previousEnd && loc.endMs > loc.startMs &&
          loc.endMs <= 24 * 60 * 60 * 1000;
        const validPage = sourceKind === 'document' && loc?.kind === 'page' &&
          Number.isSafeInteger(loc.page) && loc.page >= 1 && loc.page <= 128 &&
          loc.page >= previousEnd;
        if (typeof part?.text !== 'string' || !part.text.trim() || part.text.length > 6000 ||
            (!validTime && !validPage)) {
          throw new Error('invalid_recognition_segments');
        }
        previousEnd = loc.kind === 'time' ? loc.endMs : loc.page;
        totalSegmentChars += part.text.length;
      }
      if (totalSegmentChars > 60_000) throw new Error('invalid_recognition_segments');
    }
    // Source page count is metadata, not authority to invent a locator.
    // Only the trusted document extraction's reported pages may be persisted.
    const pdf = item.pdfCoverage;
    if (pdf !== undefined) {
      const sourceKind = mediaKind(originals[item.index]);
      const actualPages = new Set(segments?.filter(part => part.location.kind === 'page')
        .map(part => part.location.kind === 'page' ? part.location.page : 0));
      const reported = pdf.totalPageCount;
      if (sourceKind !== 'document' || !segments?.length ||
          !actualPages.size || pdf.coverage !== 'partial' ||
          !Number.isSafeInteger(pdf.extractedPageCount) ||
          pdf.extractedPageCount !== actualPages.size ||
          (reported !== null && (!Number.isSafeInteger(reported) || reported < 1 || reported > 128)) ||
          (reported !== null && [...actualPages].some(page => page > reported)) ||
          !Array.isArray(pdf.missingPages) ||
          (reported === null && pdf.missingPages.length !== 0)) throw new Error('invalid_pdf_page_coverage');
      const expectedMissing = reported === null ? [] : Array.from({length:reported},(_,i)=>i+1)
        .filter(page=>!actualPages.has(page));
      if (pdf.missingPages.length !== expectedMissing.length ||
          pdf.missingPages.some((page,i)=>page !== expectedMissing[i])) throw new Error('invalid_pdf_page_coverage');
    }
    return { index: item.index, status: 'success' as const, text,
      ...(segments ? { segments } : {}),
      ...(pdf ? { pdfCoverage: pdf } : {}),
      ...(item.imageMode ? { imageMode: item.imageMode } : {}),
      ...(item.asrProducerId ? { asrProducerId: item.asrProducerId } : {}) };
  });
}

type Checked = NonNullable<ReturnType<typeof checkedRecognitions>>[number];

export function pdfCoverageRows(verified: Checked[] | undefined) {
  return verified?.flatMap(x => x.status === 'success' && x.pdfCoverage
      ? [{ index: x.index, total_page_count: x.pdfCoverage.totalPageCount,
        extracted_page_count: x.pdfCoverage.extractedPageCount,
        missing_pages: x.pdfCoverage.missingPages }]
      : []);
}

export async function writeRecognition(tx:Parameters<typeof appendExtractionInTransaction>[0],
  attachmentId:string,kind:MediaKind,run:Extract<Checked,{status:"success"}>) {
  await appendExtractionInTransaction(tx, {
    attachmentId,
    producerKind: kind === 'audio' || run.asrProducerId ? 'asr' : kind === 'document' ? 'pdf' :
      kind === 'image' ? (run.imageMode === 'offline-ocr' ? 'ocr' : 'vision') : kind === 'text' ? 'text' : 'unknown',
    producerId: run.asrProducerId ? run.asrProducerId :
      kind === 'document' && run.imageMode === 'offline-ocr' ? 'android-tesseract-5-rus' :
      kind === 'image' && run.imageMode === 'offline-ocr' ? 'android-tesseract-5-rus' :
      run.segments && kind === 'document' ? 'android-pdf-text' :
      run.segments ? 'openai-whisper-1' : 'persai-media-extract',
    producerRevision: run.asrProducerId ? 'file-asr-v1' :
      kind === 'document' && run.imageMode === 'offline-ocr' ? 'native-page-and-russian-ocr-v1' :
      kind === 'image' && run.imageMode === 'offline-ocr' ? 'local-tesseract-rus-v1' :
      run.segments && kind === 'document' ? 'native-page-v1' :
      run.segments ? 'official-segment-time-v1' :
      kind === 'image' && run.imageMode === 'document-text' ? 'provider-photo-document-text-v1' : 'source-text-v1',
    status: 'partial', coverage: run.pdfCoverage ? 'partial' : 'unknown',
    segments: run.segments || unknownSegments(run.text),
  });
}
