import React, { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { saveTransferPrompts, useTransferPrompts, type TransferPrompts } from "../direct-agent/transfer-prompts";
import { useProfile } from "../profile/ProfileContext";
import { Card, Copy } from "../setup/Surface";
import { useTheme } from "../theme";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";

export const TRANSFER_MODES: readonly { id: TransferPrompts; title: string; text: string }[] = [
  { id: "all", title: "Спрашивать всё", text: "Вопрос перед каждой передачей: фото, звук, большие документы, «Входящие», поиск в интернете." },
  { id: "sensitive", title: "Только чувствительное", text: "Вопрос перед передачей фото, звука, больших документов и «Входящих». Поиск в интернете идёт сразу, текст запроса виден в чате." },
  { id: "none", title: "Не спрашивать", text: "Всё, к чему у помощника открыт доступ, уходит сразу. Вопрос останется, если нужно превысить лимит обращений." },
];

export function TransferPromptsCard() {
  const profile = useProfile(), t = useTheme(), mode = useTransferPrompts(profile);
  const [confirm, ask] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const writing = useRef(false);
  const choose = async (next: TransferPrompts) => {
    if (writing.current) return;
    writing.current = true; setSaving(true); setError(false);
    try { await saveTransferPrompts(profile, next); } catch { setError(true); }
    finally { writing.current = false; setSaving(false); }
  };
  return <Card icon="help-circle" title="Спрашивать перед передачей данных">
    <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
      {TRANSFER_MODES.map(({ id, title, text }) => {
        const checked = mode === id;
        return <Pressable key={id} accessibilityRole="radio" accessibilityLabel={title} accessibilityHint={text}
          accessibilityState={{ checked, disabled: saving }} aria-checked={checked} disabled={saving}
          onPress={() => { if (!checked) { if (id === "none") ask(true); else void choose(id); } }}
          style={{ minHeight: 48, flexDirection: "row", gap: 12, padding: 12, borderRadius: 14, borderWidth: 1,
            borderColor: checked ? t.accent : t.line, backgroundColor: checked ? t.soft : t.panel }}>
          <Feather name={checked ? "check-circle" : "circle"} size={20} color={checked ? t.secondary : t.muted} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: t.text, fontWeight: "700", fontSize: 16 }}>{title}</Text>
            <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>{text}</Text>
          </View>
        </Pressable>;
      })}
    </View>
    {error && <Copy alert>Не удалось сохранить выбор. Пока спрашиваем перед каждой передачей.</Copy>}
    <Copy>Личные записи и выключенный поиск остаются закрытыми в любом режиме. Сохранение и правку заметок вы по-прежнему подтверждаете.</Copy>
    <NebulaConfirmSheet visible={confirm} title="Не спрашивать перед передачей?"
      message="Выбранная модель и поисковый сервис будут получать данные без вопроса, в том числе после смены подключения. Модель сама составляет поисковый запрос, в него могут попасть сведения из ваших записей. Запросы могут быть платными. Вернуть вопросы можно в любой момент."
      confirmLabel="Не спрашивать" cancelLabel="Отмена" onCancel={() => ask(false)}
      onConfirm={() => { ask(false); void choose("none"); }} />
  </Card>;
}
