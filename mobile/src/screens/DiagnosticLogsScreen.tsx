import { useFocusEffect } from "@react-navigation/native";
import React, { useCallback, useRef, useState } from "react";
import Constants from "expo-constants";
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProfile } from "../profile/ProfileContext";
import { useTheme } from "../theme";
import { NebulaConfirmSheet } from "../components/NebulaConfirmSheet";
import { NebulaAction } from "../design/nebula/components";
import { withNativeInteraction } from "../security/native-interaction";
import { DEFAULT_DIAGNOSTICS, deleteDiagnosticFiles, getDiagnosticSettings, listDiagnosticFiles, setDiagnosticSettings, shareDiagnosticFile } from "../direct-agent/diagnostics";
import type { DiagnosticFile, DiagnosticSettings } from "../direct-agent/diagnostics";
import { recentAndroidCrashes, shareAndroidCrashReport, systemCrashDiagnosticsAvailable } from "../direct-agent/android-crash-diagnostics";
import type { AndroidCrash } from "../direct-agent/android-crash-diagnostics";

/** Temporary QA-only screen. Files are private; nothing is uploaded automatically. */
export function DiagnosticLogsScreen() {
  const profile = useProfile();
  // Keep pending confirmations and in-flight reads scoped to their original profile.
  return <ProfileDiagnostics key={profile} profile={profile} />;
}

