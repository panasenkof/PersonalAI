import React from "react";
import { Linking, Text, View } from "react-native";
import { useTheme } from "../../theme";
import { NebulaAction } from "./components";
import { nebulaSpacing, nebulaTouch, nebulaTypography } from "./tokens";
import type { SourceProvenance } from "../../media/source-provenance";

/** The same source line in the unsaved import and in the saved note. Opening
 * an external URL is ALWAYS a deliberate user action. */
export function SourceProvenanceCard({ source, onOpenError }: { source: SourceProvenance; onOpenError: () => void }) {
  const t = useTheme();
  return <View testID="source-provenance-card" accessibilityLabel="Сведения об источнике"
    style={{ flexDirection: "row", alignItems: "center", gap: nebulaSpacing.sm, minHeight: nebulaTouch.minimum }}>
    <Text numberOfLines={2} style={{ flex: 1, color: t.muted, ...nebulaTypography.label }}>Источник: {source.title}</Text>
    {source.url ? <NebulaAction icon="external-link" label="Открыть" size="compact"
      accessibilityLabel="Открыть ссылку на источник в браузере"
      onPress={() => { void Linking.openURL(source.url!).catch(onOpenError); }} /> : null}
  </View>;
}
