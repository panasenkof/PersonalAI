import React, { memo, useEffect, useMemo } from "react";
import { PixelRatio, StyleSheet, View } from "react-native";
import {
  Canvas,
  ColorMatrix,
  Fill,
  Group,
  ImageShader,
  Rect,
  Shader,
  useImage,
} from "@shopify/react-native-skia";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { compileEffect, nebulaEffect as orb, poster as texture } from "./nebulaShader";
import type { NebulaPhase } from "./motion";
import {
  ECHO_FPS,
  ECHO_PX,
  EDGE_FPS,
  LIGHT_SKSL,
  appliesEdge,
  appliesOrb,
  echoActive,
  echoUniforms,
  lightSettings,
  lineTint,
  phaseGrade,
  orbAlpha,
  orbWidth,
  rects,
  stillSize,
  type LightProps,
} from "./dialogueLightEffects";

type Box = { w: number; h: number; phase: NebulaPhase; amount: number };
const edge = compileEffect(LIGHT_SKSL);
const density = PixelRatio.get();
function useLimitedTime(fps: number, enabled: boolean) {
  const value = useSharedValue(0);
  const last = useSharedValue(-1);
  const callback = useFrameCallback(
    React.useCallback(
      ({ timestamp }: { timestamp: number }) => {
        "worklet";
        if (last.value < 0) {
          last.value = timestamp;
          return;
        }
        const elapsed = timestamp - last.value;
        if (elapsed + 0.6 >= 1000 / fps) {
          last.value = timestamp;
          value.value += Math.min(0.1, elapsed / 1000);
        }
      },
      [fps, value, last],
    ),
    false,
  );
  useEffect(() => {
    last.value = -1;
    callback.setActive(enabled);
    return () => callback.setActive(false);
  }, [enabled, callback, last]);
  return value;
}
const Bands = memo(function Bands({ w, h, amount, phase }: Box) {
  const time = useLimitedTime(EDGE_FPS, true);
  const settings = useMemo(() => lightSettings(phase), [phase]);
  const uniforms = useDerivedValue(
    () => ({ w, h, time: time.value, ...settings, amount }),
    [w, h, settings, amount],
  );
  // Rendering scale always <= 1.5 physical pixels/dp, independent of screen size.
  const scale = Math.min(1, 1.5 / density);
  if (!edge) return null;
  return (
    <Canvas
      colorSpace="srgb"
      style={{
        width: w * scale,
        height: h * scale,
        left: (w * (1 - scale)) / 2,
        top: (h * (1 - scale)) / 2,
        position: "absolute",
        transform: [{ scale: 1 / scale }],
      }}
    >
      <Group transform={[{ scale }]}>
        {rects(w, h).map(([x, y, width, height], i) => (
          <Rect
            key={i}
            x={x}
            y={y}
            width={width}
            height={height}
            antiAlias={false}
          >
            <Shader source={edge} uniforms={uniforms} />
          </Rect>
        ))}
      </Group>
    </Canvas>
  );
});
const Echo = memo(function Echo({
  w,
  h,
  amount,
  phase,
  moving,
}: Box & { moving: boolean }) {
  const image = useImage(texture);
  const time = useLimitedTime(ECHO_FPS, Boolean(image) && moving && echoActive(phase));
  const grade = useMemo(() => phaseGrade(phase), [phase]);
  const tint = useMemo(() => lineTint(phase, 1.35), [phase]);
  const uniforms = useDerivedValue(
    () => ({ ...echoUniforms(moving ? time.value : 0), ...tint }),
    [moving, tint],
  );
  const alpha = useSharedValue(orbAlpha(phase, amount));
  useEffect(() => {
    alpha.value = withTiming(orbAlpha(phase, amount), { duration: 360 });
  }, [phase, amount, alpha]);
  // Composite alpha outside Skia. The 360 ms fade should not re-run the
  // background shader on every frame of a 90/120 Hz panel.
  const fade = useAnimatedStyle(() => ({ opacity: alpha.value }));
  const size = ECHO_PX / density;
  if (!image || !orb) return null;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, fade]} pointerEvents="none">
      <Canvas
        colorSpace="srgb"
        style={{
          position: "absolute",
          width: size,
          height: size,
          left: (w - size) / 2,
          top: h * 0.53 - size / 2,
          transform: [{ scale: orbWidth(w, h) / size }],
        }}
      >
        <Group transform={[{ scale: size / stillSize }]}>
          <Fill>
            {grade ? <ColorMatrix matrix={grade} /> : null}
            <Shader source={orb} uniforms={uniforms}>
              <ImageShader
                image={image}
                fit="cover"
                rect={{ x: 0, y: 0, width: stillSize, height: stillSize }}
              />
            </Shader>
          </Fill>
        </Group>
      </Canvas>
    </Animated.View>
  );
});
// Home already applied the common visibility and motion policy. Rendering
// behind FlatList must not create another scroll surface or receive touches.
export const DialogueLight = memo(function DialogueLight({
  width: w, height: h, phase, appearance,
}: LightProps) {
  const { variant, moving, brightness } = appearance;
  if (w < 1 || h < 1 || phase === "offline" || phase === "error") return null;
  const showOrb = appliesOrb(variant) && orb;
  const showEdge = appliesEdge(variant) && phase !== "idle" && edge;
  if (!showOrb && !showEdge) return null;
  const box = { w, h, phase, amount: brightness / 100 };
  return (
    <View
      testID="chat-light"
      style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {showOrb ? <Echo {...box} moving={moving} /> : null}
      {showEdge ? <Bands {...box} /> : null}
    </View>
  );
});
