import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isNebulaChatNearBottom, shouldScrollNebulaChatToEnd } from "../homeArtLayout";

describe("Nebula motion stability regression", () => {
  const root = join(__dirname, "..", "..", "..");
  const home = readFileSync(join(root, "screens", "HomeScreen.tsx"), "utf8") + readFileSync(join(__dirname, "..", "useChatBottomFollow.ts"), "utf8");
  const skia = readFileSync(join(__dirname, "..", "NebulaOrb.native.tsx"), "utf8");
  const nativeArtwork = readFileSync(join(__dirname, "..", "NebulaHomeArtwork.native.tsx"), "utf8");
  const shader = readFileSync(join(__dirname, "..", "hybridShader.ts"), "utf8");

  it("never starts a competing animated chat scroll for each streamed token", () => {
    expect(home).toContain("viewport.beginDrag(); Keyboard?.dismiss?.();");
    expect(home).toContain("onMomentumScrollEnd={event =>");
    expect(home).toContain("scrollToOffset({ offset: bottom, animated: false })");
    expect(home).not.toContain("animated: true");
    expect(home).not.toContain("scrollToEnd(");
    expect(shouldScrollNebulaChatToEnd(5, "stream", true)).toBe(true);
    expect(shouldScrollNebulaChatToEnd(5, "stream", false)).toBe(false);
    expect(isNebulaChatNearBottom(1500, 400, 800)).toBe(false);
    expect(isNebulaChatNearBottom(1500, 650, 800)).toBe(true);
  });

  it("keeps the active orb in a fixed header and never adds a moving progress footer", () => {
    const header = readFileSync(join(__dirname, "..", "NebulaHomeHeader.tsx"), "utf8");
    const footer = home.slice(home.indexOf("ListFooterComponent="), home.indexOf("    />", home.indexOf("ListFooterComponent=")));
    expect(home).toContain("showOrb={ready}");
    expect(home).toContain("statusText={statusText}");
    expect(header).toContain("<NebulaHomeArtwork size={44} phase={orbPhase} backdrop={t.panel} />");
    expect(header).toContain("height: 72");
    expect(header).toContain("{statusText}");
    expect(footer).not.toContain("NebulaHomeArtwork");
    expect(footer).not.toContain("nebula-home-live-status");
    expect(nativeArtwork).toContain("size > 100 && status");
  });

  it("does not wake JS for the hidden Skia clock on production Home", () => {
    const light = readFileSync(join(__dirname, "..", "DialogueLight.native.tsx"), "utf8");
    for (const component of [skia, nativeArtwork, light]) {
      expect(component).not.toMatch(/runOnJS|SkiaClockMeter|showDiagnostics/);
    }
  });

  it("does not flatten the accepted B+C visual identity to hide jank", () => {
    expect(shader).toContain("source.eval(uv)");
    expect(shader).toContain("float deformation =");
    expect(shader).toContain("float contourDistance =");
    expect(shader).toContain("haloNear");
    expect(shader).toContain("haloFar");
    expect(shader).toContain("membraneA");
    expect(shader).toContain("membraneE");
    // No changes to committed 5x core / 1x filament.
    const phase = readFileSync(join(__dirname, "..", "phaseFilament.ts"), "utf8");
    expect(phase).toContain("working: 5");
    expect(phase).toContain("NEBULA_FILAMENT_SPEED = 1");
  });
});
