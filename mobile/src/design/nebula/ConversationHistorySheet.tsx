import Feather from "@expo/vector-icons/Feather";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { LiveConversation } from "../../direct-agent/chat-store";
import { BottomSheet } from "../../components/BottomSheet";
import { useTheme } from "../../theme";
import { nebulaSpacing, nebulaTouch } from "./tokens";
import { findHistoryMessageMatch, indexConversationHistory, searchConversationHistory } from "./conversationHistory";
import { NebulaAction } from "./components";

const PAGE_SIZE = 30;

/** U1 history surface. The active chat, drafts and running agent stay in ChatStore. */
export function ConversationHistorySheet({
  visible, conversations, activeId, onClose, onSelect, onDelete, onNewChat, newChatEnabled=true, onSummary, onToggleHistory,
}: {
  visible: boolean;
  conversations: readonly LiveConversation[];
  activeId?: string | null;
  onClose: () => void;
  onSelect: (conversation: LiveConversation, rowId?: string) => void;
  onDelete: (conversation: LiveConversation) => void;
  newChatEnabled?: boolean;
  onNewChat: () => void;
  onToggleHistory?: (conversation: LiveConversation) => void;
  onSummary?: (conversation: LiveConversation) => void;
}) {
  const t = useTheme();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  useEffect(() => {
    if (!visible) { setQuery(""); setLimit(PAGE_SIZE); }
  }, [visible]);
  // Build once for a given snapshot, rather than concatenate each message
  // for each character typed. Nothing is indexed outside this visible panel.
  const index = useMemo(() => visible ? indexConversationHistory(conversations) : [], [visible, conversations]);
  const results = useMemo(() => searchConversationHistory(index, query), [index, query]);
  const shown = results.slice(0, limit);
  const searching = Boolean(query.trim());
  const changeQuery = (value: string) => { setQuery(value); setLimit(PAGE_SIZE); };

  return <BottomSheet visible={visible} title="Мои диалоги" onClose={onClose}>
    {!searching ? <Text style={{ color: t.muted, lineHeight: 20 }}>Выберите разговор или найдите нужное сообщение. История хранится на устройстве.</Text> : null}
    <View style={{ flexDirection: "row", alignItems: "center", borderColor: t.line, borderWidth: 1, borderRadius: 16, backgroundColor: t.soft }}>
      <TextInput testID="chat-history-search" accessibilityLabel="Поиск диалогов"
        value={query} onChangeText={changeQuery} autoCorrect={false} returnKeyType="search"
        placeholder="Найти диалог или сообщение" placeholderTextColor={t.muted}
        style={{ flex: 1, minWidth: 0, minHeight: nebulaTouch.minimum, paddingHorizontal: nebulaSpacing.md, color: t.text, fontSize: 16 }} />
      {query.length > 0 ? <Pressable accessibilityRole="button" accessibilityLabel="Очистить поиск диалогов"
        onPress={() => changeQuery("")} style={{ minWidth: nebulaTouch.minimum, minHeight: nebulaTouch.minimum, justifyContent: "center", alignItems: "center" }}>
        <Feather name="x" size={20} color={t.muted} />
      </Pressable> : null}
    </View>
    <Text testID="chat-history-count" accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: 13 }}>
      {searching ? `Найдено диалогов: ${results.length}` : `Диалогов: ${results.length}`}
    </Text>
    {!results.length ? <View testID="chat-history-empty" style={{ paddingVertical: nebulaSpacing.lg, gap: nebulaSpacing.xs }}>
      <Text style={{ color: t.text, fontSize: 16, fontWeight: "700" }}>
        {searching ? "Ничего не найдено" : "Здесь пока нет диалогов"}
      </Text>
      <Text style={{ color: t.muted, lineHeight: 21 }}>
        {searching ? "Проверьте запрос или попробуйте другие слова." : "Начните разговор на главной — он появится в истории."}
      </Text>
    </View> : null}
    {shown.map(({ conversation: c, preview }) => {
      const selected = c.id === activeId;
      const cannotDelete = c.busy || Boolean(c.savingDraft) || Boolean(c.deleting);
      const target = searching ? findHistoryMessageMatch(c, query) : null;
      const date = Date.parse(c.updatedAt);
      const dateText = Number.isFinite(date) ? new Date(date).toLocaleDateString() : "";
      return <View key={c.id}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: nebulaSpacing.xs }}>
        <Pressable testID={`chat-history-item-${c.id}`} accessibilityRole="button"
          accessibilityLabel={"Открыть диалог " + c.title}
          accessibilityHint={target ? "Перейти к найденному сообщению" : undefined}
          accessibilityState={{ selected }} onPress={() => target ? onSelect(c, target.rowId) : onSelect(c)}
          style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 72, borderWidth: 1,
            borderColor: selected ? t.accent : t.line, borderRadius: 16,
            backgroundColor: pressed ? t.soft : t.panel, padding: nebulaSpacing.sm, gap: 4 })}>
          <Text numberOfLines={2} style={{ color: t.text, fontSize: 15, fontWeight: "700" }}>{c.title}</Text>
          {c.context ? <Text numberOfLines={1} style={{color:t.secondary,fontSize:12}}>Тема: {c.context.topic}</Text> : null}
          <Text numberOfLines={2} style={{ color: t.muted, fontSize: 13, lineHeight: 18 }}>
            {target ? "Совпадение: " + (target.excerpt || "Смена темы") : preview}
          </Text>
          <Text style={{ color: c.busy ? t.accent : t.muted, fontSize: 12 }}>{c.busy ? "Готовлю ответ…" : dateText}</Text>
        </Pressable>
        {onSummary ? <Pressable testID={"chat-history-summary-"+c.id} accessibilityRole="button"
          accessibilityLabel={"Сохранить итог диалога " + c.title}
          accessibilityState={{disabled:c.busy || Boolean(c.deleting)}}
          disabled={c.busy || Boolean(c.deleting)}
          onPress={()=>onSummary(c)}
          style={{minHeight:nebulaTouch.minimum,minWidth:nebulaTouch.minimum,alignItems:"center",justifyContent:"center",
            borderWidth:1,borderColor:t.secondary,borderRadius:12,backgroundColor:t.panel}}>
          <Feather name="file-text" size={19} color={t.accent}/>
        </Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={"Удалить диалог " + c.title}
          accessibilityState={{ disabled: cannotDelete }} disabled={cannotDelete}
          onPress={() => onDelete(c)}
          style={{ minHeight: nebulaTouch.minimum, minWidth: nebulaTouch.minimum,
            justifyContent: "center", alignItems: "center", opacity: cannotDelete ? 0.45 : 1,
            borderWidth:1,borderColor:t.secondary,borderRadius:12,backgroundColor:t.panel }}>
          <Feather name="trash-2" size={19} color={t.err} />
        </Pressable>
        </View>
        {onToggleHistory ? <Pressable accessibilityRole="checkbox" testID={"chat-history-exclude-"+c.id}
          accessibilityLabel={"Исключить из ответов в других чатах — "+c.title}
          aria-checked={Boolean(c.excludeFromHistory)} accessibilityState={{checked:Boolean(c.excludeFromHistory),disabled:cannotDelete}} disabled={cannotDelete}
          onPress={()=>onToggleHistory(c)}
          style={{minHeight:nebulaTouch.minimum,flexDirection:"row",alignItems:"center",gap:8,opacity:cannotDelete?0.5:1}}>
          <Feather name={c.excludeFromHistory ? "check-square" : "square"} size={20} color={t.accent}/>
          <Text style={{color:t.secondary,flex:1}}>Исключить из ответов в других чатах</Text>
        </Pressable> : null}
      </View>;
    })}
    {shown.length < results.length ? <View style={{ alignItems: "flex-start" }}>
      <NebulaAction testID="chat-history-more" size="compact" icon="chevron-down"
        label={`Показать ещё · ${shown.length} из ${results.length}`}
        accessibilityLabel="Показать ещё диалоги"
        onPress={() => setLimit(previous => previous + PAGE_SIZE)} />
    </View> : null}
    <NebulaAction icon="plus" label="Новый диалог"
      accessibilityLabel="Создать новый диалог" disabled={!newChatEnabled} onPress={onNewChat} />
  </BottomSheet>;
}
