import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { DirectConnections } from "../direct-agent/settings";
import { nebulaRadii, nebulaSpacing, nebulaTouch, nebulaTypography } from "../design/nebula/tokens";
import { Copy } from "../setup/Surface";
import { useTheme } from "../theme";
import { DEFAULT_MEDIA_PREFERENCES, loadMediaPreferences, saveMediaPreferences, type MediaPreferences, type ReadingMode } from "./preferences";

const MODES: { id: ReadingMode; name: string; text: string }[] = [
  { id: "device", name: "На телефоне, офлайн", text: "Файл никуда не уходит. Ошибок больше, нужные загрузки есть в разделе «Для работы офлайн»." },
  { id: "online", name: "Через ИИ в интернете", text: "Файл получит подключённый вами сервис ИИ, это может быть платно. Файлы личных записей всё равно читает только телефон." },
];

/** The one choice of who reads photos, audio and scans. Saved at once. */
export function MediaSettings({ profile, connections }: { profile: string; connections: DirectConnections }) {
  const t = useTheme();
  const [prefs, setPrefs] = useState<MediaPreferences>(DEFAULT_MEDIA_PREFERENCES);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const own = ++generation.current;
    setBusy(true); setError("");
    void loadMediaPreferences(profile).then(value => { if (own === generation.current) setPrefs(value); })
      .catch(() => { if (own === generation.current) setError("Не удалось прочитать настройку. Откройте экран ещё раз."); })
      .finally(() => { if (own === generation.current) setBusy(false); });
    return () => { generation.current++; };
  }, [profile]);
  async function choose(next: MediaPreferences) {
    if (busy) return;
    const own = generation.current;
    setBusy(true); setError("");
    try {
      await saveMediaPreferences(profile, next);
      if (own === generation.current) setPrefs(next);
    } catch { if (own === generation.current) setError("Не удалось сохранить выбор. Действует прежний."); }
    finally { if (own === generation.current) setBusy(false); }
  }
  const option = (key: string, name: string, text: string, checked: boolean, next: MediaPreferences) =>
    <Pressable key={key} accessibilityRole="radio" accessibilityLabel={name} accessibilityHint={text} aria-checked={checked}
      accessibilityState={{ checked, disabled: busy }} disabled={busy} onPress={() => void choose(next)}
      style={{ minHeight: nebulaTouch.minimum, justifyContent: "center", gap: nebulaSpacing.xs, padding: nebulaSpacing.md, borderWidth: 1,
        borderColor: checked ? t.secondary : t.line, borderRadius: nebulaRadii.field, backgroundColor: checked ? t.soft : t.panel }}>
      <Text style={{ color: checked ? t.secondary : t.text, ...nebulaTypography.body, fontWeight: "600" }}>{checked ? "● " : "○ "}{name}</Text>
      {text ? <Text style={{ color: t.muted, ...nebulaTypography.label }}>{text}</Text> : null}
    </Pressable>;
  const services = connections.connections.filter(c => c.model && c.baseUrl);
  const active = services.find(c => c.id === connections.activeId);
  const reader = prefs.connectionId ? services.find(c => c.id === prefs.connectionId) : active;
  return <View style={{ gap: nebulaSpacing.sm }}>
    <View accessibilityRole="radiogroup" accessibilityLabel="Как читать фото, аудио и сканы" style={{ gap: nebulaSpacing.sm }}>
      {MODES.map(m => option(m.id, m.name, m.text, prefs.mode === m.id, { ...prefs, mode: m.id }))}
    </View>
    {prefs.mode === "online" && services.length ? <View accessibilityRole="radiogroup" accessibilityLabel="Кто читает" style={{ gap: nebulaSpacing.sm }}>
      <Copy prominent>Кто читает</Copy>
      {option("active", "Текущее подключение" + (active ? " · " + active.name : ""), "", !prefs.connectionId, { ...prefs, connectionId: "" })}
      {services.map(c => option(c.id, c.name, "", prefs.connectionId === c.id, { ...prefs, connectionId: c.id }))}
      <Copy>Если сервис не умеет читать такой файл или откажет, его прочитает телефон. Речь сейчас умеет DeepSeek.</Copy>
    </View> : null}
    {prefs.mode === "online" && !reader ? <Copy alert>Подключение не найдено. Пока читает телефон.</Copy> : null}
    {error ? <Copy alert>{error}</Copy> : null}
  </View>;
}
