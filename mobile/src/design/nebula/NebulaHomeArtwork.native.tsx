import React, { useContext } from "react";
import { Text, View } from "react-native";
import { ArtworkVisibility } from "./homeVisuals";
import { NebulaOrb } from "./NebulaOrb.native";
import type { NebulaPhase } from "./motion";
import { nebulaHomeColors, nebulaTypography } from "./tokens";

export function NebulaHomeArtwork({ size = 288, phase = "idle" }: {
  size?: number; phase?: NebulaPhase;
}) {
  const { visible, animate, status } = useContext(ArtworkVisibility);
  return <View testID="nebula-home-approved-art" pointerEvents="none"
    style={{ width: size, minHeight: size, justifyContent: "center", alignItems: "center" }}>
    {visible ? <>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ width: size, height: size, overflow: "hidden", backgroundColor: "transparent" }}>
        <NebulaOrb phase={phase} size={size} animate={animate} />
      </View>
      {size > 100 && status ? <Text accessibilityLiveRegion="polite"
        style={{ color: nebulaHomeColors.muted, textAlign: "center", ...nebulaTypography.label }}>
        {status}
      </Text> : null}
    </> : null}
  </View>;
}
