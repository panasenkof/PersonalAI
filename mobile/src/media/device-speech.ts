import { refreshGoogleSpeech, transcribeWithGoogle } from "./google-speech";
import { GOOGLE_SPEECH, TINYASR } from "./producers";
import { decodeSpeech, withWavFile } from "./speech-wav";
import { getTinyASRStatus, initTinyASR, transcribeAudioFile } from "./tinyasr";

type SpeechReading = { text: string; producer: string; speechNotice?: string };

// Only known conditions and the numeric GenAiException code can reach the UI.
// Never echo an exception, audio path, or partial transcript into the notice.
function googleFailure(error: unknown): { notice: string; retryWav?: boolean } {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case "E_SPEECH_EMPTY": return { notice: "Google не вернул текст.", retryWav: true };
    case "E_SPEECH_FILE":
    case "E_SPEECH_INPUT": return { notice: "Google не смог прочитать аудиофайл.", retryWav: true };
    case "E_SPEECH_BUSY":
    case "E_SPEECH_MLKIT_9": return { notice: "Сервис распознавания Google занят." };
    case "E_SPEECH_ABSENT":
    case "E_SPEECH_MLKIT_8":
    case "E_SPEECH_MLKIT_606": return { notice: "Модель Google для распознавания речи недоступна." };
    case "E_SPEECH_MLKIT_16": return { notice: "Этот режим распознавания Google не поддерживается." };
    case "E_SPEECH_MLKIT_27": return { notice: "Google ограничил распознавание для экономии заряда." };
    case "E_SPEECH_MLKIT_30": return { notice: "Google запретил распознавание в фоновом режиме." };
    case "E_SPEECH_MLKIT_12": return { notice: "Запись слишком большая для Google." };
    case "E_SPEECH_MLKIT_-100": return { notice: "Запись слишком короткая для Google." };
    case "E_SPEECH_MLKIT_-107": return { notice: "Переполнился аудиобуфер Google.", retryWav: true };
    case "E_SPEECH_STOPPED":
    case "E_SPEECH_MLKIT_7": throw new Error("Разбор файла остановлен");
  }
  const sdk = typeof code === "string" && /^E_SPEECH_MLKIT_(-?\d{1,5})$/.exec(code);
  return { notice: sdk ? `Ошибка распознавания Google (код ${sdk[1]}).` : "Сбой распознавания Google." };
}

/** Speech readers installed on this phone. Nothing leaves it. TinyASR reads
 * only where Google is not installed or could not read this recording. */
export async function transcribeOnDevice(uri: string, signal?: AbortSignal): Promise<SpeechReading> {
  const check = () => { if (signal?.aborted) throw new Error("Разбор файла остановлен"); };
  check();
  const { state } = await refreshGoogleSpeech();
  check();
  let speechNotice: string;
  if (state === "ready") {
    try { return { text: await transcribeWithGoogle(uri, signal), producer: GOOGLE_SPEECH }; }
    catch (error) {
      check();
      const failure = googleFailure(error);
      speechNotice = failure.notice;
      // One local retry with known PCM framing. Keep the original for TinyASR.
      if (failure.retryWav) {
        let attempted = false;
        try {
          const samples = await decodeSpeech(uri, signal);
          check();
          const text = await withWavFile(samples, wav => {
            check();
            attempted = true;
            return transcribeWithGoogle(wav, signal);
          });
          return { text, producer: GOOGLE_SPEECH, speechNotice: "Google распознал речь после преобразования в WAV." };
        } catch (retryError) {
          check();
          if (!attempted) speechNotice += " Не удалось подготовить копию в WAV.";
          else {
            const retryNotice = googleFailure(retryError).notice;
            speechNotice += retryNotice === failure.notice ? " С копией в WAV результат тот же." : " Повторная попытка с WAV. " + retryNotice;
          }
        }
      }
    }
  } else {
    speechNotice = state === "absent" ? "Модель речи Google не скачана."
      : state === "downloading" ? "Модель речи Google ещё скачивается."
      : "Распознавание Google сейчас недоступно.";
  }
  check();
  await initTinyASR();
  check();
  if (getTinyASRStatus().state === "ready")
    return { text: await transcribeAudioFile(uri, signal), producer: TINYASR, speechNotice };
  if (state === "ready") throw new Error("Google на телефоне не смог прочитать эту запись. " + speechNotice);
  throw new Error("Для чтения речи на телефоне скачайте распознавание речи в настройках «Для работы офлайн».");
}
