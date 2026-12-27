import { useFocusEffect } from "@react-navigation/native";
import { ExpoSpeechRecognitionModule as Speech, useSpeechRecognitionEvent } from "expo-speech-recognition";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { nativeInteractionActive, withNativeInteraction } from "../security/native-interaction";
import { appendDictation, NO_SERVICE_MESSAGE, START_TIMEOUT_MS, startTimeoutMessage, voiceErrorMessage } from "../media/voice";
import { startWhisperDictation, useWhisperStatus } from "../media/whisper";
import { launchAndroidVoiceActivity } from "../media/android-voice-activity";
import type { DictationSession } from "../media/whisper";
import { hasOnlineSpeechConsent, resolveVoiceEngine, useVoiceEngine } from "../media/voice-engine";
import { MAX_USER_PROMPT_CHARS } from "../direct-agent/limits";
import {NebulaAction} from "../design/nebula/components";
import { IconAction } from "./IconAction";

const FINAL_RESULT_TIMEOUT_MS = 12_000;
const PHRASE_TOO_LONG = "Фраза не поместилась. Разделите её на части и повторите диктовку.";
type DictationProps = {
  maxLength?: number;
  value: string; onChange: (text: string) => void; disabled?: boolean; onError: (message: string) => void;
  onSetupRequired?: () => void;
  onBegin?: () => void; onActiveChange?: (active: boolean) => void;
  /** Real native recognizer stage for the decorative Home orb. */
  onPhaseChange?: (phase: "idle" | "starting" | "listening" | "finishing") => void;
};
/** Each mounted owner has one draft. Unmounting (including clearing the draft
 * or changing conversations) invalidates permission requests and late results.
 * A sheet calls this hook ABOVE its BottomSheet: the sheet's content is removed
 * while the system speech window covers the app, the dictation must outlive it. */
