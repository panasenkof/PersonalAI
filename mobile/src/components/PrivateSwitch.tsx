import React from "react";
import { Switch, Text, View } from "react-native";
import { nebulaSpacing, nebulaTouch, nebulaTypography } from "../design/nebula/tokens";
import { useTheme } from "../theme";

/** The one private mark of a note, wherever a note is written. */
export function PrivateSwitch({ value, onChange, disabled, sectionPrivate = false }: {
  value: boolean; onChange: (value: boolean) => void; disabled?: boolean;
  /** The chosen section is private by itself. */
  sectionPrivate?: boolean;
}) {
  const t = useTheme();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: nebulaSpacing.md, minHeight: nebulaTouch.minimum }}>
    <View style={{ flex: 1 }}>
      <Text style={{ color: t.text, ...nebulaTypography.body, fontWeight: "600" }}>Личная</Text>
      <Text style={{ color: t.muted, ...nebulaTypography.label }}>
        {value ? "Запись и файлы не передаются ИИ. Файлы читает только телефон." +
          (sectionPrivate ? " Так задано разделом: если выключить, запись перейдёт в «Заметки»." : "")
          : "ИИ может находить запись и отвечать по ней."}
      </Text>
    </View>
    <Switch accessibilityLabel="Личная запись" disabled={disabled} value={value} onValueChange={onChange}
      thumbColor={t.text} trackColor={{ false: t.line, true: t.accent }} />
  </View>;
}
