import React, { useState } from "react";
import Feather from "@expo/vector-icons/Feather";
import { BottomSheet } from "../BottomSheet";
import { Pressable, Text, View } from "react-native";
import type { useTheme } from "../../theme";
import { PROVIDER_PRESETS } from "../../direct-agent/settings";
import { KIND_NAMES, draftSectionName, type MemorySection } from "../../direct-agent/fact-tool";
import type { ChatDraft } from "../../direct-agent/conversations";
import { NebulaAction } from "../../design/nebula/components";
import { NebulaHomeArtwork } from "../../design/nebula/NebulaHomeArtwork";
import { nebulaSpacing, nebulaTouch, nebulaTypography } from "../../design/nebula/tokens";

/** Empty chat and first-run onboarding; navigation remains in HomeScreen. */
export function ChatEmptyState({
  ready, needsSetup, busy, orbPhase, artworkSize, t, onOpenConnections,
}: {
  ready: boolean;
  needsSetup: boolean;
  busy: boolean;
  orbPhase: React.ComponentProps<typeof NebulaHomeArtwork>["phase"];
  artworkSize: number;
  t: ReturnType<typeof useTheme>;
  onOpenConnections: (presetId?: string) => void;
}) {
  return ready && needsSetup ? <View style={{ flex: 1, justifyContent: "center", gap: 14, paddingVertical: 12 }}>
        <View style={{ alignItems: "center", gap: 10 }}><NebulaHomeArtwork size={136} phase={orbPhase} />
          <Text style={{ color: t.text, fontSize: 26, fontWeight: "800", textAlign: "center" }}>Подключите модель</Text>
          <Text style={{ color: t.muted, lineHeight: 21, textAlign: "center", maxWidth: 340 }}>PersAI работает с моделью, которую выбираете вы. Память и диалоги остаются на телефоне.</Text></View>
        <View style={{ backgroundColor: t.panel, borderWidth: 1, borderColor: t.line, borderRadius: 18, padding: 16, gap: 6 }}>
          {["1. Выберите сервис", "2. Вставьте ключ API", "3. Нажмите «Проверить связь» и сохраните", "4. Задайте первый вопрос"].map(step =>
            <Text key={step} style={{ color: t.text, lineHeight: 22 }}>{step}</Text>)}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {PROVIDER_PRESETS.slice(0, 4).map(p => <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={"Начать с " + p.name}
            style={{ flexBasis: "45%", flexGrow: 1, minHeight: 56, justifyContent: "center", backgroundColor: t.panel, borderWidth: 1, borderColor: t.accent, borderRadius: 16, padding: 12 }}
            onPress={() => onOpenConnections(p.id)}><Text style={{ color: t.accent, fontWeight: "700" }}>{p.name}</Text></Pressable>)}
        </View>
        <NebulaAction icon="settings" label="Другие варианты подключения"
          accessibilityLabel="Другие варианты, включая OpenAI и Anthropic"
          onPress={() => onOpenConnections()} />
      </View> : ready && !busy ? <View testID="nebula-home-empty-state"
        style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 12 }}>
        {artworkSize > 0 ? <NebulaHomeArtwork size={artworkSize} phase={orbPhase} /> : null}
        {artworkSize >= 200 ? <Text style={{ color: t.muted, textAlign: "center",
          marginTop: nebulaSpacing.md, ...nebulaTypography.label }}>
          {"«Запомни, ключи в синей коробке»\n«Где я оставил ключи?»"}
        </Text> : null}
      </View> : null;
}

/** Footer for pending memory drafts; selection and saving use the existing
 * authoritative confirmation methods injected by HomeScreen. */
export function ChatDraftFooter({
  drafts, sections, savingDraft, t, onSetDraftSection, onApprove, onDismiss,
}: {
  drafts?: ChatDraft[];
  sections: MemorySection[];
  savingDraft?: string;
  t: ReturnType<typeof useTheme>;
  onSetDraftSection: (draft: ChatDraft, section: string | null) => void;
  onApprove: (draft: ChatDraft) => void;
  onDismiss: (draft: ChatDraft) => void;
}) {
  const [choosingId, setChoosingId] = useState<string | null>(null);
  const choosing = drafts?.find(d => d.id === choosingId);
  const disabled = Boolean(savingDraft);
  const choose = (slug: string | null) => {
    if (!choosing || disabled) return;
    onSetDraftSection(choosing, slug);
    setChoosingId(null);
  };
  return <View style={{ gap: nebulaSpacing.sm }}>
    {drafts?.map(d => {
      const target = draftSectionName(d, sections);
      const creating = !d.section && d.newSection;
      return <View key={d.id} style={{ backgroundColor: t.panel, borderWidth: 1, borderColor: t.accent,
        borderRadius: 20, padding: nebulaSpacing.md, gap: nebulaSpacing.sm }}>
        <Text style={{ color: t.accent, fontWeight: "700" }}>Запомнить?</Text>
        {d.title && d.title !== d.body ? <Text selectable style={{ color: t.text, fontWeight: "700" }}>{d.title}</Text> : null}
        {d.body ? <Text selectable style={{ color: t.text }}>{d.body}</Text> : null}
        {d.kind || d.person || d.date ? <Text style={{ color: t.muted, ...nebulaTypography.label }}>
          {[d.kind ? KIND_NAMES[d.kind] : "", d.person, d.date].filter(Boolean).join(" · ")}
        </Text> : null}
        <Pressable accessibilityRole="button" disabled={disabled}
          accessibilityLabel={(creating ? "Новый раздел " : "Раздел ") + target}
          accessibilityHint="Изменить место сохранения" accessibilityState={{ disabled, expanded: choosingId === d.id }}
          onPress={() => setChoosingId(d.id)}
          style={{ minHeight: nebulaTouch.minimum, flexDirection: "row", alignItems: "center", gap: nebulaSpacing.sm }}>
          <Feather name={creating ? "folder-plus" : "folder"} size={16} color={t.muted} />
          <Text style={{ color: t.muted, flex: 1, ...nebulaTypography.label }}>
            {creating ? "Создать раздел «" + target + "»" : target}
          </Text>
          <Feather name="chevron-down" size={18} color={t.secondary} />
        </Pressable>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: nebulaSpacing.sm }}>
          <NebulaAction icon="check" label={savingDraft === d.id ? "Сохранение…" : "Сохранить"}
            variant="primary" disabled={disabled} onPress={() => onApprove(d)} />
          <NebulaAction icon="x" label="Отклонить" size="compact" disabled={disabled} onPress={() => onDismiss(d)} />
        </View>
      </View>;
    })}
    {choosing ? <BottomSheet visible title="Куда сохранить" onClose={() => setChoosingId(null)}>
      {sections.map(s => {
        const name = s.path || s.name;
        const selected = (choosing.section || (choosing.newSection ? "" : "notes")) === s.slug;
        return <Pressable key={s.slug} accessibilityRole="radio" accessibilityLabel={name}
          accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => choose(s.slug)}
          style={{ minHeight: nebulaTouch.minimum, flexDirection: "row", alignItems: "center", gap: nebulaSpacing.sm }}>
          <Feather name={selected ? "check-circle" : "circle"} size={18} color={selected ? t.accent : t.muted} />
          <Text style={{ color: selected ? t.accent : t.text, flex: 1 }}>{name}</Text>
        </Pressable>;
      })}
      {choosing.newSection ? <NebulaAction icon="folder-plus" label={"Новый раздел «" + choosing.newSection + "»"}
        disabled={disabled} onPress={() => choose(null)} /> : null}
    </BottomSheet> : null}
  </View>;
}
