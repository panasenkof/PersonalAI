import React from "react";
import Feather from "@expo/vector-icons/Feather";
import { Pressable, Text, View } from "react-native";
import type { HistorySource } from "../../direct-agent/conversations";
import type { PresentedChatRow } from "../../design/nebula/chatPresentation";
import type { DirectAgentSettings } from "../../direct-agent/settings";
import type { useTheme } from "../../theme";
import { MarkdownText } from "../Markdown";
import { NebulaAction } from "../../design/nebula/components";
import { IconAction } from "../IconAction";
import { ChatProposalCards } from "../ProposalCard";
import { ChatAttachmentList } from "../../media/ChatAttachmentList";
import { PhotoSearchResults } from "../../media/PhotoSearchResults";
import { ArticleReadSources } from "../ArticleReadSources";
import { contextChangeLabel } from "../../direct-agent/conversation-context";

/** A failed turn carries a raw transport tail after "Системное сообщение:".
 * The bubble shows only the human part; the full text stays in diagnostics. */
function errorHeadline(text: string) {
  return text.split(/Системное сообщение:/i)[0].trim();
}

/** One source line: domain first, path muted and truncated by numberOfLines. */
function sourceParts(url: string) {
  try {
    const parsed = new URL(url);
    const rest = (parsed.pathname === "/" ? "" : parsed.pathname) + (parsed.search ? "?" + parsed.search.slice(1, 40) : "");
    return { domain: parsed.hostname.replace(/^www\./, ""), rest };
  } catch {
    return { domain: url, rest: "" };
  }
}

