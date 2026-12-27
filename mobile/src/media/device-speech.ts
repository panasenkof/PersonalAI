import { getWhisperStatus, initWhisper, transcribeAudioFile } from "./whisper";
import { WHISPER } from "./producers";

/** Speech readers installed on this phone. Nothing leaves it. */
export async function transcribeOnDevice(uri: string, signal?: AbortSignal): Promise<{ text: string; producer: string }> {
  await initWhisper();
  if (getWhisperStatus().state !== "ready")
    throw new Error("Для чтения речи на телефоне скачайте распознавание речи в настройках «Для работы офлайн».");
  return { text: await transcribeAudioFile(uri, signal), producer: WHISPER };
}
