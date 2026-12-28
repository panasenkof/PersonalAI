import { memoryText } from "../local-memory/search-index";
import { matchesSourceRead, readLocalApprovedSourceSegment } from "../local-memory/source-retrieval";
import type { SqliteMemoryRepository } from "../local-memory/repository";
import type { EntityRecord, NoteSource } from "../local-memory/types";

/** `changed`: the note no longer holds the text the answer used. */
export type OpenedSource={version:number;excerpt?:string;changed?:true};

/** Search hints raise the version too. Only another text makes a quoted passage obsolete. */
async function sameText(db:SqliteMemoryRepository,note:EntityRecord,version:number) {
  if(note.record_version===version)return true;
  const cited=(await db.revisions("entity",note.id)).find(r=>r.version===version+1)?.before_state as EntityRecord|undefined;
  return cited?.payload!==undefined && memoryText(cited.payload)===memoryText(note.payload);
}

/** Resolve the cited representation. A note edited after the answer still opens
 * when it is accessible now, but without a passage that can no longer be checked.
 * Invalid coordinates must not fall through to a different body. */
export async function noteSourcePassage(profile:string,db:SqliteMemoryRepository,
  note:EntityRecord|null,link:NoteSource):Promise<OpenedSource> {
  const {segment,range}=link;
  const unavailable=new Error(range || segment?"Фрагмент изменился или больше недоступен.":"Запись изменилась или больше недоступна.");
  if(!note || note.id!==link.id) throw unavailable;
  if(range && (!Number.isSafeInteger(range.startChar) || !Number.isSafeInteger(range.endChar) ||
    range.startChar<0 || range.endChar<=range.startChar))throw unavailable;
  const version=note.record_version;
  const revised=version!==link.version;
  const changed=async():Promise<OpenedSource>=>{
    if(!await db.noteSourcesCurrent([{id:note.id,version}]))throw unavailable;
    return {version,changed:true};
  };
  if(segment) {
    if(!range || range.endChar>6000 || range.endChar-range.startChar>4000)throw unavailable;
    const length=range.endChar-range.startChar;
    // The canonical segment read checks the parent, ACL, run and original
    // manifest together. A range inside an extraction never indexes memoryText.
    const result=await readLocalApprovedSourceSegment(profile,note.id,version,
      segment.attachmentId,segment.extractionId,segment.segmentId,range.startChar,length)
      .catch(()=>null);
    if(!result || !matchesSourceRead(result,note.id,version,segment,range.startChar,length) ||
      result.content.length!==length) {
      if(revised)return changed();
      throw unavailable;
    }
    const where=result.location;
    const location=where.kind==="page" ? "Страница "+where.page :
      where.kind==="time" ? (where.startMs/1000)+"–"+(where.endMs/1000)+" с" : "";
    return {version,excerpt:(location ? location+" по данным обработки · " : "")+result.content};
  }
  if(revised && !await sameText(db,note,link.version))return changed();
  let excerpt:string|undefined;
  if(range) {
    const value=memoryText(note.payload);
    const {startChar,endChar}=range;
    if(endChar>value.length)throw unavailable;
    excerpt=value.slice(startChar,Math.min(endChar,startChar+900))+(endChar-startChar>900?"…":"");
  }
  if(!await db.noteSourcesCurrent([{...link,version}]))throw unavailable;
  return {version,excerpt};
}
