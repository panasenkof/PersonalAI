import { useEffect, useSyncExternalStore } from "react";
import { requireOptionalNativeModule } from "expo-modules-core";

/** Google ML Kit on the phone. The system owns the model, so it is downloaded
 * from here but cannot be deleted from here. */
type Native = { status(): Promise<string>; download(): Promise<void>; transcribe(uri: string): Promise<string>; cancel(): void };
export type GoogleSpeechStatus = { state: "checking" | "absent" | "downloading" | "ready" | "unsupported"; error: string; upgradeAvailable?: boolean };

let status: GoogleSpeechStatus = { state: "checking", error: "" };
const listeners = new Set<() => void>();
const publish = (next: GoogleSpeechStatus) => { status = next; listeners.forEach(l => l()); };
const native = () => requireOptionalNativeModule<Native>("PersaiSpeechFile");
export const getGoogleSpeechStatus = () => status;

export async function refreshGoogleSpeech(): Promise<GoogleSpeechStatus> {
  if (status.state === "downloading") return status;
  const found = await native()?.status().catch(() => "unsupported");
  if (status.state as string !== "downloading")
    publish(found === "upgrade" ? { state: "ready", upgradeAvailable: true, error: status.error } :
      { state: found === "available" ? "ready" : found === "absent" ? "absent" : "unsupported", error: status.error });
  return status;
}
export async function downloadGoogleSpeech(): Promise<void> {
  const module = native();
  if (!module || status.state === "downloading") return;
  publish({ state: "downloading", error: "" });
  let error = "";
  try { await module.download(); }
  catch (e) {
    if (!cancelled) error = "Не удалось скачать распознавание Google. Проверьте интернет и повторите.";
  }
  cancelled = false;
  publish({ state: "checking", error });
  await refreshGoogleSpeech();
}
let cancelled = false;
export function cancelGoogleSpeechDownload(): void {
  if (status.state !== "downloading") return;
  cancelled = true;
  native()?.cancel();
}

export async function transcribeWithGoogle(uri: string, signal?: AbortSignal): Promise<string> {
  const module = native();
  if (!module) throw new Error("Распознавание Google недоступно.");
  const check = () => { if (signal?.aborted) throw new Error("Разбор файла остановлен"); };
  check();
  const stop = () => module.cancel();
  signal?.addEventListener("abort", stop);
  try {
    const text = (await module.transcribe(uri)).trim();
    check();
    if (!text) throw Object.assign(new Error("Google не вернул текст."), { code: "E_SPEECH_EMPTY" });
    return text;
  } finally { signal?.removeEventListener("abort", stop); }
}

export function useGoogleSpeechStatus(): GoogleSpeechStatus {
  useEffect(() => { void refreshGoogleSpeech(); }, []);
  return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, getGoogleSpeechStatus, getGoogleSpeechStatus);
}
