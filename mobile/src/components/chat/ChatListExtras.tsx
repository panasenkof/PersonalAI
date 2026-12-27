import React, { useState } from "react";
import Feather from "@expo/vector-icons/Feather";
import { Pressable, Text, TextInput, View } from "react-native";
import type { useTheme } from "../../theme";

import { MAX_NOTE_BODY_CHARS, validDate } from "../../direct-agent/fact-tool";
import { ChatAttachmentList } from "../../media/ChatAttachmentList";
import type { ChatAttachment } from "../../direct-agent/chat-attachments";
import type { ChatDraft, DraftField } from "../../direct-agent/conversations";
import { PrivateSwitch } from "../PrivateSwitch";
import { NebulaAction } from "../../design/nebula/components";
import { NebulaHomeArtwork } from "../../design/nebula/NebulaHomeArtwork";
import { nebulaSpacing, nebulaTouch } from "../../design/nebula/tokens";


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

  if (!ready || busy) return null;
  if (!needsSetup) return <View testID="nebula-home-empty-state"
    style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 12 }}>
    {artworkSize > 0 ? <NebulaHomeArtwork size={artworkSize} phase={orbPhase} backdrop={t.bg} /> : null}
  </View>;

  return <View style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", gap: nebulaSpacing.sm }}>
    <NebulaAction variant="primary" icon="message-circle" label="Подключить модель" onPress={()=>onOpenConnections()} />
    <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21, textAlign: "center", maxWidth: 315 }}>
      Без модели можно добавлять и искать записи в настройках.
    </Text>

  </View>;
}

type DraftActions = {
  savingDraft?: string;
  draftError?: {id: string; message: string};
  t: ReturnType<typeof useTheme>;
  photosFor: (draftId:string) => ChatAttachment[];
  originals?: (draft:ChatDraft)=>{id:string;name:string}[];
  onApprove: (draft: ChatDraft, includeOriginals?:boolean, documentIds?:string[]) => void;
  onPrivate: (id: string, value: boolean) => void;
  onDismiss: (draft: ChatDraft) => void;
  onChange: (id: string, field: DraftField, value: string) => void;
  onEdit?: (id: string) => void;
};

