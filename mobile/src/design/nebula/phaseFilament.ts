import type { NebulaPhase } from "./motion";

/**
 * Chat appearance: one thin contour filament for every phase except idle.
 * Hex/RGB are explicit semantic identity values, never random gradients.
 * The string follows the SkSL deformation field, NOT a circular RN border.
 */
export interface NebulaFilamentProfile {
  color: readonly [number, number, number];
  colorHex: string | null;
  intensity: number;
  pulseHz: number;
  wave: number;
  animated: boolean;
}

export const NEBULA_FILAMENT: Readonly<Record<NebulaPhase, NebulaFilamentProfile>> = {
  idle:         { color: [0, 0, 0],                    colorHex: null,      intensity: 0,    pulseHz: 0,        wave: 0,    animated: false },
  listening:    { color: [85/255, 221/255, 255/255],   colorHex: "#55DDFF", intensity: 1.12, pulseHz: 1 / 0.9,  wave: 3.2,  animated: true },
  transcribing: { color: [208/255, 153/255, 255/255],   colorHex: "#D099FF", intensity: 1.12, pulseHz: 1 / 1.65, wave: 2.4,  animated: true },
  thinking:     { color: [73/255, 245/255, 171/255],  colorHex: "#49F5AB", intensity: 1.12, pulseHz: 1 / 2.25, wave: 4.7,  animated: true },
  responding:   { color: [255/255, 206/255, 99/255],   colorHex: "#FFCE63", intensity: 1.04, pulseHz: 1 / 1.3,  wave: 3.6,  animated: true },
  offline:      { color: [114/255, 136/255, 169/255],  colorHex: "#7288A9", intensity: 0.25, pulseHz: 0,        wave: 0,    animated: false },
  error:        { color: [255/255, 97/255, 149/255],   colorHex: "#FF6195", intensity: 0.75, pulseHz: 0,        wave: 0,    animated: false },
} as const;

/** Match these literal names to SkSL uniforms in hybridShader.ts. */
export function getFilamentUniforms(phase: NebulaPhase, allowAnimation: boolean) {
  const profile = NEBULA_FILAMENT[phase];
  return {
    uLineR: profile.color[0],
    uLineG: profile.color[1],
    uLineB: profile.color[2],
    uLineIntensity: profile.intensity,
    uLinePulseHz: profile.pulseHz,
    uLineWave: profile.wave,
    uLineAnimate: allowAnimation && profile.animated ? 1 : 0,
  };
}

/**
 * Owner-approved working rates: orb materials and silhouette move at ×5,
 * filament has an independent ×1 pulse/wave even while following that silhouette.
 */
export const NEBULA_ORB_SPEED = {
  working: 5,
} as const;
export const NEBULA_FILAMENT_SPEED = 1 as const;

export const NEBULA_THINKING_TUNING = {
  contourAmplitudeMultiplier: 1.2,
  radialBreathAmplitude: 0.012,
  filamentPulseDepth: 0.24,
  usualPulseDepth: 0.14,
} as const;

export function getNebulaMotionParameters(phase: NebulaPhase) {
  return {
    orbSpeed: NEBULA_ORB_SPEED.working,
    lineSpeed: NEBULA_FILAMENT_SPEED,
    thinking: phase === "thinking" ? 1 : 0,
  };
}
