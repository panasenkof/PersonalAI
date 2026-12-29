import React, { useEffect, useRef, useState } from "react";
import { Text, TextInput } from "react-native";
import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { memoryErrorMessage } from "../local-memory/errors";
import { MAX_PROFILE_TEXT_CHARS } from "../local-memory/note-limits";
import { cleanProfileText, loadProfileTexts, saveProfileText, type ProfileText, type ProfileTextKey } from "../local-memory/profile-texts";
import { NebulaAction } from "../design/nebula/components";
import { nebulaRadii, nebulaSpacing, nebulaTypography } from "../design/nebula/tokens";
import { useProfile } from "../profile/ProfileContext";
import { Card, Copy } from "../setup/Surface";
import { useLocalRead } from "../setup/useLocalRead";
import { useTheme } from "../theme";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";

const HINTS: Record<ProfileTextKey, { about: string; example: string }> = {
  about: { about: "Сведения, которые нужны почти в каждом разговоре. Помощник не станет упоминать их без повода.",
    example: "Например: меня зовут Анна, живу в Твери, езжу на велосипеде, не ем орехи" },
  instructions: { about: "Как обращаться, насколько подробно отвечать, где искать покупки. Просьба в самом сообщении важнее.",
    example: "Например: на ты, отвечай коротко, для покупок сначала смотри магазины моего города" },
};

/** The same two notes the model may offer to change with a card in the chat. */
export function ProfileTextsSettings() {
  const profile = useProfile();
  const navigation = useNavigation<any>();
  const { data, failed, refresh } = useLocalRead(loadProfileTexts);
  const [edits, setEdits] = useState<Partial<Record<ProfileTextKey, string>>>({});
  const [saving, setSaving] = useState<ProfileTextKey>();
  const [notice, setNotice] = useState<{ key: ProfileTextKey; text: string; alert?: boolean }>();
  const [asking, setAsking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const working = useRef(false);
  const dirty = Object.keys(edits).length > 0;
  usePreventRemove(!leaving && dirty, () => { if (!working.current) setAsking(true); });
  useEffect(() => { if (leaving) navigation.goBack(); }, [leaving, navigation]);

  async function save(item: ProfileText, value: string) {
    if (working.current || !profile) return;
    working.current = true; setSaving(item.key); setNotice(undefined);
    try {
      await saveProfileText(profile, item.id, item.version, value);
      setEdits(({ [item.key]: _saved, ...rest }) => rest);
      setNotice({ key: item.key, text: "Сохранено. Помощник получит этот текст со следующим сообщением." });
    } catch (error) {
      const stale = error instanceof Error && error.message === "stale_memory_version";
      setNotice({ key: item.key, alert: true, text: stale
        ? "Этот текст уже изменился в другом месте. Ваш вариант остался в поле. Если он верный, сохраните ещё раз." : memoryErrorMessage(error) });
    } finally { working.current = false; setSaving(undefined); refresh(); }
  }

  return <>
    <Card hero icon="user" title="Помощник помнит это всегда">
      <Copy>Эти два текста выбранная модель получает с каждым вашим сообщением, поэтому их не нужно повторять в новых диалогах. Пустой текст ничего не добавляет.</Copy>
      <Copy>Не пишите здесь пароли, номера документов и карт.</Copy>
    </Card>
    {failed ? <NebulaAction label="Повторить чтение" onPress={refresh} /> :
      !data ? <Copy>Читаю…</Copy> : data.map(item => <Editor key={item.key} item={item} value={edits[item.key]}
        saving={saving === item.key} busy={Boolean(saving)} notice={notice?.key === item.key ? notice : undefined}
        onOpen={() => navigation.navigate("MemoryNote", { entityId: item.id })}
        onChange={value => { setNotice(undefined); setEdits(({ [item.key]: _old, ...rest }) =>
          value === item.text ? rest : { ...rest, [item.key]: value }); }}
        onSave={value => void save(item, value)} />)}
    <NebulaConfirmSheet visible={asking} title="Выйти без сохранения?" message="Изменённый текст не сохранится."
      confirmLabel="Выйти" cancelLabel="Остаться" onCancel={() => setAsking(false)}
      onConfirm={() => { setAsking(false); setLeaving(true); }} />
  </>;
}

function Editor({ item, value, saving, busy, notice, onOpen, onChange, onSave }: {
  item: ProfileText; value?: string; saving: boolean; busy: boolean; notice?: { text: string; alert?: boolean };
  onOpen: () => void; onChange: (value: string) => void; onSave: (value: string) => void;
}) {
  const t = useTheme();
  const text = value ?? item.text;
  const used = cleanProfileText(text).length;
  const over = used > MAX_PROFILE_TEXT_CHARS;
  if (item.state === "closed" || item.state === "removed") return <Card title={item.title}>
    <Copy alert>{item.state === "closed" ? "Запись отмечена «Личная» или лежит в закрытом разделе. Помощник её не получает."
      : "Запись в архиве или корзине. Помощник её не получает."}</Copy>
    <NebulaAction label="Открыть запись" onPress={onOpen} />
  </Card>;
  return <Card title={item.title}>
    <Copy>{HINTS[item.key].about}</Copy>
    <TextInput accessibilityLabel={item.title} value={text} onChangeText={onChange} multiline editable={!busy}
      placeholder={HINTS[item.key].example} placeholderTextColor={t.muted} textAlignVertical="top"
      style={{ minHeight: 120, color: t.text, padding: nebulaSpacing.sm, backgroundColor: t.bg, borderRadius: nebulaRadii.field, ...nebulaTypography.body }} />
    <Text accessibilityLiveRegion={over ? "polite" : "none"} style={{ color: over ? t.err : t.muted, ...nebulaTypography.label }}>
      {used + " из " + MAX_PROFILE_TEXT_CHARS + " знаков" + (over ? ". Сократите текст, чтобы его сохранить." : "")}</Text>
    {item.state === "too_long" && value === undefined ? <Copy alert>Текст длиннее предела, поэтому помощник его не получает.</Copy> : null}
    {notice ? <Copy alert={notice.alert}>{notice.text}</Copy> : null}
    {value !== undefined ? <NebulaAction variant="primary" label={saving ? "Сохраняю…" : "Сохранить"}
      accessibilityLabel={"Сохранить «" + item.title + "»"} disabled={busy || over} onPress={() => onSave(text)} /> : null}
  </Card>;
}
