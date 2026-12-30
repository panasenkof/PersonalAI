import React, { useEffect, useRef, useState } from "react";
import { AppState, Linking, Text, TextInput, View } from "react-native";
import { NebulaAction } from "../design/nebula/components";
import { nebulaRadii, nebulaSpacing } from "../design/nebula/tokens";
import { Copy, Link } from "../setup/Surface";
import { useTheme } from "../theme";
import { clearDisk, finishDiskSignIn, inspectDisk, startDiskSignIn, type DiskAccountState } from "./account";
import { listDisk } from "./api";
import { DiskError } from "./errors";

const REGISTER = "https://oauth.yandex.ru/client/new/", REVOKE = "https://id.yandex.ru/personal/data-access";

/** Sign-in with the owner's own Yandex app. No password or app secret is asked for. */
export function YandexDiskCard({ profile }: { profile: string }) {
  const t = useTheme();
  const [state, setState] = useState<DiskAccountState>();
  const [clientId, setClientId] = useState(""), [code, setCode] = useState("");
  const [help, setHelp] = useState(false), [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const alive = useRef(true), running = useRef(false);

  const refresh = async (fill = false) => {
    const next = await inspectDisk(profile);
    if (!alive.current) return;
    setState(next);
    if (fill && next.clientId) setClientId(next.clientId);
  };
  useEffect(() => {
    alive.current = true;
    void refresh(true).catch(() => { if (alive.current) setError("Не удалось прочитать настройки Яндекс Диска."); });
    // The code expires while the owner is in the browser.
    const listener = AppState.addEventListener("change", next => { if (next === "active") void refresh().catch(() => {}); });
    return () => { alive.current = false; listener.remove(); };
  }, [profile]);

  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(""); setNotice("");
    try { await work(); }
    catch (reason) { if (alive.current) setError(reason instanceof Error && /^[А-ЯЁ]|^ClientID/.test(reason.message) ? reason.message : "Не удалось выполнить действие. Повторите."); }
    finally { running.current = false; if (alive.current) { setBusy(false); void refresh().catch(() => {}); } }
  }
  const connect = () => run(async () => { await Linking.openURL(await startDiskSignIn(profile, clientId)); });
  const finish = () => run(async () => {
    await finishDiskSignIn(profile, code);
    if (!alive.current) return;
    setCode("");
    try { await listDisk(profile, "disk:/"); }
    catch (reason) {
      throw new Error("Вход выполнен, но файлы пока недоступны. " + (reason instanceof DiskError ? reason.message : ""));
    }
    if (alive.current) setNotice("Диск подключён, список файлов читается.");
  });
  const disconnect = () => run(async () => {
    await clearDisk(profile);
    if (!alive.current) return;
    setLeaving(false); setClientId(""); setCode("");
    setNotice("Диск отключён на этом телефоне. Полностью отозвать доступ можно в Яндексе.");
  });

  const input = { borderWidth: 1, borderColor: t.line, borderRadius: nebulaRadii.field, backgroundColor: t.panel,
    color: t.text, minHeight: 48, paddingHorizontal: nebulaSpacing.md };
  if (!state) return <Copy alert={!!error}>{error || "Загружаю настройки…"}</Copy>;
  return <View style={{ gap: nebulaSpacing.md }}>
    <Copy prominent>{state.connected ? "Яндекс Диск подключён" : state.signInAgain ? "Нужно войти снова" : "Яндекс Диск не подключён"}</Copy>
    <Copy>Помощник видит названия файлов, когда вы спрашиваете о Диске, и читает файл, который нужен для ответа. Названия и прочитанный текст получает выбранная модель. Сохраняет PersAI только новые файлы в свою папку и только по вашей кнопке. Удалять и заменять файлы на Диске приложение не умеет.</Copy>
    {!state.connected ? <>
      <Copy>Нужен ClientID вашего приложения в Яндексе. Это не пароль, создать его можно бесплатно за несколько минут.</Copy>
      <Link label={help ? "Скрыть подсказку" : "Как получить ClientID"} onPress={() => setHelp(!help)} />
      {help ? <View style={{ gap: nebulaSpacing.xs }}>
        <Copy>1. Откройте страницу регистрации и войдите в свой Яндекс.</Copy>
        <Copy>2. Выберите «Для доступа к API или отладки».</Copy>
        <Copy>3. Назовите приложение PersAI и укажите свою почту.</Copy>
        <Copy>4. Добавьте права Диска: «Чтение всего Диска» (cloud_api:disk.read) и «Доступ к папке приложения на Диске» (cloud_api:disk.app_folder).</Copy>
        <Copy>5. Создайте приложение и скопируйте ClientID. Client secret не нужен, никому его не передавайте.</Copy>
        <NebulaAction icon="external-link" label="Открыть страницу Яндекса" onPress={() => { void Linking.openURL(REGISTER).catch(() => setError("Не удалось открыть браузер.")); }} />
      </View> : null}
      <TextInput accessibilityLabel="ClientID приложения Яндекса" autoCapitalize="none" autoCorrect={false} placeholder="ClientID"
        placeholderTextColor={t.muted} editable={!busy} value={clientId} onChangeText={setClientId} style={input} />
      <NebulaAction icon="log-in" label={state.waitingForCode ? "Получить новый код" : "Подключить"} variant={state.waitingForCode ? "quiet" : "primary"}
        disabled={busy || !clientId.trim()} onPress={connect} />
      {state.waitingForCode ? <>
        <Copy>Разрешите доступ в браузере, вернитесь сюда и введите код из Яндекса. Код действует 10 минут.</Copy>
        <TextInput accessibilityLabel="Код из Яндекса" autoCapitalize="none" autoCorrect={false} placeholder="Код из Яндекса"
          placeholderTextColor={t.muted} editable={!busy} value={code} onChangeText={setCode} style={input} />
        <NebulaAction icon="check" label="Завершить вход" variant="primary" disabled={busy || !code.trim()} onPress={finish} />
      </> : null}
    </> : null}
    {state.clientId ? <>
      {leaving ? <Copy>Вход и ClientID будут удалены с телефона. Файлы на Диске останутся.</Copy> : null}
      <NebulaAction label={leaving ? "Отключить" : "Отключить Диск"} variant="danger" disabled={busy}
        onPress={() => leaving ? void disconnect() : setLeaving(true)} />
      {leaving ? <NebulaAction label="Отмена" onPress={() => setLeaving(false)} /> : null}
    </> : null}
    <Link label="Управлять доступом в Яндексе" onPress={() => { void Linking.openURL(REVOKE).catch(() => setError("Не удалось открыть браузер.")); }} />
    {busy ? <Text accessibilityLiveRegion="polite" style={{ color: t.muted }}>Проверяю…</Text> : null}
    {error ? <Copy alert>{error}</Copy> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={{ color: t.ok }}>{notice}</Text> : null}
  </View>;
}
