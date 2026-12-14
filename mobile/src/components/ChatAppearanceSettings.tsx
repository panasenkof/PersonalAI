import React from "react";
import Feather from "@expo/vector-icons/Feather";
import Slider from "@react-native-community/slider";
import { Pressable, Switch, Text, View, useWindowDimensions } from "react-native";
import { NebulaAction, NebulaSection, NebulaSurface, useNebulaColors } from "../design/nebula/components";
import { nebulaRadii, nebulaSpacing as gap, nebulaTouch, nebulaTypography as type } from "../design/nebula/tokens";
import { changeAppearance, loadAppearance, useChatAppearance } from "../design/nebula/useChatAppearance";
import { variants, type Variant } from "../design/nebula/visualMode";
import { appliesOrb } from "../design/nebula/dialogueLightEffects";

const choices: Record<Variant, { label: string; icon: React.ComponentProps<typeof Feather>["name"]; hint: string }> = {
  base: { label: "Только сверху", icon: "circle", hint: "Движется только сфера вверху чата." },
  edge: { label: "Волна", icon: "activity", hint: "По краям чата движется световая волна." },
  orb: { label: "Сфера", icon: "aperture", hint: "За сообщениями видна полупрозрачная сфера." },
  both: { label: "Вместе", icon: "layers", hint: "Волна по краям чата и сфера за сообщениями." },
};

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  const c = useNebulaColors();
  return <Pressable accessibilityRole="switch" accessibilityLabel={label}
    aria-checked={checked} accessibilityState={{ checked }} onPress={() => onChange(!checked)}
    style={{ flexDirection: "row", alignItems: "center", gap: gap.xs, minHeight: nebulaTouch.minimum }}>
    <Text style={{ flex: 1, color: c.text, ...type.body, fontWeight: "600" }}>{label}</Text>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Switch thumbColor={c.text} accessible={false} value={checked} trackColor={{ false: c.border, true: c.accent }} />
    </View>
  </Pressable>;
}

export function ChatAppearanceSettings() {
  const c = useNebulaColors();
  const { fontScale, width } = useWindowDimensions();
  const { value, error } = useChatAppearance();
  const hint = { color: c.textSecondary, ...type.label };
  if (!value) return error ? <>
    <Text accessibilityRole="alert" style={{ color: c.danger }}>Не удалось загрузить оформление чата.</Text>
    <NebulaAction label="Повторить" icon="refresh-cw" onPress={() => void loadAppearance()} />
  </> : <Text accessibilityLiveRegion="polite" style={hint}>Загружаю оформление…</Text>;

  const enabled = value.mode === "live";
  return <View testID="chat-appearance" style={{ gap: gap.lg }}>
    <NebulaSurface padding="sm">
      <Toggle label="Анимация чата" checked={enabled}
        onChange={on => void changeAppearance({ mode: on ? "live" : "static" })} />
      <Text style={hint}>{enabled
        ? "Если телефон греется или работает медленно, отключите анимацию."
        : "Подсветка выключена. Сфера неподвижна, статус помощника виден."}</Text>
    </NebulaSurface>
    {error === "save" ? <Text accessibilityRole="alert" style={{ color: c.danger }}>
      Не удалось сохранить изменения. Повторите выбор.
    </Text> : null}
    {enabled ? <>
      <NebulaSection title="Эффект">
        <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: gap.xs }}>
          {variants.map(variant => {
            const selected = variant === value.variant;
            const { label, icon } = choices[variant];
            return <Pressable key={variant} accessibilityRole="radio" accessibilityLabel={label}
              aria-checked={selected} accessibilityState={{ checked: selected }}
              onPress={() => { if (!selected) void changeAppearance({ variant }); }}
              style={{ flexBasis: width / fontScale < 340 ? "100%" : "46%", flexGrow: 1,
                minHeight: nebulaTouch.minimum, alignItems: "center", flexDirection: "row",
                padding: gap.xs, gap: gap.xs, borderRadius: nebulaRadii.field,
                backgroundColor: selected ? c.surfaceMuted : c.surface,
                borderWidth: 1, borderColor: selected ? c.focus : c.border }}>
              <Feather name={selected ? "check-circle" : icon} size={18} color={selected ? c.focus : c.textSecondary} />
              <Text style={{ flex: 1, color: c.text, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{label}</Text>
            </Pressable>;
          })}
        </View>
        <Text style={hint}>{choices[value.variant].hint}</Text>
      </NebulaSection>
      {value.variant !== "base" ? <NebulaSurface padding="sm">
        <View style={{ flexDirection: "row", alignItems: "center", gap: gap.xs }}>
          <Text style={{ flex: 1, color: c.text, ...type.body, fontWeight: "600" }}>Яркость подсветки</Text>
          <Text style={{ color: c.focus, ...type.body }}>{value.brightness}%</Text>
        </View>
        <Slider accessibilityLabel="Яркость подсветки" style={{ height: nebulaTouch.minimum }}
          minimumValue={10} maximumValue={100} step={10} value={value.brightness}
          minimumTrackTintColor={c.focus} maximumTrackTintColor={c.actionOutline} thumbTintColor={c.focus}
          onValueChange={brightness => {
            if (brightness !== value.brightness) void changeAppearance({ brightness });
          }} />
        {appliesOrb(value.variant) ? <View style={{ borderTopWidth: 1, borderColor: c.border }}>
          <Toggle label="Движение фона" checked={value.moving}
            onChange={moving => void changeAppearance({ moving })} />
          <Text style={hint}>{value.moving ? "Сфера замирает, пока вы читаете ответ." : "Сфера на фоне неподвижна."}</Text>
        </View> : null}
      </NebulaSurface> : null}
    </> : null}
  </View>;
}
