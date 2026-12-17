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
import { posterFade, srgbChannels } from "./tokens";
import type { NebulaPhase } from "./motion";

type OrbProps = { phase: NebulaPhase; size: number; animate: boolean; backdrop: string };
type ReadyOrb = Pick<OrbProps, "phase" | "size"> & { image: SkImage; effect: SkRuntimeEffect; base: number[] };

// Keep the approved artwork on GPUs that reject runtime effects.
function PosterFallback({ size, image, backdrop }: { size: number; image: SkImage; backdrop: string }) {
  const center = vec(size / 2, size / 2);
  const radius = size * 0.5 * posterFade.end;
  return <Canvas testID="nebula-skia-static-fallback" colorSpace="srgb" style={{ width: size, height: size }}>
    <Fill color={backdrop} />
    <Mask mode="luminance"
      mask={<Circle cx={size / 2} cy={size / 2} r={radius}>
        <RadialGradient c={center} r={radius} colors={["white", "white", "black"]}
          positions={[0, posterFade.start / posterFade.end, 1]} />
      </Circle>}>
      <SkiaImage image={image} x={0} y={0} width={size} height={size} fit="cover" />
    </Mask>
  </Canvas>;
}

function AnimatedSkiaOrb({ size, phase, image, effect, base }: ReadyOrb) {
  const clock = useClock();
  const energy = NEBULA_ENERGY[phase];
  const filament = useMemo(() => getFilamentUniforms(phase, true), [phase]);
  const { orbSpeed, lineSpeed, thinking } = getNebulaMotionParameters(phase);
  const grade = useMemo(() => phaseGrade(phase, base, size < 96), [phase, base, size]);
  const uniforms = useDerivedValue(() => ({
    uTime: clock.value * 0.001 * orbSpeed,
    uLineTime: clock.value * 0.001 * lineSpeed,
    uThinking: thinking,
    uSize: size,
    uEnergy: energy,
    uOffline: 0,
    uHomeCanvas: 1,
    uBackdrop: base,
    ...filament,
  }), [size, energy, orbSpeed, lineSpeed, thinking, filament, base]);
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
function StaticSkiaOrb({ size, phase, image, effect, base }: ReadyOrb) {
  const uniforms = useMemo(() => ({
    uTime: 0, uLineTime: 0, uThinking: phase === "thinking" ? 1 : 0,
    uSize: size, uEnergy: NEBULA_ENERGY[phase], uOffline: phase === "offline" ? 1 : 0,
    uHomeCanvas: 1, uBackdrop: base, ...getFilamentUniforms(phase, false),
  }), [size, phase, base]);
  return <Canvas testID="nebula-skia-static-canvas" colorSpace="srgb" style={{ width: size, height: size }}>
    <Fill>
      <Shader source={effect} uniforms={uniforms}>
        <ImageShader image={image} fit="cover" rect={{ x: 0, y: 0, width: size, height: size }} />
      </Shader>
    </Fill>
  </Canvas>;
}

export const NebulaOrb = memo(function NebulaOrb({ size, phase, animate, backdrop }: OrbProps) {
  const image = useImage(poster);
  const base = useMemo(() => srgbChannels(backdrop), [backdrop]);
  if (!image) return null;
  if (!nebulaEffect) return <PosterFallback size={size} image={image} backdrop={backdrop} />;
  const Surface = animate ? AnimatedSkiaOrb : StaticSkiaOrb;
  return <Surface size={size} phase={phase} image={image} effect={nebulaEffect} base={base} />;
});
