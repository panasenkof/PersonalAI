/** Local adapter for the agent's photo tool. Only verified handles and
 * status leave the device. Query images and vectors stay inside this call. */
import { photoSearchReadiness83 } from "./photo-readiness";
import { loadPhotoResultCount, DEFAULT_PHOTO_RESULT_COUNT } from "./photo-result-preferences";
import type { ChatAttachment } from "../direct-agent/chat-attachments";
import type { MemoryHit } from "../local-memory/types";
import type { DirectAgentOptions, FoundPhoto } from "../direct-agent/engine";
import { localMemorySessionUnlocked, withLocalMemoryDatabase } from "../local-memory/storage";
import { SqliteMemoryRepository } from "../local-memory/repository";
import { searchWithVision83 } from "./vision-memory-query";
import { preparePhotoMatchChatAttachment83 } from "./vision-photo-query";

type PhotoQuery = { mode:"text"|"image"; description:string };
/** Provisional Vivo X200 Pro / EmbeddingGemma 2 cosine floors, not probabilities.
 * Test set: text relevant >= .6682 vs unrelated <= .6244; image related
 * .8587 vs unrelated .6902. Re-evaluate on larger positives/negatives in 83.6.
 */
export const VISION_TEXT_FLOOR83 = 0.65;
export const VISION_IMAGE_FLOOR83 = 0.77;
function closestPhotos(hits: MemoryHit[]): FoundPhoto[] {
  return hits.flatMap(({entity, originals}) =>
    (originals || []).filter(file => file.kind === "image").map(file => ({entity, file}))
  ).sort((a, b) => (b.file.imageSimilarity ?? -1) - (a.file.imageSimilarity ?? -1))
    .map(({entity, file}) => ({
      id: entity.id, title: (entity.title || "Фотография в памяти").slice(0, 160),
      via: "search", photo: true, photoAttachmentId: file.attachmentId,
      version: file.recordVersion, addedAt: file.addedAt, similarity: file.imageSimilarity,
    }));
}

export async function searchLocalPhotosFromChat83(
  profile:string,query:PhotoQuery,attachments:readonly ChatAttachment[]=[],
  signal?:AbortSignal,
):Promise<Awaited<ReturnType<NonNullable<DirectAgentOptions["searchPhotos"]>>>> {
  const guard=()=> {
    if(signal?.aborted)throw new Error("vision_query_cancelled");
    if(!localMemorySessionUnlocked())throw new Error("application_locked");
  };
  guard();
  const maxPhotos = await loadPhotoResultCount(profile).catch(() => DEFAULT_PHOTO_RESULT_COUNT);
  guard();
  if(query.mode==="image" && attachments.filter(a=>a.kind==="image").length!==1)
    throw new Error("vision_query_one_image");
  const {state: readiness, total, ready} = await photoSearchReadiness83(profile, signal);
  guard();
  if (readiness === "model_missing") return {text:"Для поиска фотографий нужна модель на телефоне.",memory:[],photoAction:"model"};
  if (readiness === "empty") return {text:"Пока нет фотографий, доступных для поиска.",memory:[],photoAction:"import"};
  if (readiness === "unprepared") return {text:"Фотографии есть. Подготовьте их для первого поиска.",memory:[],photoAction:"prepare"};
  const hits=query.mode==="image"
    ? await (async()=>{
        const vector=await preparePhotoMatchChatAttachment83(attachments.find(a=>a.kind==="image")!,signal);
        guard();
        return withLocalMemoryDatabase(profile,db=>new SqliteMemoryRepository(db)
          .searchMemory("",{
            sensitivities:["standard","inherit"],limit:20,
            imageVector:{model:vector.model,values:vector.values},
            minImageSimilarity:VISION_IMAGE_FLOOR83,
          }));
      })()
    : await searchWithVision83(profile,query.description,{
        sensitivities:["standard","inherit"],limit:20,requireVisionModel:true,
        minImageSimilarity:VISION_TEXT_FLOOR83,
      });
  guard();
  // A note can hold several photos: each matching original gets its own
  // result card; no photos vanish merely because they share a record ID.
  const found = closestPhotos(hits), memory = found.slice(0, maxPhotos);
  return {
    text:memory.length
      ? `${memory.length === 1 ? "Нашёл одно подходящее фото." : `Нашёл подходящих фото: ${memory.length}. Остальные варианты можно раскрыть.` } Нажмите на снимок, чтобы открыть оригинал.`
      : (ready < total ? `Поиск выполнен по ${ready} из ${total} открытых фото, похожих среди них нет. Остальные ещё не подготовлены.`
        : `Поиск выполнен по всем открытым фото (${total}), похожих нет.`) + " Другое описание или более крупный снимок предмета могут дать другой результат.",
    memory, coverage: ready < total ? "partial" : "complete", compared: ready, total, ...(found.length > memory.length ? {more:true} : {}),
    ...(!memory.length && ready < total ? {photoAction:"prepare" as const} : {}),
  };
}
