import React, { memo, useMemo } from "react";
import {
  Canvas, Circle, ColorMatrix, Fill, Image as SkiaImage, ImageShader, Mask,
  RadialGradient, Shader, useClock, useImage, vec, type SkImage, type SkRuntimeEffect,
} from "@shopify/react-native-skia";
import { useDerivedValue } from "react-native-reanimated";
import { NEBULA_ENERGY } from "./hybridShader";
import { getFilamentUniforms, getNebulaMotionParameters } from "./phaseFilament";
import { nebulaEffect, poster } from "./nebulaShader";
import { phaseGrade } from "./dialogueLightEffects";
import { nebulaHomeColors } from "./tokens";
import type { NebulaPhase } from "./motion";

type OrbProps = { phase: NebulaPhase; size: number; animate: boolean };
type ReadyOrb = Omit<OrbProps, "animate"> & { image: SkImage; effect: SkRuntimeEffect };

// Keep the approved artwork on GPUs that reject runtime effects.
function PosterFallback({ size, image }: { size: number; image: SkImage }) {
  const surface = size < 96 ? nebulaHomeColors.panel : nebulaHomeColors.bg;
  const center = vec(size / 2, size / 2);
  const radius = size * 0.49;
  return <Canvas testID="nebula-skia-static-fallback" style={{ width: size, height: size }}>
    <Fill color={surface} />
    <Mask mode="luminance"
      mask={<Circle cx={size / 2} cy={size / 2} r={radius}>
        <RadialGradient c={center} r={radius} colors={["white", "white", "black"]}
          positions={[0, 0.70, 1]} />
      </Circle>}>
      <SkiaImage image={image} x={0} y={0} width={size} height={size} fit="cover" />
    </Mask>
  </Canvas>;
}

function AnimatedSkiaOrb({ size, phase, image, effect }: ReadyOrb) {
  const clock = useClock();
  const energy = NEBULA_ENERGY[phase];
  const filament = useMemo(() => getFilamentUniforms(phase, true), [phase]);
  const { orbSpeed, lineSpeed, thinking } = getNebulaMotionParameters(phase);
  const grade = useMemo(() => phaseGrade(phase, size < 96), [phase, size]);
  const uniforms = useDerivedValue(() => ({
    uTime: clock.value * 0.001 * orbSpeed,
    uLineTime: clock.value * 0.001 * lineSpeed,
    uThinking: thinking,
    uSize: size,
    uEnergy: energy,
    uOffline: 0,
    uHomeCanvas: 1,
    ...filament,
  }), [size, energy, orbSpeed, lineSpeed, thinking, filament]);
  return <Canvas testID="nebula-skia-canvas" colorSpace="srgb" style={{ width: size, height: size }}>
    <Fill>
      {grade ? <ColorMatrix matrix={grade} /> : null}
      <Shader source={effect} uniforms={uniforms}>
        <ImageShader image={image} fit="cover" rect={{ x: 0, y: 0, width: size, height: size }} />
      </Shader>
    </Fill>
  </Canvas>;
}

// Separate subtree so static, low-power, offline and error never own a clock.
function StaticSkiaOrb({ size, phase, image, effect }: ReadyOrb) {
  const uniforms = useMemo(() => ({
    uTime: 0, uLineTime: 0, uThinking: phase === "thinking" ? 1 : 0,
    uSize: size, uEnergy: NEBULA_ENERGY[phase], uOffline: phase === "offline" ? 1 : 0,
    uHomeCanvas: 1, ...getFilamentUniforms(phase, false),
  }), [size, phase]);
  return <Canvas testID="nebula-skia-static-canvas" colorSpace="srgb" style={{ width: size, height: size }}>
    <Fill>
      <Shader source={effect} uniforms={uniforms}>
        <ImageShader image={image} fit="cover" rect={{ x: 0, y: 0, width: size, height: size }} />
      </Shader>
    </Fill>
  </Canvas>;
}

export const NebulaOrb = memo(function NebulaOrb({ size, phase, animate }: OrbProps) {
  const image = useImage(poster);
  if (!image) return null;
  if (!nebulaEffect) return <PosterFallback size={size} image={image} />;
  const Surface = animate ? AnimatedSkiaOrb : StaticSkiaOrb;
  return <Surface size={size} phase={phase} image={image} effect={nebulaEffect} />;
});