function DraftCard({ draft, savingDraft, draftError, t, photosFor, originals, onApprove, onPrivate, onDismiss, onChange, onEdit }: DraftActions & {draft: ChatDraft}) {
  const field = { color: t.text, fontSize: 16, minHeight: nebulaTouch.minimum, padding: 12,
    backgroundColor: t.soft, borderRadius: 12 };
  const disabled = Boolean(savingDraft);
  const invalidDate = Boolean(draft.date && !validDate(draft.date));
  const review = Boolean(draft.reviewDate || draft.reviewPerson);
  const photos = draft.photos;
  const available = photos ? photosFor(draft.id) : [];
  const missing = photos && available.length !== photos.count;
  const files=draft.textSource ? originals?.(draft) || [] : [];
  const [unchecked,setUnchecked]=useState<string[]>([]);
  const selected=files.filter(f=>!unchecked.includes(f.id));
  // Only a draft restored from an old chat can carry a destination.
  const protectedSection = draft.section === "documents" || Boolean(draft.newSection && !draft.section);
  const originalsLabel = photos && selected.length ? "Сохранить с файлами" : photos ? "Сохранить с фото" : selected.length > 1 ? "Сохранить с файлами" : "Сохранить с файлом";
  const details = <>
    {files.map(({id,name})=>{
      const chosen=!unchecked.includes(id);
      return <Pressable key={id} accessibilityRole="checkbox" accessibilityLabel={"Сохранить файл "+name}
        accessibilityState={{checked:chosen}} disabled={disabled}
        style={{minHeight:48,justifyContent:"center"}}
        onPress={()=>setUnchecked(prev=>chosen?[...prev,id]:prev.filter(key=>key!==id))}>
        <Text style={{color:t.text,fontSize:16}}>{chosen ? "☑ " : "□ "}{name}</Text>
      </Pressable>;
    })}
    {draft.textSource && !files.length ? <Text style={{color:t.muted}}>Сохранится только текст. Чтобы сохранить и файл, прикрепите его к сообщению заново.</Text> : null}
    {photos ? <>
      {missing ? <Text accessibilityRole="alert" style={{color:t.err}}>
        Фото недоступно. Чтобы сохранить с фото, прикрепите его заново.
      </Text> : <>
        <ChatAttachmentList files={available}/>
        <Text style={{color:t.muted}}>{[
          photos.originals ? "Оригиналов с камеры — "+photos.originals : "",
          photos.count>photos.originals ? "Копий из чата — "+(photos.count-photos.originals) : "",
        ].filter(Boolean).join(" · ")}</Text>
      </>}
    </> : null}
    {(photos || selected.length) && (draft.person || draft.date) ?
      <Text style={{color:t.muted}}>С файлами получится одна заметка. Имя и дата войдут в текст без отдельных связей.</Text> : null}
    {invalidDate ? <Text accessibilityRole="alert" style={{color:t.err}}>Укажите существующую дату в формате ГГГГ-ММ-ДД или очистите поле.</Text> : null}
    {review ? <Text style={{color:t.accent}}>Текст изменился. Проверьте {draft.reviewDate && draft.reviewPerson ? "дату и имя" : draft.reviewDate ? "дату" : "имя"} в редакторе.</Text> : null}
    {onEdit && (draft.person || draft.date) ? <Text style={{ color: t.muted, fontSize: 13 }}>{[
      draft.person && (photos ? "Имя в тексте: " : draft.kind === "person" ? "Имя: " : "Связать с записью о человеке: ") + draft.person,
      draft.date && (invalidDate ? draft.date : new Date(draft.date + "T00:00:00").toLocaleDateString()),
    ].filter(Boolean).join(" · ")}</Text> : null}
    <PrivateSwitch value={Boolean(draft.private) || protectedSection} disabled={disabled || protectedSection}
      onChange={value=>onPrivate(draft.id,value)} />
  </>;
  const cannotSave=disabled || review || invalidDate || !(draft.title.trim() || draft.body.trim());
  const save = savingDraft===draft.id ? <NebulaAction disabled label="Сохранение…" onPress={()=>{}} /> :
    photos || selected.length ? <>
      <NebulaAction variant="primary" icon={photos ? "image" : "file-text"} label={originalsLabel}
        disabled={cannotSave || Boolean(missing)} onPress={()=>onApprove(draft,true,selected.map(f=>f.id))} />
      <NebulaAction label="Только текст" accessibilityLabel="Сохранить только текст без файлов"
        disabled={cannotSave} onPress={()=>onApprove(draft,false)} />
    </> : <NebulaAction variant="primary" label={draft.textSource?"Сохранить текст":"Сохранить"} disabled={cannotSave} onPress={()=>onApprove(draft)} />;
  return <View testID="chat-draft-card" style={onEdit ? { backgroundColor: t.panel, borderWidth: 1, borderColor: t.accent,
    borderRadius: 20, paddingHorizontal: nebulaSpacing.sm, paddingBottom: nebulaSpacing.sm, gap: 6 } : { gap: nebulaSpacing.sm }}>
    {onEdit ? <>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={{ flex: 1, color: t.accent, fontWeight: "700", fontSize: 16 }}>Новая запись</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Изменить запись перед сохранением" disabled={disabled}
          onPress={() => onEdit(draft.id)} style={{ minHeight: 48, minWidth: 48, alignItems: "center", justifyContent: "center" }}>
          <Feather name="edit-2" size={18} color={t.accent} />
        </Pressable>
      </View>
      {draft.title ? <Text selectable style={{ color: t.text, fontSize: 16, fontWeight: "700" }}>{draft.title}</Text> : null}
      {draft.body ? <Text selectable style={{ color: t.text, fontSize: 16, lineHeight: 22 }}>{draft.body}</Text> : null}
    </> : <>
      <TextInput accessibilityLabel="Заголовок черновика" value={draft.title} placeholder="Заголовок"
        editable={!disabled} placeholderTextColor={t.muted} maxLength={160} style={field} onChangeText={v => onChange(draft.id, "title", v)} />
      <TextInput accessibilityLabel="Текст черновика" value={draft.body} placeholder="Текст"
        editable={!disabled} placeholderTextColor={t.muted} multiline maxLength={MAX_NOTE_BODY_CHARS} textAlignVertical="top"
        style={{ ...field, minHeight: 112, maxHeight: 264 }} onChangeText={v => onChange(draft.id, "body", v)} />
      <Text style={{color:t.text}}>Дата события</Text>
      <TextInput accessibilityLabel="Дата события" value={draft.date ?? ""} placeholder="ГГГГ-ММ-ДД"
        editable={!disabled} maxLength={10} placeholderTextColor={t.muted} style={field}
        onChangeText={v => onChange(draft.id, "date", v)} />
      {draft.reviewDate && !invalidDate ? <NebulaAction label="Оставить дату" disabled={disabled}
        onPress={() => onChange(draft.id, "date", draft.date ?? "")} /> : null}
      <Text style={{color:t.text}}>{photos ? "Имя в тексте" : draft.kind === "person" ? "Другое имя" : "С кем связать запись"}</Text>
      <TextInput accessibilityLabel="Имя человека" value={draft.person ?? ""} placeholder="Необязательно"
        editable={!disabled} maxLength={80} placeholderTextColor={t.muted} style={field}
        onChangeText={v => onChange(draft.id, "person", v)} />
      {draft.reviewPerson ? <NebulaAction label="Оставить имя" disabled={disabled}
        onPress={() => onChange(draft.id, "person", draft.person ?? "")} /> : null}
      {draft.person ? <NebulaAction label={draft.kind === "person" ? "Убрать другое имя" : "Убрать связь"} disabled={disabled}
        onPress={() => onChange(draft.id, "person", "")} /> : null}
    </>}
    {details}
    {draftError?.id === draft.id ? <Text accessibilityRole="alert" style={{ color: t.err }}>{draftError.message}</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: nebulaSpacing.xs }}>
      {save}
      <NebulaAction label="Отмена" accessibilityLabel="Отменить сохранение" disabled={disabled} onPress={() => onDismiss(draft)} />
    </View>
  </View>;
}

export function ChatDraftFooter({ drafts, ...actions }: DraftActions & {drafts?: ChatDraft[]}) {
  if (!drafts?.length) return null;
  return <View style={{ gap: nebulaSpacing.sm }}>
    {drafts.map(d => <DraftCard key={d.id} draft={d} {...actions} />)}
  </View>;
}
