import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useTinyASRStatus } from "../media/tinyasr";
import { grantOnlineSpeechConsent, hasOnlineSpeechConsent, resolveVoiceEngine, setVoiceEngine, useVoiceEngine } from "../media/voice-engine";
import { useTheme } from "../theme";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";

/** Who listens to dictation. The model is downloaded with the other offline ones. */
export function VoiceModelCard() {
  const t = useTheme();
  const status = useTinyASRStatus();
  const voice = useVoiceEngine();
  // The choice being saved is shown immediately; TinyASR settings appear only for TinyASR.
  const selected = voice.pending ?? resolveVoiceEngine(voice.preference, status.state === "ready");
  const googleOnAndroid = Platform.OS === "android";
  const systemLabel = googleOnAndroid ? "Google — системное окно" : "Системное распознавание";
  const [googleConsent, setGoogleConsent] = useState<boolean | null>(null);
  const [notice, setNotice] = useState("");
  const [asking, ask] = useState(false);
  const intent = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void hasOnlineSpeechConsent().then(allowed => { if (mounted.current) setGoogleConsent(allowed); });
    return () => { mounted.current = false; intent.current++; };
  }, []);
  const selectEngine = async (engine: "system" | "tinyasr") => {
    const request = ++intent.current;
    ask(false); setNotice("");
    if (engine === "tinyasr") {
      void setVoiceEngine("tinyasr").catch(() => { if (mounted.current && request === intent.current) setNotice("Не удалось сохранить выбор. Повторите."); });
      return;
    }
    try {
      const permitted = await hasOnlineSpeechConsent();
      if (!mounted.current || request !== intent.current) return;
      if (permitted) {
        void setVoiceEngine("system").catch(() => { if (mounted.current && request === intent.current) setNotice("Не удалось сохранить выбор. Повторите."); });
      } else ask(true);
    } catch {
      if (mounted.current && request === intent.current) setNotice("Не удалось проверить согласие на передачу речи. Повторите выбор.");
    }
  };
  const allow = () => {
    ask(false);
    const decision = ++intent.current;
    void grantOnlineSpeechConsent().then(() => {
      if (!mounted.current || intent.current !== decision) return;
      setGoogleConsent(true);
      return setVoiceEngine("system");
    }).catch(() => {
      if (mounted.current && intent.current === decision) setNotice("Не удалось сохранить разрешение. Попробуйте ещё раз.");
    });
  };

  return <>
    <Text style={{ color: t.muted, lineHeight: 20 }}>Выберите способ диктовки для чата и заметок.</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel="Способ распознавания речи" style={{ gap: 8 }}>
      {([
        { id: "system", name: systemLabel, detail: googleOnAndroid ? "Google может обрабатывать речь через интернет." : "Речь может передаваться через интернет." },
        { id: "tinyasr", name: "TinyASR на телефоне", detail: status.state === "unsupported" ? "Недоступно на этом устройстве."
          : status.state === "ready" ? "Без интернета. Модель уже на телефоне." : "Без интернета. Нужно скачать модель." },
      ] as const).map(option => {
        const checked = voice.loaded && selected === option.id && (option.id !== "system" || googleConsent === true);
        const unavailable = option.id === "tinyasr" && status.state === "unsupported";
        const disabled = !voice.loaded || voice.saving || unavailable;
        return <Pressable key={option.id} accessibilityRole="radio" accessibilityLabel={option.name} accessibilityHint={option.detail} aria-checked={checked} accessibilityState={{ disabled }} disabled={disabled}
          onPress={() => { void selectEngine(option.id); }}
          style={{ minHeight: 56, padding: 12, gap: 4, borderRadius: 14, borderWidth: 1, borderColor: checked ? t.accent : t.line, backgroundColor: checked ? t.soft : t.panel, opacity: unavailable ? 0.5 : 1 }}>
          <Text style={{ color: checked ? t.secondary : t.text, fontWeight: "600" }}>{checked ? "● " : "○ "}{option.name}</Text>
          <Text style={{ color: t.muted, fontSize: 12, lineHeight: 17 }}>{option.detail}</Text>
        </Pressable>;
      })}
    </View>
    {!voice.loaded ? <Text style={{ color: t.muted }}>Загружаю настройки голоса…</Text> : null}
    {voice.error ? <Text accessibilityRole="alert" style={{ color: t.err }}>{voice.error}</Text> : null}
    {notice ? <Text accessibilityRole="alert" style={{ color: t.err }}>{notice}</Text> : null}
    {voice.loaded && !voice.error && selected === "tinyasr" && status.state !== "ready" && status.state !== "unsupported" ?
      <Text style={{ color: t.secondary }}>Скачайте «Речь, TinyASR» в разделе «Для работы офлайн».</Text> : null}
    <NebulaConfirmSheet visible={asking}
      title={googleOnAndroid ? "Распознавание Google" : "Системное распознавание"}
      message={googleOnAndroid
          ? "Откроется системное окно распознавания Android. Речь может передаваться Google через интернет. Разрешить этот способ ввода?"
          : "Речь может передаваться системной службе через интернет. Разрешить этот способ ввода?"}
      confirmLabel="Разрешить онлайн-распознавание" cancelLabel="Отмена" disabled={voice.saving}
      onCancel={() => ask(false)} onConfirm={allow} />
    </>;
}
