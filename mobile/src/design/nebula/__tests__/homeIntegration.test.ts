import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveNebulaHomePhase, type NebulaHomeSignals } from "../homePhase";

const defaults: NebulaHomeSignals = {
  voicePhase: "idle", busy: false, streamText: "", error: null, ready: true,
};

describe("Nebula Home real chat and dictation status routing", () => {
  it("does not report listening before microphone is actually active", () => {
    expect(resolveNebulaHomePhase({ ...defaults, voicePhase: "starting" })).toBe("idle");
    expect(resolveNebulaHomePhase({ ...defaults, voicePhase: "listening" })).toBe("listening");
    expect(resolveNebulaHomePhase({ ...defaults, voicePhase: "finishing" })).toBe("transcribing");
  });
  it("maps real model busy to thinking and streamed text to responding", () => {
    expect(resolveNebulaHomePhase({ ...defaults, busy: true })).toBe("thinking");
    expect(resolveNebulaHomePhase({ ...defaults, busy: true, streamText: "  " })).toBe("thinking");
    expect(resolveNebulaHomePhase({ ...defaults, busy: true, streamText: "Часть ответа" })).toBe("responding");
    expect(resolveNebulaHomePhase(defaults)).toBe("idle");
  });
  it("does not invent an offline state when a model has not yet been configured", () => {
    expect(resolveNebulaHomePhase({ ...defaults, ready: false })).toBe("idle");
    expect(resolveNebulaHomePhase({ ...defaults, error: "Ошибка сохранения базы" })).toBe("error");
    expect(resolveNebulaHomePhase({ ...defaults, error: "Сеть недоступна" })).toBe("offline");
    expect(resolveNebulaHomePhase({ ...defaults, error: "network unavailable" })).toBe("offline");
  });
  it("keeps actual dictation above LLM status, never fabricates amplitude", () => {
    expect(resolveNebulaHomePhase({ ...defaults, voicePhase: "listening", busy: true, streamText: "Ответ" })).toBe("listening");
  });
});

describe("Native Home integration remains isolated and accessible", () => {
  const base = join(__dirname, "..");
  // ARCH-6b: inspect both halves of the real composed Home UI. Neither
  // presentation component owns the store or navigation.
  const home = readFileSync(join(base, "..", "..", "screens", "HomeScreen.tsx"), "utf8") +
  readFileSync(join(base, "..", "..", "components", "chat", "ChatRowView.tsx"), "utf8") +
  readFileSync(join(base, "..", "..", "components", "chat", "ChatComposer.tsx"), "utf8") +
  readFileSync(join(base, "..", "..", "components", "chat", "ChatListExtras.tsx"), "utf8");
  const header = readFileSync(join(base, "NebulaHomeHeader.tsx"), "utf8");
  const native = readFileSync(join(base, "NebulaHomeArtwork.native.tsx"), "utf8");
  const web = readFileSync(join(base, "NebulaHomeArtwork.tsx"), "utf8");
  const skia = readFileSync(join(base, "NebulaSkiaExperiment.tsx"), "utf8");
  const theme = readFileSync(join(base, "..", "..", "theme.ts"), "utf8");
  const voice = readFileSync(join(base, "..", "..", "components", "VoiceInput.tsx"), "utf8");
  const navigation = readFileSync(join(base, "..", "..", "navigation.tsx"), "utf8");

  it("uses actual Skia native animation, no circular stage or PNG sticker", () => {
    expect(native).toContain("<NebulaSkiaExperiment");
    expect(native).toContain("clipToCircle={false}");
    expect(native).toContain("homeCanvas");
    expect(native).toContain("useIsFocused()");
    expect(native).not.toContain("borderRadius: size / 2");
    expect(web).toContain("REF-ORB-B");
    expect(skia).toContain("homeCanvas ? 1 : 0");
  });
  it("preserves chat actions while listening/finishing/streaming feed orb", () => {
    expect(home).toContain("resolveNebulaHomePhase");
    expect(home).toContain("onVoicePhaseChange={setVoicePhase}");
    expect(home).toContain("onPhaseChange={onVoicePhaseChange}");
    expect(home).toContain('store.send(settings)');
    expect(home).toContain('store.stop()');
    expect(home).toContain('store.select(c.id)');
    expect(home).toContain('VoiceInput key=');
    expect(voice).toContain("onPhaseChange?.(phase)");
    expect(voice).toContain("onActiveChange?.(phase !== \"idle\")");
  });
  it("camera opens directly and shows shared photo actions after capturing", () => {
    expect(home).toContain('onCaptureCamera={() => { void captureToDraft(); }}');
    expect(home).toContain("onPress={onCaptureCamera}");
    expect(home).toContain("await capturePhotoDraft83(controller.signal)");
    const photoActions=readFileSync(join(base, "..", "..", "media", "PhotoContextActions.tsx"), "utf8");
    expect(home).toContain("<PhotoContextActions");
    expect(photoActions).toContain('testID="photo-context-actions"');
    expect(photoActions).toContain('testID="photo-action-cancel"');
    expect(home).toContain("onCancelSelectedPhoto={discardSelectedPhoto}");
    expect(home).toContain("onCancel={onCancelSelectedPhoto}");
    expect(photoActions).toContain('borderRadius:nebulaRadii.card');
    for(const label of ['В интернете','В моей памяти','Сохранить заметку','Посмотреть']){
      expect(home).toContain('label:"'+label+'"');
    }
    expect(home).toContain("store.searchPhotosWithAgent(settings,selectedPhoto,active.id)");
    expect(home).toContain("store.send(settings,id)");
    expect(home).toContain('navigation.navigate("MemoryImport",{source:"photo",initialPhotoUri:staged})');
    expect(home).not.toContain("cameraPurposeOpen");
    const importer = readFileSync(join(base, "..", "..", "screens", "MemoryImportScreen.tsx"), "utf8");
    expect(importer).toContain("route.params?.initialPhotoUri");
    expect(importer).toContain("discardCameraPhotoDraft83(uri)");
    expect(importer.split("async function camera()")[1].split("useEffect")[0]).toContain("setKeepOriginal(true)");
  });
  it("keeps the Nebula Home theme and opens settings from the root chat", () => {
    expect(theme).toContain("NebulaHomeThemeProvider");
    expect(home).toContain("<NebulaHomeThemeProvider>");
    expect(navigation).toContain('<Stack.Screen name="Home" component={HomeScreen}');
    expect(navigation).toContain('<Stack.Screen name="LocalMemory" component={LocalMemoryScreen}');
    expect(navigation).not.toContain('createBottomTabNavigator');
    expect(header).toContain('accessibilityLabel="Открыть настройки"');
    expect(home).toContain('onSettings={() => navigation.navigate("Settings")}');
    expect(home).toContain('testID="nebula-home-empty-state"');
    expect(home).toContain("showOrb={ready}");
    expect(header).toContain('testID="nebula-home-header"');
    expect(header).toContain("<NebulaHomeArtwork size={44} phase={orbPhase} />");
    expect(header).toContain("{statusText}");
    expect(header).not.toContain("connectionName");
    expect(header).not.toContain("model: string");
  });
});
