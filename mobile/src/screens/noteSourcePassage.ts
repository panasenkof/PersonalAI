import { memoryText } from "../local-memory/search-index";
import { matchesSourceRead, readLocalApprovedSourceSegment } from "../local-memory/source-retrieval";
import type { SqliteMemoryRepository } from "../local-memory/repository";
import type { EntityRecord, NoteSource } from "../local-memory/types";

/** Resolve the cited representation only. Undefined means a verified full
 * record. Invalid coordinates must not fall through to a different body. */
export async function noteSourcePassage(profile:string,db:SqliteMemoryRepository,
  note:EntityRecord|null,link:NoteSource) {
  const {segment,range}=link;
  const unavailable=new Error(range || segment?"Фрагмент изменился или больше недоступен.":"Запись изменилась или больше недоступна.");
  if(!note || note.id!==link.id || note.record_version!==link.version) throw unavailable;
  if(range && (!Number.isSafeInteger(range.startChar) || !Number.isSafeInteger(range.endChar) ||
    range.startChar<0 || range.endChar<=range.startChar))throw unavailable;
  if(segment) {
    if(!range || range.endChar>6000 || range.endChar-range.startChar>4000)throw unavailable;
    const length=range.endChar-range.startChar;
    // The canonical segment read checks the parent, ACL, run and original
    // manifest together. A range inside an extraction never indexes memoryText.
    const result=await readLocalApprovedSourceSegment(profile,note.id,link.version,
      segment.attachmentId,segment.extractionId,segment.segmentId,range.startChar,length)
      .catch(()=>null);
    if(!result || !matchesSourceRead(result,note.id,link.version,segment,range.startChar,length) ||
      result.content.length!==length)throw unavailable;
    const where=result.location;
    const location=where.kind==="page" ? "Страница "+where.page :
      where.kind==="time" ? (where.startMs/1000)+"–"+(where.endMs/1000)+" с" : "";
    return (location ? location+" по данным обработки · " : "")+result.content;
  }
  let excerpt:string|undefined;
  if(range) {
    const value=memoryText(note.payload);
    const {startChar,endChar}=range;
    if(endChar>value.length)throw unavailable;
    excerpt=value.slice(startChar,Math.min(endChar,startChar+900))+(endChar-startChar>900?"…":"");
  }
  if(!await db.noteSourcesCurrent([link]))throw unavailable;
  return excerpt;
}
