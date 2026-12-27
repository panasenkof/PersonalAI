import { refreshGoogleSpeech, transcribeWithGoogle } from "./google-speech";
import { GOOGLE_SPEECH, WHISPER } from "./producers";
import { getWhisperStatus, initWhisper, transcribeAudioFile } from "./whisper";

/** Speech readers installed on this phone. Nothing leaves it. Whisper reads
 * only where Google is not installed or could not read this recording. */
export async function transcribeOnDevice(uri: string, signal?: AbortSignal): Promise<{ text: string; producer: string }> {
  let failure: unknown;
  if ((await refreshGoogleSpeech()).state === "ready") {
    try { return { text: await transcribeWithGoogle(uri, signal), producer: GOOGLE_SPEECH }; }
    catch (error) { if (signal?.aborted) throw error; failure = error; }
  }
  await initWhisper();
  if (getWhisperStatus().state === "ready")
    return { text: await transcribeAudioFile(uri, signal), producer: WHISPER };
  if (failure) throw new Error("Google на телефоне не смог прочитать эту запись.", { cause: failure });
  throw new Error("Для чтения речи на телефоне скачайте распознавание речи в настройках «Для работы офлайн».");
}