function ProfileDiagnostics({ profile }: { profile: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [prefs, setPrefs] = useState<DiagnosticSettings>(DEFAULT_DIAGNOSTICS);
  const [logs, setLogs] = useState<DiagnosticFile[]>([]);
  const [crashes, setCrashes] = useState<AndroidCrash[]>([]);
  const [crashAvailable, setCrashAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const operationPending = useRef(false);
  const [notice, setNotice] = useState("");
  const [clearScope, setClearScope] = useState<{ profile: string; names: string[] } | null>(null);
  const [consentProfile, setConsentProfile] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const card = { backgroundColor: t.panel, borderWidth: 1, borderColor: t.line, borderRadius: 18, padding: 16 };
  const refresh = useCallback(async () => {
    if (!profile) return;
    const [settings, files] = await Promise.all([
      getDiagnosticSettings(profile), listDiagnosticFiles(profile),
    ]);
    setPrefs(settings); setLogs(files);
    const native = systemCrashDiagnosticsAvailable();
    setCrashAvailable(native); setCrashes(native ? recentAndroidCrashes() : []);
    setReady(true);
  }, [profile]);
  useFocusEffect(useCallback(() => {
    let current = true;
    if (profile) {
      void Promise.all([
        getDiagnosticSettings(profile), listDiagnosticFiles(profile),
      ]).then(([settings, files]) => {
        if (current) {
          setPrefs(settings); setLogs(files);
          if (settings.enabled && !settings.answerConsent) setConsentProfile(profile);
          try {
            const native = systemCrashDiagnosticsAvailable();
            setCrashAvailable(native); setCrashes(native ? recentAndroidCrashes() : []);
          } catch {
            setCrashAvailable(false); setCrashes([]);
            setNotice("Не удалось получить историю системных сбоев Android.");
          }
          setReady(true);
        }
      }).catch(() => { if (current) { setNotice("Не удалось прочитать диагностику"); setReady(true); } });
    }
    return () => { current = false; setClearScope(null); setConsentProfile(null); };
  }, [profile]));
  const run = async (operation: () => Promise<void>, success?: string) => {
    if (!profile || busy || operationPending.current) return;
    operationPending.current = true;
    setBusy(true); setNotice("");
    try {
      await operation();
      if (success) setNotice(success);
      await refresh();
    } catch (error) {
      const changed = error instanceof Error && error.message === "DIAGNOSTIC_FILES_CHANGED";
      if (changed) { try { await refresh(); } catch { /* keep cancellation safe */ } }
      setNotice(changed
        ? "Список журналов изменился. Проверьте его и подтвердите удаление заново."
        : "Операция с журналом не выполнена. Повторите попытку.");
    }
    finally { operationPending.current = false; setBusy(false); }
  };
  const update = (next: DiagnosticSettings) => void run(async () => {
    await setDiagnosticSettings(profile!, next);
    setPrefs(next);
  });
  const confirmRecording = () => {
    if (!profile || consentProfile !== profile || !ready || busy) return;
    setConsentProfile(null);
    update({ enabled: true, includeContent: true, answerConsent: true });
  };
  const confirmClear = () => {
    if (!profile || !ready || busy || !logs.length) return;
    setClearScope({ profile, names: logs.map(file => file.name).sort() });
  };
  const finishClear = () => {
    const scope = clearScope;
    setClearScope(null);
    if (!scope || !profile || profile !== scope.profile || busy) return;
    void run(async () => {
      // The confirmation belongs to exactly the files shown, not an earlier
      // profile or an outdated list after an ongoing diagnostic session.
      const now = (await listDiagnosticFiles(scope.profile)).map(file => file.name).sort();
      if (now.length !== scope.names.length || now.some((name, index) => name !== scope.names[index])) {
        throw new Error("DIAGNOSTIC_FILES_CHANGED");
      }
      await deleteDiagnosticFiles(scope.profile);
    }, "Журналы удалены.");
  };
  const control = (title: string, detail: string, checked: boolean, disabled: boolean, change: (v: boolean) => void) =>
    <View style={{ ...card, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={{ color: t.text, fontSize: 16, fontWeight: "700", flex: 1 }}>{title}</Text>
        <Switch style={{ minHeight: 48 }} accessibilityLabel={title} disabled={disabled || busy || !ready} value={checked} onValueChange={change} />
      </View>
      <Text style={{ color: t.muted, lineHeight: 20 }}>{detail}</Text>
    </View>;
  return <><ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 18, paddingBottom: insets.bottom + 30, gap: 14 }}>
    <Text style={{ color: t.text, fontSize: 24, fontWeight: "800" }}>Диагностика PersAI</Text>
    <Text style={{ color: t.muted, lineHeight: 21 }}>Временная функция для тестирования PersAI. Журналы JSONL сохраняются только во внутреннем хранилище приложения. Они не отправляются разработчикам автоматически.</Text>
    {control("Записывать диагностику",
      prefs.enabled && !prefs.answerConsent
        ? "Действует прежний режим. Чтобы записывать ответы по памяти и прошлым чатам, выключите и снова включите диагностику."
        : "В журнал попадут вопросы, ответы, этапы поиска, вызовы ИИ, время и ошибки. После проверки выключите запись.",
      prefs.enabled, !profile, enabled => enabled ? setConsentProfile(profile) : update(DEFAULT_DIAGNOSTICS))}
    <Text style={{ color: t.muted, lineHeight: 21 }}>До 12 файлов примерно по 2 МБ. При записи удаляются журналы старше 7 дней. Выключение диагностики сохраняет файлы. Удалить их можно внизу экрана.</Text>
    <View style={{ gap: 9 }}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 20, fontWeight: "700" }}>Сбои Android ({crashes.length})</Text>
      <Text style={{ color: t.muted, lineHeight: 20 }}>
        История вылетов и зависаний Android за последние 7 дней. Для новых Java-сбоев приложение также пытается сохранить стек ошибки в приватном хранилище. Отчёт доступен после повторного запуска. Отправить его можно вручную.
      </Text>
      {!crashAvailable ? <Text style={{ color: t.muted }}>Системная диагностика недоступна в этой сборке или на устройстве.</Text> :
        crashes.length === 0 ? <Text style={{ color: t.muted }}>Недавних сбоев не обнаружено.</Text> : crashes.map(crash =>
          <Pressable key={crash.timestamp + "-" + crash.reason} accessibilityRole="button"
            accessibilityLabel={"Поделиться отчётом Android " + crash.timestamp} disabled={busy}
            onPress={() => void run(() => withNativeInteraction(() => shareAndroidCrashReport(crash, String(Constants.expoConfig?.extra?.buildSha || ""))))}
            style={{ ...card, gap: 6 }}>
            <Text style={{ color: t.secondary, fontWeight: "700" }}>
              {crash.reason === "native" ? "Нативный сбой" : crash.reason === "anr" ? "Зависание (ANR)" : "Ошибка Java"} · {new Date(crash.timestamp).toLocaleString("ru-RU")}
            </Text>
            <Text style={{ color: t.muted }}>Код: {crash.status} · нажмите, чтобы поделиться отчётом</Text>
          </Pressable>)}
      <Text style={{ color: t.muted, lineHeight: 19 }}>
        Отчёт может содержать личные данные. Проверьте получателя перед передачей. Tombstone Android 12+ сохраняется в исходном бинарном формате (Base64).
      </Text>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
      <Text style={{ color: t.text, fontSize: 20, fontWeight: "700" }}>Журналы ({logs.length})</Text>
      {busy ? <ActivityIndicator color={t.secondary} /> : null}
    </View>
    {!logs.length ? <Text style={{ color: t.muted }}>Файлов пока нет. Включите диагностику и отправьте сообщение помощнику.</Text> : logs.map(file =>
      <Pressable key={file.name} accessibilityRole="button" accessibilityLabel={"Поделиться журналом " + file.name}
        disabled={busy} onPress={() => void run(() => withNativeInteraction(() => shareDiagnosticFile(profile!, file.name)))}
        style={{ ...card, gap: 6 }}>
        <Text style={{ color: t.secondary, fontWeight: "700" }}>{file.name} ↗</Text>
        <Text style={{ color: t.muted }}>{Math.max(1, Math.ceil(file.size / 1024))} КБ · нажмите, чтобы передать файл</Text>
      </Pressable>)}
    <View style={{ alignItems: "flex-start" }}>
      <NebulaAction icon="refresh-cw" size="compact" label="Обновить"
        accessibilityLabel="Обновить список журналов" disabled={busy}
        onPress={() => void run(async () => {})} />
    </View>
    {logs.length ? <NebulaAction testID="diagnostics-clear-open" icon="trash-2" label="Удалить все журналы" size="compact"
      accessibilityLabel="Удалить все журналы" variant="danger" disabled={busy || !ready} onPress={confirmClear} /> : null}
    {notice ? <Text accessibilityRole="alert" style={{ color: t.muted }}>{notice}</Text> : null}
  </ScrollView>
    <NebulaConfirmSheet visible={clearScope !== null && clearScope.profile === profile}
      title="Удалить журналы?"
      message={`Файлов диагностики для удаления: ${clearScope?.names.length ?? 0}. Восстановить их нельзя. Заметки и диалоги сохранятся.`}
      confirmLabel="Удалить журналы" cancelLabel="Оставить журналы" danger disabled={busy || !ready}
      onCancel={() => setClearScope(null)} onConfirm={finishClear} />
    <NebulaConfirmSheet visible={!!profile && consentProfile === profile}
      title="Записывать вопросы и ответы?"
      message="Журнал сохранит новые вопросы и ответы целиком, включая сведения из памяти, прошлых чатов и входящих. В него могут попасть черновики, результаты поиска и личные данные. Типовые ключи доступа маскируются. Файлы останутся на телефоне до ручной отправки."
      confirmLabel="Включить запись" cancelLabel={prefs.enabled ? "Оставить как было" : "Отмена"}
      disabled={busy || !ready} onCancel={() => setConsentProfile(null)} onConfirm={confirmRecording} />
  </>;
}
