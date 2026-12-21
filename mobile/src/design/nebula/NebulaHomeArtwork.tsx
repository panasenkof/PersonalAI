import React from "react";
import { Image, View } from "react-native";
import type { ArtworkProps } from "./homeVisuals";
import { posterFade } from "./tokens";

/**
 * Web/browser-QA fallback. Metro loads .native.tsx on Android/iOS instead.
 * Retain the approved unmodified REF-ORB-B artwork; this fallback does NOT claim Skia
 * or real motion outside the native environment.
 */
const orb = require("./assets/nebula-orb-ref-b.png");

const mask = `radial-gradient(circle closest-side, black ${posterFade.start * 100}%, transparent ${posterFade.end * 100}%)`;

export function NebulaHomeArtwork({ size = 288, backdrop }: ArtworkProps) {
  // Only the web adapter uses CSS. Keep the parent opaque behind the masked image.
  const imageStyle = { width: size, height: size, maskImage: mask, WebkitMaskImage: mask };
  return <View pointerEvents="none" accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    testID="nebula-home-approved-art"
    style={{ width: size, height: size, flexShrink: 0, backgroundColor: backdrop }}>
    <Image source={orb} accessibilityIgnoresInvertColors resizeMode="contain"
      style={imageStyle} />
  </View>;
}
