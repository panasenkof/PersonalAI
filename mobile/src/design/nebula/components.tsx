import React from "react";
import {useAppScheme} from "./scheme";
import Feather from "@expo/vector-icons/Feather";
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { nebulaColors, nebulaRadii, nebulaSpacing, nebulaTouch, nebulaTypography, type NebulaColors } from "./tokens";

/**
 * Foundational *functional* UI elements; NOT an orb/background renderer.
 * Existing production screens are deliberately unaffected until migration PRs.
 * The approved REF-ICON-A and REF-ORB-B are mandatory for visual identity.
 */
export function useNebulaColors(): NebulaColors {
  return nebulaColors(useAppScheme());
}

export function NebulaSurface({ children, elevated = false, padding = "md", style, accessibilityLabel }: {
  children: React.ReactNode; elevated?: boolean; padding?: keyof typeof nebulaSpacing;
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string;
}) {
  const c = useNebulaColors();
  return <View accessibilityLabel={accessibilityLabel} style={[{
    backgroundColor: elevated ? c.surfaceElevated : c.surface,
    borderRadius: nebulaRadii.card,
    borderColor: c.border,
    borderWidth: 1,
    padding: nebulaSpacing[padding],
  }, style]}>{children}</View>;
}

export function NebulaHeading({ children, accessibilityRole = "header" }: {
  children: React.ReactNode; accessibilityRole?: "header" | "text";
}) {
  const c = useNebulaColors();
  return <Text accessibilityRole={accessibilityRole} style={{
    color: c.text, fontWeight: "700", ...nebulaTypography.heading,
  }}>{children}</Text>;
}

export function NebulaSection({ title, children }: { title: string; children: React.ReactNode }) {
  const c = useNebulaColors();
  return <View style={{ gap: nebulaSpacing.sm }}>
    <Text accessibilityRole="header" style={{
      fontWeight: "700", color: c.text, ...nebulaTypography.subtitle,
    }}>{title}</Text>
    {children}
  </View>;
}

export function NebulaAction({ icon, label, accessibilityLabel, onPress, disabled = false, variant = "quiet", size = "regular", testID }: {
  icon?: React.ComponentProps<typeof Feather>["name"];
  label: string; accessibilityLabel?: string; onPress: () => void; disabled?: boolean;
  variant?: "quiet" | "primary" | "danger" | "danger-solid"; size?: "regular" | "compact"; testID?: string;
}) {
  const c = useNebulaColors();
  const compact = size === "compact";
  const foreground = variant === "primary" ? c.textOnAccent
    : variant === "danger-solid" ? c.canvas
    : variant === "danger" ? c.danger : c.text;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel || label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    hitSlop={compact ? 12 : undefined}
    style={({ pressed }) => ({
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: compact ? 3 : nebulaSpacing.xs,
      minHeight: compact ? 24 : nebulaTouch.minimum,
      minWidth: compact ? 24 : nebulaTouch.minimum,
      paddingHorizontal: compact ? 6 : nebulaSpacing.md,
      paddingVertical: compact ? 2 : 0,
      borderRadius: compact ? 10 : nebulaRadii.field,
      borderWidth: variant === "primary" || variant === "danger-solid" ? 0 : 1,
      borderColor: c.actionOutline,
      backgroundColor: variant === "primary" ? c.accent
        : variant === "danger-solid" ? c.danger : c.surfaceElevated,
      opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
    })}>
    {icon ? <Feather name={icon} size={compact ? 13 : 20} color={foreground} /> : null}
    <Text style={{ ...nebulaTypography.label, fontSize: compact ? 10 : nebulaTypography.label.fontSize,
      lineHeight: compact ? 14 : nebulaTypography.label.lineHeight,
      color: foreground, fontWeight: "600", flexShrink: 1 }}>
      {label}
    </Text>
  </Pressable>;
}

export function NebulaSettingRow({ title, summary, icon, onPress, disabled = false }: {
  title: string; summary?: string;
  icon: React.ComponentProps<typeof Feather>["name"];
  onPress: () => void; disabled?: boolean;
}) {
  const c = useNebulaColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={title}
    accessibilityHint={summary} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => ({
      flexDirection: "row", alignItems: "center", gap: nebulaSpacing.md,
      minHeight: 72, padding: nebulaSpacing.md,
      borderRadius: nebulaRadii.field,
      borderWidth: 1, borderColor: c.border,
      backgroundColor: pressed ? c.surfaceMuted : c.surface, opacity: disabled ? .5 : 1,
    })}>
    <View style={{padding:8,borderRadius:12,backgroundColor:c.surfaceMuted}}><Feather name={icon} size={20} color={c.cyan} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
      <Text style={{ color: c.text, ...nebulaTypography.body, fontWeight: "600" }}>{title}</Text>
      {summary ? <Text style={{ color: c.textSecondary, ...nebulaTypography.label }}>{summary}</Text> : null}
    </View>
    <Feather name="chevron-right" size={19} color={c.textSecondary} />
  </Pressable>;
}
