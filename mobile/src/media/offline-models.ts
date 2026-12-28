import { useEffect, useSyncExternalStore } from "react";
import { cancelEmbedderDownload, deleteEmbedder, downloadEmbedder, EMBEDDER_APPROX_MB, getEmbedderStatus, useEmbedderStatus } from "./embedder";
import { schedulePhotoIndex } from "./photo-index-runner";
import { cancelRussianOcrDownload, getRussianOcrStatus, installRussianOcr, refreshRussianOcrStatus, removeRussianOcrModel, useRussianOcrStatus } from "./russian-ocr";
import { scheduleVectors, stopVectors } from "./vector-runner";
import { VISION_MODELS } from "./vision-model-catalog";
import { cancelVisionModelDownload, deleteVisionModel, downloadVisionModel, getVisionModelStatus, useVisionModelStatus } from "./vision-model-manager";
import { cancelTinyASRDownload, deleteTinyASR, downloadTinyASR, getTinyASRStatus, useTinyASRStatus } from "./tinyasr";
import { TINYASR_CHOICES } from "./tinyasr-core";

/** Everything the phone needs to work without the internet, in one list for
 * the settings and the setup wizard. Each model keeps its own loader. */
export type OfflineId = "text" | "tinyasr" | "search" | "photos";
export type OfflineModel = {
  id: OfflineId; title: string; purpose: string;
  approxMb: number;
  state: "checking" | "absent" | "downloading" | "ready" | "unsupported"; percent: number; error: string;
};
const [vision] = VISION_MODELS, [tinyasr] = TINYASR_CHOICES;
const loaders: Record<OfflineId, { ready: () => boolean; download: () => Promise<void>; cancel: () => void; remove: () => Promise<void> }> = {
  text: { ready: () => getRussianOcrStatus().ready, download: installRussianOcr, cancel: cancelRussianOcrDownload, remove: removeRussianOcrModel },
  tinyasr: { ready: () => getTinyASRStatus().state === "ready", download: () => downloadTinyASR(tinyasr.id), cancel: cancelTinyASRDownload, remove: deleteTinyASR },
  search: { ready: () => getEmbedderStatus().state === "ready", download: downloadEmbedder, cancel: cancelEmbedderDownload,
    remove: async () => { stopVectors(); await deleteEmbedder(); } },
  photos: { ready: () => Boolean(getVisionModelStatus().activeId), download: () => downloadVisionModel(vision.id), cancel: cancelVisionModelDownload,
    remove: () => deleteVisionModel(vision.id) },
};

let queue: OfflineId[] = [];
const listeners = new Set<() => void>();
const publish = (next: OfflineId[]) => { queue = next; listeners.forEach(l => l()); };
/** The chosen models still to come; leaving the screen does not stop them. */
export const useOfflineQueue = () => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => queue, () => queue);

export async function downloadOffline(profile: string, ids: OfflineId[]): Promise<void> {
  if (queue.length) return;
  publish(ids);
  try {
    while (queue.length) {
      const id = queue[0];
      // The loader keeps its own error for the list. The other models still come.
      await loaders[id].download().catch(() => undefined);
      if (loaders[id].ready()) {
        if (id === "search") scheduleVectors(profile, 0);
        if (id === "photos") schedulePhotoIndex(profile, 0);
      }
      publish(queue.slice(1));
    }
  } finally { publish([]); }
}
export function cancelOffline(): void {
  const [active] = queue;
  if (active) { publish([active]); loaders[active].cancel(); }
}
export const removeOffline = async (id: OfflineId) => loaders[id].remove();

export function useOfflineModels(): OfflineModel[] {
  const ocr = useRussianOcrStatus(), speech = useTinyASRStatus(), search = useEmbedderStatus(), photos = useVisionModelStatus();
  useEffect(() => { void refreshRussianOcrStatus(); }, []);
  const common = (s: typeof speech | typeof search) => ({
    state: s.state === "error" ? "absent" as const : s.state,
    percent: s.state === "downloading" ? s.progress : 0, error: s.state === "error" ? s.message : "" });
  return [
    { id: "text", title: "Текст на фото и сканах", purpose: "Чтение русского текста", approxMb: 3.9,
      state: ocr.busy ? "downloading" : !ocr.checked ? "checking" : ocr.ready ? "ready" : "absent", percent: ocr.percent, error: ocr.error },
    { id: "tinyasr", title: "Речь, TinyASR", purpose: "Диктовка без интернета и чтение аудиофайлов на русском", approxMb: tinyasr.approxMb, ...common(speech) },
    { id: "search", title: "Поиск по смыслу", purpose: "Находит записи без точных слов", approxMb: EMBEDDER_APPROX_MB, ...common(search) },
    { id: "photos", title: "Поиск по фото", purpose: "Находит снимки по описанию и похожие", approxMb: vision.approxMB,
      state: photos.busy ? "downloading" : !photos.loaded ? "checking" : photos.activeId ? "ready" : "absent",
      percent: photos.progress, error: photos.error },
  ];
}
