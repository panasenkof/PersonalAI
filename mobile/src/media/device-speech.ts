import { TINYASR } from "./producers";
import { getTinyASRStatus, initTinyASR, transcribeAudioFile } from "./tinyasr";

/** Speech from a file, read on this phone. Nothing leaves it. */
export async function transcribeOnDevice(uri: string, signal?: AbortSignal): Promise<{ text: string; producer: string }> {
  if (signal?.aborted) throw new Error("Разбор файла остановлен");
  await initTinyASR();
  if (getTinyASRStatus().state !== "ready")
    throw new Error("Для чтения речи на телефоне скачайте «Речь, TinyASR» в настройках «Для работы офлайн».");
  return { text: await transcribeAudioFile(uri, signal), producer: TINYASR };
}
