import type { DirectAgentOptions } from "../engine";
import type { ToolSpec, TurnState } from "./types";
import { segmentSource, type SegmentSource } from "../../local-memory/types";
import { validLocation } from "../../local-memory/extractions";
import { matchesSourceRead } from "../../local-memory/source-retrieval";

/** ARCH-2: source extraction tools retain their canonical ACL/version readers. */
export function sourceTools(
  options: DirectAgentOptions, turn: TurnState,
): ToolSpec[] {
  const handles=new Map<string,SegmentSource>();
  const key=(id:string,v:number,s:Omit<SegmentSource,'sourceVersion'>)=>JSON.stringify([id,v,s.attachmentId,s.extractionId,s.segmentId]);
  const invalid={error:"invalid_source_evidence"};
  const idOf=(v:unknown)=>typeof v==="string" && v.length<=128 && !/[\u0000-\u001f]/.test(v) ? v : "";
  function track(result:Record<string,unknown>,limit:number,parent?:{id:string;version:number}){
    if(result.scope!=="standard_active_notes" || !Array.isArray(result.segments) || result.segments.length>limit ||
       (parent ? result.recordId!==parent.id || result.recordVersion!==parent.version || result.metadataOnly!==true
         : result.matchMode!=="exact_fts_phrase")) return invalid;
    const verified:{id:string;version:number;segment:SegmentSource}[]=[];
    for(const entry of result.segments) {
      const segment=segmentSource(entry);
      const id=parent?.id ?? idOf(entry?.recordId),version=parent?.version ?? entry?.recordVersion;
      if(!segment || !id || !Number.isSafeInteger(version) || version<1 ||
         (entry.recordId!==undefined && entry.recordId!==id) ||
         (entry.recordVersion!==undefined && entry.recordVersion!==version) ||
         entry.sourceCheck!=="part_manifest_revision" || entry.locationConfidence!=="producer_reported")return invalid;
      validLocation(entry.location);
      verified.push({id,version,segment});
    }
    if(parent && !verified.length)turn.trackNote(parent);
    for(const ref of verified) {
      handles.set(key(ref.id,ref.version,ref.segment),ref.segment);
      turn.trackNote(ref);
    }
    return result;
  }
  return [
    ...(options.searchSources ? [{
      definition: { name: "search_local_source_segments",
        description: "Искать точную последовательность 1–3 ключевых слов внутри распознанных вложений. При hasMore=true передать nextOffset как offset для следующей страницы ТОГО ЖЕ query. Разрешённые активные заметки и короткие превью, не весь документ; страница/таймкод только по данным обработчика.",
        parameters: { type: "object", properties: {
          query: { type: "string" }, limit: { type: ["integer","null"] },
          offset: { type: ["integer","null"] },
        }, required: ["query","limit","offset"], additionalProperties: false },
      }, effect: "read" as const,
      execute: async (args: Record<string,unknown>) => {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        const limit = args.limit ?? 8;
        const offset = args.offset ?? 0;
        if (query.length < 2 || query.length > 120 ||
            !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 20 ||
            !Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 2_000_000) {
          return { error: "invalid_source_search_request" };
        }
        const result=await options.searchSources!(query, Number(limit), Number(offset));
        const checked=track(result,Number(limit));
        // The phrase index has no stems, so an empty page only covers this word form.
        return "segments" in checked && Array.isArray(checked.segments) && !checked.segments.length && checked.hasMore===false
          ? {...checked,hint:"Проверена только эта форма слов. Попробуй другую форму или search_local_notes. Это не доказывает отсутствие сведений."} : checked;
      },
      verify: (r: Record<string,unknown>) => Array.isArray(r.segments) &&
        r.scope === "standard_active_notes" &&
        r.matchMode === "exact_fts_phrase" ? "read" as const : "failed" as const,
    }] : []),
    ...(options.listSources ? [{
      definition: { name: "list_local_sources",
        description: "Получить только названия источников, короткие превью и координаты извлечённых фрагментов конкретной ранее найденной заметки по id/version. Список не является полным текстом; указанная обработчиком страница/время не проверены независимо по оригиналу.",
        parameters: { type: "object", properties: {
          id: { type: "string" }, version: { type: "integer" }, limit: { type: ["integer","null"] },
        }, required: ["id","version","limit"], additionalProperties: false },
      }, effect: "read" as const,
      execute: async (args: Record<string,unknown>) => {
        const id = idOf(args.id);
        const version = args.version, limit = args.limit ?? 15;
        if (!id || !Number.isSafeInteger(version) || Number(version) < 1 ||
            !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 30) {
          return { error: "invalid_source_list_request" };
        }
        const result=await options.listSources!(id, Number(version), Number(limit));
        return track(result,Number(limit),{id,version:Number(version)});
      },
      verify: (r: Record<string, unknown>) => Array.isArray(r.segments) &&
        r.metadataOnly === true && r.scope === "standard_active_notes" ? "read" as const : "failed" as const,
    }] : []),
    ...(options.readSource ? [{
      definition: { name: "read_local_source_segment",
        description: "Читать ограниченный текст одного сегмента конкретного вложения. Использовать только идентификаторы из list_local_sources, в той же версии записи. Повторно проверяет права и исходник. Координаты имеют уровень producer_reported, а unknown не является страницей/таймкодом.",
        parameters: { type: "object", properties: {
          id: { type: "string" }, version: { type: "integer" },
          attachmentId: { type: "string" }, extractionId: { type: "string" },
          segmentId: { type: "string" }, offset: { type: ["integer","null"] },
          budget: { type: ["integer","null"] },
        }, required: ["id","version","attachmentId","extractionId","segmentId","offset","budget"],
        additionalProperties: false },
      }, effect: "read" as const,
      execute: async (args: Record<string,unknown>) => {
        const id=idOf(args.id),attachmentId=idOf(args.attachmentId);
        const extractionId=idOf(args.extractionId),segmentId=idOf(args.segmentId);
        const version = args.version, offset = args.offset ?? 0, budget = args.budget ?? 3000;
        if (!id || !attachmentId || !extractionId || !segmentId ||
            !Number.isSafeInteger(version) || Number(version) < 1 ||
            !Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 6000 ||
            !Number.isSafeInteger(budget) || Number(budget) < 1 || Number(budget) > 4000) {
          return { error: "invalid_source_read_request" };
        }
        const handle=key(id,Number(version),{attachmentId,extractionId,segmentId});
        const segment=handles.get(handle);
        if(!segment)return {error:"unknown_source_segment"};
        const result=await options.readSource!(id, Number(version), attachmentId, extractionId, segmentId,
          Number(offset), Number(budget));
        if(!matchesSourceRead(result,id,Number(version),segment,Number(offset),Number(budget)))return invalid;
        const end=result.offset+result.content.length;
        const ref={id,version:Number(version),segment};
        turn.trackNote(ref);
        if(result.content.trim()) {
          const linkAs=turn.rememberSource({...ref,title:"Фрагмент вложения",via:"assistant",
            range:{startChar:Number(offset),endChar:end}});
          return {...result,linkAs};
        }
        return result;
      },
      verify: (r: Record<string, unknown>) => typeof r.content === "string" &&
        typeof r.hasMore === "boolean" && r.sourceCheck === "part_manifest_revision" &&
        r.locationConfidence === "producer_reported" ? "read" as const : "failed" as const,
    }] : []),
  ];
}