export function useDictation({ value, onChange, disabled = false, onError, onSetupRequired, onBegin, onActiveChange, onPhaseChange, maxLength = MAX_USER_PROMPT_CHARS }: DictationProps) {
  const whisper = useWhisperStatus();
  const voice = useVoiceEngine();
  const selectedEngine = resolveVoiceEngine(voice.preference, whisper.state === "ready");
  const session = useRef<DictationSession | null>(null);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const viaWhisper = useRef(false);
  const owns = useRef(false);
  const starting = useRef(false);
  const started = useRef(false);
  const finishing = useRef(false);
  const base = useRef("");
  const expected = useRef("");
  const [phase, setPhase] = useState<"idle" | "starting" | "listening" | "finishing">("idle");
  useEffect(() => { onActiveChange?.(phase !== "idle"); onPhaseChange?.(phase); }, [phase, onActiveChange, onPhaseChange]);
  useEffect(() => () => { onActiveChange?.(false); onPhaseChange?.("idle"); }, [onActiveChange, onPhaseChange]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdog = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimers = () => {
    if (timer.current) clearTimeout(timer.current);
    if (watchdog.current) clearTimeout(watchdog.current);
    if (finalTimer.current) clearTimeout(finalTimer.current);
    timer.current = watchdog.current = finalTimer.current = null;
  };
  const suggestSetup = (message: string) => onSetupRequired
    ? onSetupRequired()
    : onError(message + " Откройте «Настройки → Голосовой ввод».");
  const report = (message: string) => onError(message + (
    message.includes(NO_SERVICE_MESSAGE) && (whisper.state === "absent" || whisper.state === "error")
      ? " Или скачайте распознавание на телефон: Настройки → Голосовой ввод → Голос без интернета."
      : ""
  ));
  const stop = useCallback(() => {
    generation.current++;
    clearTimers();
    const wasOwner = owns.current;
    const wasWhisper = viaWhisper.current;
    owns.current = viaWhisper.current = starting.current = started.current = finishing.current = false;
    controller.current?.abort(); controller.current = null;
    if (wasWhisper) void session.current?.stop();
    else if (wasOwner) try { Speech.abort(); } catch { /* already stopped */ }
    session.current = null; setPhase("idle");
  }, []);
  // Only the recognizer may replace its own interim text. A keyboard edit
  // takes ownership even while permission, system UI or final decoding is pending.
  useLayoutEffect(() => {
    if ((starting.current || owns.current) && value !== expected.current) stop();
  }, [value, stop]);
  function acceptTranscript(text: string) {
    if (!text) return;
    const next = appendDictation(base.current, text, maxLength);
    if (next === null) {
      // Discard only this recognizer's provisional text, never a keyboard edit.
      stop();
      if (expected.current !== base.current) onChange(base.current);
      onError(PHRASE_TOO_LONG);
      return;
    }
    expected.current = next;
    onChange(next);
  }
  const markFinishing = () => {
    if (!owns.current || finishing.current) return false;
    finishing.current = true; setPhase("finishing"); clearTimers();
    finalTimer.current = setTimeout(() => {
      if (!owns.current) return;
      report("Голосовой ввод: распознавание последней фразы заняло слишком долго. Уже распознанный текст сохранён; повторите ввод оставшейся части.");
      stop();
    }, FINAL_RESULT_TIMEOUT_MS);
    return true;
  };
  const finish = () => {
    if (!markFinishing()) return;
    try { if (viaWhisper.current) void session.current?.stop(); else Speech.stop(); }
    catch (e) { report((e as Error).message || "Не удалось завершить диктовку."); stop(); }
  };
  useSpeechRecognitionEvent("start", () => {
    if (!owns.current || viaWhisper.current) return;
    started.current = true; setPhase("listening");
    if (watchdog.current) clearTimeout(watchdog.current);
    watchdog.current = null;
  });
  useSpeechRecognitionEvent("speechend", () => {
    // Non-continuous system recognition owns endpointing and finalization.
    // Calling stop again here can discard its pending final result.
    if (owns.current && !viaWhisper.current) markFinishing();
  });
  useSpeechRecognitionEvent("result", event => {
    if (!owns.current || viaWhisper.current || AppState.currentState !== "active") return;
    acceptTranscript(event.results[0]?.transcript || "");
    if (event.isFinal) markFinishing();
  });
  useSpeechRecognitionEvent("end", () => {
    if (!owns.current || viaWhisper.current) return;
    owns.current = starting.current = started.current = finishing.current = false;
    clearTimers(); setPhase("idle");
  });
  useSpeechRecognitionEvent("error", event => {
    // Android Google uses its own Activity, not these iOS SpeechRecognizer callbacks.
    if (!owns.current || viaWhisper.current) return;
    if (event.error !== "aborted") report(voiceErrorMessage(event.error, event.message));
    stop();
  });
  useFocusEffect(useCallback(() => stop, [stop]));
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => { if (state === "background" && !nativeInteractionActive()) stop(); });
    return () => { sub.remove(); stop(); };
  }, [stop]);
  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);
  useEffect(() => stop, [voice.preference, stop]);

  async function startWhisper(token: number) {
    const aborter = new AbortController(); controller.current = aborter;
    owns.current = viaWhisper.current = true;
    try {
      const running = await withNativeInteraction(() => startWhisperDictation(
        text => { if (generation.current === token && viaWhisper.current && AppState.currentState === "active") acceptTranscript(text); },
        message => { if (generation.current === token && owns.current) onError(message); },
        () => {
          if (generation.current !== token || !viaWhisper.current) return;
          viaWhisper.current = owns.current = starting.current = finishing.current = false;
          session.current = null; controller.current = null; clearTimers(); setPhase("idle");
        }, { signal: aborter.signal, onFinishing: () => { if (generation.current === token) markFinishing(); } }));
      if (generation.current !== token || !viaWhisper.current) { void running.stop(); return; }
      session.current = running;
      if (!finishing.current) setPhase("listening");
    } catch (e) {
      if (generation.current === token && !aborter.signal.aborted) { onError((e as Error).message || "Голос на телефоне: не удалось начать диктовку."); stop(); }
    } finally { if (generation.current === token) starting.current = false; }
  }
  async function start() {
    if (disabled || !voice.loaded || voice.saving || owns.current || starting.current) return;
    if (value.length >= maxLength) { onError("Текст слишком длинный для диктовки. Освободите место или начните новый текст."); return; }
    if (voice.error) { onError(voice.error); return; }
    if (selectedEngine === "whisper" && whisper.state !== "ready") {
      if (whisper.state === "downloading") onError(`Модель Whisper ещё скачивается (${whisper.progress}%). Дождитесь завершения.`);
      else suggestSetup(whisper.state === "unsupported" ? "Whisper недоступен на этом телефоне." : "Скачайте «Речь, Whisper» для диктовки на телефоне.");
      return;
    }
    const token = ++generation.current;
    base.current = expected.current = value;
    starting.current = true; setPhase("starting");
    if (selectedEngine === "whisper") {
      onBegin?.();
      return startWhisper(token);
    }
    try {
      const consent = await hasOnlineSpeechConsent();
      if (token !== generation.current) return;
      if (!consent) {
        suggestSetup("Для системной диктовки разрешите распознавание речи через интернет.");
        return;
      }
      onBegin?.();
      // Android uses the OS activity directly. Never start a second recognizer.
      if (Platform.OS === "android") {
        const result = await withNativeInteraction(() => launchAndroidVoiceActivity());
        if (token !== generation.current) return;
        if (result.status === "recognized") acceptTranscript(result.transcript);
        else if (result.status === "too_long") onError(PHRASE_TOO_LONG);
        else if (result.status === "empty") onError("Системная служба не вернула текст. Попробуйте ещё раз или используйте микрофон Gboard.");
        return;
      }
      if (!Speech.isRecognitionAvailable()) throw new Error(NO_SERVICE_MESSAGE);
      const currentPermission = await Speech.getPermissionsAsync?.();
      if (generation.current !== token) return;
      const permission = currentPermission?.granted ? currentPermission :
        await withNativeInteraction(() => Speech.requestPermissionsAsync(), { permissionPrompt: true });
      if (generation.current !== token) return;
      if (!permission.granted) throw new Error("Голосовой ввод: нет разрешения на микрофон. Разрешите микрофон для PersAI в настройках телефона.");
      owns.current = true; started.current = finishing.current = false;
      Speech.start({
        lang: "ru-RU", interimResults: true, continuous: false, requiresOnDeviceRecognition: false, addsPunctuation: true,
      });
      if (!owns.current) return;
      if (!started.current) watchdog.current = setTimeout(() => {
        if (owns.current && !started.current) { report(startTimeoutMessage()); stop(); }
      }, START_TIMEOUT_MS);
      if (!finishing.current) timer.current = setTimeout(finish, 60_000);
    } catch (e) {
      if (generation.current !== token) return;
      if (Platform.OS === "android") onError("Системная диктовка недоступна. Проверьте приложение Google или используйте микрофон Gboard.");
      else report((e as Error).message || "Голосовой ввод: не удалось начать распознавание.");
      stop();
    } finally {
      if (generation.current === token) {
        starting.current = false;
        if (!owns.current) setPhase("idle");
      }
    }
  }
  const active = phase !== "idle";
  // While the model loads or the last phrase is decoded, the button cancels:
  // the user is never locked out. Text already in the draft stays there.
  const waiting = phase === "starting" || phase === "finishing";
  const press = () => waiting ? stop() : active ? finish() : void start();
  const accessibilityLabel = phase === "starting" ? "Отменить подготовку диктовки" : phase === "finishing" ? "Прервать распознавание последней фразы" : active ? "Остановить диктовку" : "Голосовой ввод";
  const hint = phase === "starting" ? "Отменить запуск диктовки."
    : phase === "finishing" ? "Оставить уже распознанный текст."
    : active ? "Завершить диктовку до паузы в речи."
    : selectedEngine === "whisper" ? "Распознать речь на телефоне. Текст останется в поле."
    : "Системная служба может передать речь через интернет. Текст останется в поле.";
  return { active, label: accessibilityLabel, hint, press, disabled: disabled || voice.saving, loaded: voice.loaded };
}

export function DictationButton({ dictation: d }: { dictation: ReturnType<typeof useDictation> }) {
  return <IconAction compact explainOnTap={false} icon={d.active ? "square" : "mic"} label={d.label}
    accessibilityLabel={d.label} hint={d.hint} hintAbove hintAlign="center"
    disabled={d.disabled || !d.loaded} emphasized={d.active} onPress={d.press} />;
}

export function VoiceInput({ trial, ...props }: DictationProps & { trial?: boolean }) {
  const d = useDictation(props);
  if (trial) return <NebulaAction label={d.active ? d.label : "Начать пробу"} variant="primary" disabled={d.disabled} onPress={d.press}/>;
  return <DictationButton dictation={d} />;
}
