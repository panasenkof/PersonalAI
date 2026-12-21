import { isSupportedSkiaPhase, NEBULA_ENERGY, NEBULA_HYBRID_SKSL } from "../hybridShader";
import { resolveNebulaScene, type NebulaPhase } from "../motion";
import { phaseGrade, stillUniforms } from "../dialogueLightEffects";
import { nebulaHomeColors, nebulaPalette, srgbChannels } from "../tokens";

describe("approved B + C Skia visual contract", () => {
  it("uses the original texture, multiple membranes and a changing silhouette, not a flat circle", () => {
    expect(NEBULA_HYBRID_SKSL).toContain("uniform shader source;");
    expect(NEBULA_HYBRID_SKSL).toContain("source.eval(uv)");
    expect(NEBULA_HYBRID_SKSL).toContain("float deformation");
    for (const name of ["membraneA", "membraneB", "membraneC", "membraneD", "membraneE"]) {
      expect(NEBULA_HYBRID_SKSL).toContain(name);
    }
    expect(NEBULA_HYBRID_SKSL).not.toContain("makeImageFromView");
    expect(NEBULA_HYBRID_SKSL).toContain("uniform float3 uBackdrop;");
    expect(NEBULA_HYBRID_SKSL).toContain("float3 homeBase = uBackdrop;");
    expect(NEBULA_HYBRID_SKSL).not.toContain("step(96.0, uSize)");
    expect(NEBULA_HYBRID_SKSL).toContain("float3 homeComposited = mix(homeBase, outputColor, orbAlpha)");
    expect(NEBULA_HYBRID_SKSL).toContain("return half4(half3(clamp(finalColor, 0.0, 1.0)), 1.0)");
    const experiment = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "NebulaOrb.native.tsx"), "utf8");
    expect(experiment).toContain("uHomeCanvas: 1");
    expect(experiment).toContain('<Fill color={backdrop} />');
    expect(experiment).not.toContain('nebulaHomeColors');
    expect(experiment).toContain('mask={<Circle');
    expect(experiment).toContain('colors={["white", "white", "black"]}');
    expect(experiment).not.toContain('testID="nebula-skia-poster"');
  });
  it("keeps the host colour unchanged under every phase grade at both scales", () => {
    expect(stillUniforms.uBackdrop).toEqual(srgbChannels(nebulaHomeColors.bg));
    for (const token of [nebulaHomeColors.panel, nebulaHomeColors.bg, nebulaPalette.dark.surfaceElevated,
      nebulaPalette.light.canvas, nebulaPalette.light.surface, "#378159"]) {
      const base = srgbChannels(token);
      for (const compact of [false, true]) {
        for (const phase of ["listening", "thinking", "transcribing", "responding"] as const) {
          const matrix = phaseGrade(phase, base, compact)!;
          base.forEach((value, i) => {
            const result = base.reduce((v, c, j) => v + c * matrix[5 * i + j], matrix[5 * i + 4]);
            expect(result).toBeCloseTo(value, 6);
          });
        }
      }
    }
  });
  it("maps all supported phases to dynamic intensity without inventing mic progress", () => {
    const states: NebulaPhase[] = ["idle", "listening", "transcribing", "thinking", "responding", "offline", "error"];
    for (const state of states) {
      expect(isSupportedSkiaPhase(state)).toBe(true);
      expect(Number.isFinite(NEBULA_ENERGY[state])).toBe(true);
      expect(resolveNebulaScene(state, {
        reduceMotion: true, appActive: true, powerConstrained: false, preferredQuality: "full",
      }).animateCore).toBe(false);
    }
    expect(isSupportedSkiaPhase("recordingWhenNoPermission")).toBe(false);
  });
});
