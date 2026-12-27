import React from "react";
import { Image, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { attachmentLabel, type ChatAttachment } from "../direct-agent/chat-attachments";
import { useTheme } from "../theme";
import { nebulaRadii, nebulaSpacing } from "../design/nebula/tokens";
import { BottomSheet } from "../components/BottomSheet";
import { NebulaAction } from "../design/nebula/components";

/** Bound the horizontal rail to its tallest real card, including multiline
 * accessible action labels. This prevents Android from stretching the ScrollView
 * to the viewport while keeping the remove button visible at large font sizes.
 * No photo-sized empty slot is reserved for a text-only attachment. */
export function chatAttachmentRailHeight(
  files: readonly ChatAttachment[],
  removable: boolean,
  fontScale = 1,
): number {
  if (!files.length) return 0;
  const scale = Number.isFinite(fontScale) ? Math.max(1, fontScale) : 1;
  const titleHeight = Math.ceil(18 * scale);
  // Compact visual actions are ~24dp at normal font size, but a scaled label
  // may wrap inside a 160dp rail card. Reserve its actual larger footprint.
  const actionHeight = scale > 1.6
    ? Math.ceil(36 * scale)
    : Math.max(24, Math.ceil(24 * scale));
  const descriptionHeight = Math.ceil(38 * scale);
  return Math.max(...files.map(file => {
    const image = file.kind === "image";
    const description = file.kind === "text" &&
      (file.name.startsWith("Текст PDF: ") || file.name.startsWith("Транскрипт аудио: "));
    const actions = Number(removable);
    const children = 1 + Number(image) + Number(description) + actions;
    return 2 * nebulaSpacing.xs + (children - 1) * nebulaSpacing.xs
      + (!image && removable ? Math.max(48,titleHeight) : titleHeight) + (image ? 114 : 0) + (description ? descriptionHeight : 0)
      + actions * actionHeight + 4; // Small native font/layout rounding allowance
  }));
}

/** Chat attachments must have a bounded height. Horizontal ScrollView without
 * an explicit height can stretch to the FlatList viewport on Android and leave
 * huge empty coloured rectangles as the user scrolls.
 */
export function ChatAttachmentList({files, folderFor, onRemove, onPreview, disabled=false}: {
  folderFor?:(id:string)=>string|undefined;
  files: ChatAttachment[]; onRemove?: (id:string)=>void;
  onPreview?: (id:string)=>void; disabled?:boolean;
}) {
  const t=useTheme();
  const { fontScale } = useWindowDimensions();
  if (!files.length) return null;
  const interactive=Boolean(onRemove || onPreview);
  const height=chatAttachmentRailHeight(files,Boolean(onRemove),fontScale);
  return <ScrollView horizontal
    style={{height,flexGrow:0,flexShrink:0,alignSelf:"flex-start",maxWidth:"100%"}}
    contentContainerStyle={{gap:nebulaSpacing.sm,alignItems:"flex-start"}}
    accessibilityLabel="Вложения сообщения" showsHorizontalScrollIndicator={files.length>1}>
    {files.map((file,index) => {
      const name=attachmentLabel(files,index);
      const folder=name!==file.name ? folderFor?.(file.id) : undefined;
      const label=folder ? name+" · "+folder : name;
      return <View key={file.id}
      style={{width:160,padding:nebulaSpacing.xs,borderRadius:nebulaRadii.field,
        backgroundColor:t.soft,gap:nebulaSpacing.xs}}>
      <Pressable accessible={Boolean(onPreview)} accessibilityRole={onPreview ? "button" : undefined}
        disabled={disabled || !onPreview} onPress={()=>onPreview?.(file.id)}
        accessibilityLabel={onPreview ? "Открыть "+label : undefined}
        style={{minHeight:onPreview?48:undefined,justifyContent:"center",gap:nebulaSpacing.xs,
          borderRadius:nebulaRadii.field,overflow:"hidden"}}>
        {file.kind === "image" ? <Image source={{uri:`data:${file.mime};base64,${file.data}`}}
          accessibilityLabel={"Изображение "+label}
          style={{width:"100%",height:110,backgroundColor:t.panel}}
          resizeMode="contain"/> : null}
        <Text numberOfLines={1} ellipsizeMode="middle" style={{color:t.text,fontSize:12}}>
          {!interactive && file.kind==="image" ? `Фотография ${index+1}` : label}
        </Text>
      </Pressable>
      {file.kind === "text" && file.name.startsWith("Текст PDF: ") ? <Text style={{color:t.muted,fontSize:12,lineHeight:17}}>
        Только текст PDF · оригинал не отправится
      </Text> : null}
      {file.kind === "text" && file.name.startsWith("Транскрипт аудио: ") ? <Text style={{color:t.muted,fontSize:12,lineHeight:17}}>
        Текст речи · само аудио модель не получит
      </Text> : null}
      {onRemove ? <NebulaAction icon="x" label="Убрать" size="compact"
        accessibilityLabel={"Убрать вложение "+label} disabled={disabled}
        onPress={()=>onRemove(file.id)} /> : null}
    </View>;})}
  </ScrollView>;
}

export function ChatAttachmentPreview({file,onClose}:{file?:ChatAttachment;onClose:()=>void}) {
  const t = useTheme();
  const {height} = useWindowDimensions();
  if (!file) return null;
  return <BottomSheet visible title="Вложение" onClose={onClose}>
    <Text numberOfLines={2} ellipsizeMode="middle" style={{color:t.muted}}>{file.name}</Text>
    {file.kind==="image" ? <Image source={{uri:`data:${file.mime};base64,${file.data}`}}
      style={{width:"100%",height:height*0.58}} resizeMode="contain" accessibilityLabel="Просмотр фотографии"/> :
      <Text selectable style={{color:t.text,fontSize:16,lineHeight:24}}>{file.data}</Text>}
  </BottomSheet>;
}