/** One existing bubble; layout and all callbacks remain owned by HomeScreen. */
export function ChatRowView({
  receiptDisabled, translucent, item, t, profile, photoResultCount, ready, busy, canSend, settings, movingRowId,
  onSaveReply, onOpenNote, onRetryRequest, onPhotoAction, photoRecovery,
  onConfirmProposal, onDismissProposal, onUndoProposal, onContinueArticles, onOpenSource, onOpenHistory,
}: {
  receiptDisabled?:boolean;
  translucent?: boolean;
  item: PresentedChatRow;
  t: ReturnType<typeof useTheme>;
  profile: string;
  photoResultCount: number;
  ready: boolean;
  busy: boolean;
  canSend: boolean;
  settings: DirectAgentSettings | null;
  movingRowId?: string;
  onSaveReply: (rowId: string) => void;
  onOpenNote: (noteId: string, photoAttachmentId?: string, eventSource?:import("../../local-memory/types").NoteSource) => void;
  onRetryRequest?: () => void;
  photoRecovery?: "model"|"import"|"prepare"|"retry"|"missing"|"checking";
  onPhotoAction: (action: NonNullable<PresentedChatRow["photoAction"]>) => void;
  onConfirmProposal: (rowId: string, target:object, selectedInboxIds?:readonly string[]) => void;
  onDismissProposal: (rowId: string, target:object) => void;
  onUndoProposal: (rowId: string, target:object) => void;
  onContinueArticles: (rowId: string) => void;
  onOpenSource: (url: string) => void;
  onOpenHistory: (source:HistorySource) => void;
}) {
  const [expanded,setExpanded]=React.useState(false);
  const history=(item.historySources ?? []).flatMap((source,i)=>
    !item.historyCitations || item.historyCitations.includes(i+1) ? [{source,index:i+1}] : []);
  const links=(item.memory || []).filter(m=>!m.photo && (m.event || m.segment || !item.articleReadReport?.entries.some(e=>e.id===m.id)));
  const saved = item.role === "info" && !item.error && item.memory?.length === 1 ? item.memory[0] : undefined;
  if (saved) return <Pressable disabled={receiptDisabled} accessibilityState={{disabled:receiptDisabled}}
    accessibilityRole={receiptDisabled?"text":"link"} accessibilityLabel={receiptDisabled?item.text+" "+saved.title:"Открыть запись " + saved.title}
    accessibilityLiveRegion="polite" accessibilityHint={item.text} onPress={() => onOpenNote(saved.id)}
    style={{ flexDirection:"row", minHeight:48, alignItems:"center", paddingHorizontal:14, paddingVertical:10,
      gap:10, borderRadius:18, backgroundColor:t.panel }}>
    <Feather name="check-circle" size={20} color={t.ok} />
    <View style={{flex:1,gap:3}}>
      <Text style={{color:t.muted,fontSize:13}}>{item.text}</Text>
      <Text style={{color:t.accent,fontSize:16}}>{saved.title}</Text>
    </View>
    <Feather name="chevron-right" size={18} color={t.secondary} />
  </Pressable>;
  const reply = item.role === "assistant" ? <MarkdownText tables={!item.streaming} text={item.text} style={{color:t.text, lineHeight:23}}
    articleReadReport={item.articleReadReport} onArticleSourcePress={(id,source) => onOpenNote(id,undefined,source)} /> : null;
  // Home uses six-digit theme tokens. Only the bubble is translucent, never its text.
  const backgroundColor = item.role === "user" ? t.userBubble + (translucent ? "CF" : "")
    : item.role === "info" ? t.soft : t.panel + (translucent ? "BD" : "");
  return <View testID={"chat-message-" + item.role} accessibilityLiveRegion={item.streaming ? "polite" : undefined} style={{ alignSelf: item.role === "user" ? "flex-end" : "stretch", backgroundColor,
        borderWidth: item.role === "assistant" ? 1 : 0, borderColor: t.line, borderRadius: 20, padding: 15, gap: 10 }}>
        {item.role === "assistant" && item.memoryProposal ? reply :
          item.role === "assistant" ? <Pressable
          accessible={!item.text.includes("|")}
          disabled={Boolean(item.streaming)}
          delayLongPress={430}
          accessibilityRole="button"
          accessibilityLabel="Ответ ИИ. Долгое нажатие: сохранить в заметки"
          accessibilityHint="Долгое нажатие открывает черновик заметки без отправки в сеть"
          accessibilityActions={[{ name: "longpress", label: "Сохранить ответ в заметки" }]}
          onAccessibilityAction={event => {
            if(event.nativeEvent.actionName === "longpress" && !item.streaming)
              onSaveReply(item.id);
          }}
          onLongPress={() => {if(!item.streaming)onSaveReply(item.id);}}>
          {reply}
        </Pressable> :
        (item.role === "info" && item.error ? <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
            <Feather name="alert-triangle" size={16} color={t.err} style={{ marginTop: 2 }} />
            <Text selectable accessibilityRole="alert" style={{ flex: 1, color: t.err, lineHeight: 21 }}>{errorHeadline(item.text)}</Text>
          </View>
          {ready && !busy && settings && onRetryRequest ? <View style={{ alignSelf: "flex-start" }}>
            <NebulaAction icon="refresh-cw" label="Повторить" size="compact" accessibilityLabel="Повторить последний запрос"
              onPress={onRetryRequest} />
          </View> : null}
        </View> :
          item.role === "user" && !item.text && (item.attachments?.length || item.photoCount) ? null :
          <Text selectable style={{ color: item.role === "user" ? t.userText : item.role === "info" ? t.muted : t.text, lineHeight: 23 }}>{item.text}</Text>)}
        {item.role === "assistant" && !item.streaming && item.contextChange ? <Text
          testID="chat-context-change" accessibilityRole="text"
          style={{color:t.secondary,fontSize:12,lineHeight:18}}>{contextChangeLabel(item.contextChange)}</Text> : null}
        {item.role === "assistant" && !item.streaming && !item.memoryProposal && item.text.trim() ? <View style={{ alignSelf: "flex-end", borderWidth: 1, borderColor: t.line, backgroundColor: t.soft, borderRadius: 15 }}>
          <IconAction compact explainOnTap={false} icon="bookmark" label="Сохранить ответ"
            accessibilityLabel="Сохранить ответ в заметки" hint="Открыть черновик заметки без нового запроса ИИ"
            onPress={() => onSaveReply(item.id)} />
        </View> : null}
        {item.role === "user" && item.photoCount ?
          <Text style={{color:t.userText,lineHeight:22}}>Фото в сообщении: {item.photoCount}</Text> : null}
        {photoRecovery==="missing" ? <Text style={{color:t.muted}}>Фото больше недоступно. Прикрепите его заново.</Text>
          : photoRecovery==="checking" ? <Text style={{color:t.muted}}>Проверяю готовность поиска…</Text>
          : photoRecovery==="retry" ? <NebulaAction icon="refresh-cw" label="Повторить поиск по фото" size="compact"
              disabled={busy || !canSend || !onRetryRequest} onPress={()=>onRetryRequest?.()} />
          : photoRecovery ? <NebulaAction icon={photoRecovery==="import" ? "plus-circle" : "settings"}
              label={photoRecovery==="model" ? "Выбрать модель" : photoRecovery==="import" ? "Добавить фото в память" : "Подготовить фото"}
              onPress={()=>onPhotoAction(photoRecovery)}/> : null}
        {item.role === "assistant" && !item.streaming ?
          <ChatProposalCards row={item}
            busy={busy || Boolean(movingRowId)}
            working={movingRowId === item.id}
            onConfirm={(target,ids) => onConfirmProposal(item.id,target,ids)}
            onDismiss={target => onDismissProposal(item.id,target)}
            onUndo={target => onUndoProposal(item.id,target)}
            onOpenNote={id => onOpenNote(id)} /> : null}
        {item.attachments?.length ? <ChatAttachmentList files={item.attachments}/> : null}
        {item.memory && (links.length || item.memory.some(m=>m.photo)) ?
          <View style={{ gap: 4 }}>{item.role === "assistant" ? <Text style={{ color: t.muted, fontSize: 12 }}>Из памяти</Text> : null}
          {item.memory.some(m => m.photo) ? <PhotoSearchResults key={item.id} profile={profile} results={item.memory.filter(m=>m.photo)} limit={photoResultCount}
            onOpen={(result, original) => onOpenNote(result.id, original ? result.photoAttachmentId : undefined)} /> : null}
          {(expanded ? links : links.slice(0,2)).map((m,index) => <Pressable key={JSON.stringify([m.id,m.version,m.event?.id,m.segment?.segmentId,m.range?.startChar,m.range?.endChar])} accessibilityRole="link" accessibilityLabel={m.segment?"Открыть фрагмент вложения "+(index+1):"Открыть запись " + m.title}
              accessibilityHint="Открыть источник и проверить или исправить текст"
              onPress={() => onOpenNote(m.id,undefined,m.version ? {id:m.id,version:m.version,...(m.event ? {event:m.event}:m.range ? {range:m.range,...(m.segment?{segment:m.segment}:{})}:{})} : undefined)} style={{minHeight:48,alignItems:"center",flexDirection:"row",gap:8}}>
              <Text style={{color:t.accent,flex:1}}>{m.segment?"Фрагмент вложения "+(index+1):m.title}</Text>
              <Feather name="chevron-right" size={18} color={t.secondary} />
            </Pressable>)}
          {links.length>2 ? <NebulaAction icon={expanded?"chevron-up":"chevron-down"}
            label={expanded?"Свернуть источники":"Ещё источники ("+(links.length-2)+")"}
            onPress={()=>setExpanded(value=>!value)} /> : null}
          </View> : null}
        {item.role === "assistant" && item.articlePage ?
          <Text style={{color:t.muted,fontSize:13,lineHeight:19}}>
            {item.articlePage.topic || "ИИ"} · {item.articlePage.dateMode==="published"?"опубликовано":"сохранено"} {item.articlePage.startLocal} — {item.articlePage.endLocal}
          </Text> : null}
        {item.role === "assistant" && !item.streaming && item.articleReadReport ?
          <ArticleReadSources report={item.articleReadReport} answerText={item.text}
            onOpen={(id,version)=>onOpenNote(id,undefined,{id,version})} /> : null}
        {item.role === "assistant" && !item.streaming && item.articlePage?.nextCursor ?
          <View style={{ alignSelf: "flex-start" }}>
            <NebulaAction icon="chevron-down" label="Показать ещё" size="compact"
              accessibilityLabel="Показать следующую страницу сохранённых материалов"
              disabled={busy || !canSend} onPress={() => onContinueArticles(item.id)} />
          </View> : null}
        {item.role==="assistant" && history.length ?
          <View style={{gap:2}}>
            <Text style={{color:t.muted,fontSize:12}}>Из прошлых бесед</Text>
            {history.map(({source,index})=>{
              const label=(source.role==="user" ? "Ваше сообщение" : "Ответ помощника") + " · " + index;
              return <Pressable key={source.version} accessibilityRole="link" accessibilityLabel={"Открыть источник. "+label}
                accessibilityHint="Прочитать исходную реплику, оставаясь в текущем чате"
                onPress={()=>onOpenHistory(source)} style={{minHeight:48,alignItems:"center",flexDirection:"row",gap:8}}>
                <Text style={{color:t.accent,flex:1}}>{label}</Text>
                <Feather name="chevron-right" size={18} color={t.secondary} />
              </Pressable>;
            })}
          </View> : null}
        {item.sources?.length ? <View style={{ gap: 2 }}><Text style={{ color: t.muted, fontSize: 12 }}>Источники</Text>{item.sources.map(url => {
          const part = sourceParts(url);
          return <Pressable key={url} accessibilityRole="link" accessibilityLabel={"Открыть источник " + part.domain}
            onPress={() => onOpenSource(url)}
            style={{ minHeight: 48, justifyContent: "center" }}>
            <Text numberOfLines={1} style={{ color: t.accent }}>{part.domain}<Text style={{ color: t.muted }}>{part.rest}</Text></Text>
          </Pressable>;
        })}</View> : null}
      </View>;
}
