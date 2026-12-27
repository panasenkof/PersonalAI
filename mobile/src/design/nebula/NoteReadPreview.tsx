import React, { useState } from "react";
import { Text, View } from "react-native";
import { BottomSheet } from "../../components/BottomSheet";
import { MarkdownText } from "../../components/Markdown";
import { useTheme } from "../../theme";
import { NebulaAction } from "./components";
import { noteReadExcerpt } from "./noteReadExcerpt";
import { nebulaSpacing, nebulaTypography } from "./tokens";

/** Compact reading in the note, entire selectable Markdown in an app-owned
 * sheet with its normal Android Back/close behaviour. No source is changed. */
export function NoteReadPreview({ text, fullTitle, actionLabel, maxLines, testID, onPress }: {
  text: string; fullTitle: string; actionLabel: string;
  maxLines: number; testID?: string; onPress?: () => void;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const { preview, needsFullReading } = noteReadExcerpt(text, maxLines);
  return <View testID={testID} style={{ gap: nebulaSpacing.sm }}>
    <MarkdownText text={preview} onPress={onPress} numberOfLines={maxLines} style={{ color: t.text, ...nebulaTypography.body }} />
    {needsFullReading ? <View style={{ alignItems: "flex-start" }}>
      <NebulaAction icon="book-open" label={actionLabel} onPress={() => setOpen(true)} />
    </View> : null}
    {open ? <BottomSheet visible title={fullTitle} onClose={() => setOpen(false)}>
      <Text style={{ color: t.muted, ...nebulaTypography.label }}>Полный текст · можно выделить и скопировать</Text>
      <MarkdownText text={text} style={{ color: t.text, ...nebulaTypography.body }} />
    </BottomSheet> : null}
  </View>;
}
