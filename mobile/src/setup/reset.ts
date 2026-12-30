import { resetCalendarAccess } from "../calendar/access";
import { saveModelCallLimit } from "../direct-agent/agent-preferences";
import { DEFAULT_DIAGNOSTICS, setDiagnosticSettings } from "../direct-agent/diagnostics";
import { setIndexTermsEnabled } from "../direct-agent/enrich-runner";
import { DEFAULT_MODEL_CALL_LIMIT } from "../direct-agent/limits";
import { clearDirectConnections } from "../direct-agent/settings";
import { saveTransferPrompts } from "../direct-agent/transfer-prompts";
import { saveMemoryLibraryView } from "../design/nebula/memoryViewPreference";
import { resetAppearance } from "../design/nebula/useChatAppearance";
import { saveRecoveryModels } from "../media/model-backup-recovery";
import { DEFAULT_PHOTO_RESULT_COUNT, savePhotoResultCount } from "../media/photo-result-preferences";
import { DEFAULT_MEDIA_PREFERENCES, saveMediaPreferences } from "../media/preferences";
import { revokeOnlineSpeechConsent, setVoiceEngine } from "../media/voice-engine";
import { forgetTelegramAccount } from "../telegram/account";
import { clearTelegramBot } from "../telegram/bot-settings";
import { clearTelegramApiCredentials, clearTelegramSettings } from "../telegram/settings";
import { clearDisk } from "../yandex-disk/account";
import { updateFlags } from "./preferences";

/** Every owner returns its own settings to the first-launch values. App lock,
 * the database key, Android permissions and downloaded models are not settings
 * and stay. One failed step does not keep the other secrets on the device.
 * Returns the names of the steps that failed. */
export async function resetSettings(profile: string, assertActive: () => void): Promise<string[]> {
  const steps: [string, () => Promise<unknown>][] = [
    ["вопросы перед передачей данных", () => saveTransferPrompts(profile, "all")],
    ["доступ к календарю", () => resetCalendarAccess(profile)],
    ["слова для поиска", () => setIndexTermsEnabled(false, profile)],
    ["подключения моделей и ключи", () => clearDirectConnections(profile)],
    ["чтение файлов", () => saveMediaPreferences(profile, DEFAULT_MEDIA_PREFERENCES)],
    ["голосовой ввод", async () => { await revokeOnlineSpeechConsent(); assertActive(); await setVoiceEngine("system"); }],
    ["лимиты", async () => {
      await saveModelCallLimit(profile, DEFAULT_MODEL_CALL_LIMIT);
      assertActive();
      await savePhotoResultCount(profile, DEFAULT_PHOTO_RESULT_COUNT);
    }],
    ["диагностика", () => setDiagnosticSettings(profile, DEFAULT_DIAGNOSTICS)],
    ["оформление", async () => { await resetAppearance(); assertActive(); await saveMemoryLibraryView(profile, "grid"); }],
    ["подсказки", async () => { await updateFlags(profile, () => ({ intro: "done" })); assertActive(); await saveRecoveryModels(profile); }],
    ["бот и загрузка из Telegram", async () => { await clearTelegramSettings(profile); assertActive(); await clearTelegramBot(profile); }],
    ["Яндекс Диск", () => clearDisk(profile)],
    // Last: it needs the network. The app credentials stay until it succeeds, to allow a repeat.
    ["вход в Telegram", async () => { await forgetTelegramAccount(profile, assertActive); assertActive(); await clearTelegramApiCredentials(profile); }],
  ];
  const failed: string[] = [];
  for (const [name, reset] of steps) {
    assertActive();
    try { await reset(); } catch { failed.push(name); }
  }
  assertActive();
  return failed;
}
