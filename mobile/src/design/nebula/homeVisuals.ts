import { createContext } from "react";
import { useApplicationVisible } from "../../security/visibility";
import { useChatAppearance } from "./useChatAppearance";
import { useMotionEnvironment } from "./useMotionEnvironment";
import { resolveNebulaScene, type NebulaPhase } from "./motion";
import { appliesOrb } from "./dialogueLightEffects";

export const ArtworkVisibility = createContext({ visible: false, animate: false, status: null as string | null });

export function useHomeVisuals(phase: NebulaPhase, focused: boolean, reading: boolean, hasMessages: boolean) {
  const unlocked = useApplicationVisible();
  const { value } = useChatAppearance();
  const environment = useMotionEnvironment(unlocked && focused, value?.mode === "live");
  const scene = resolveNebulaScene(phase, environment);
  const animate = scene.animateCore && scene.quality === "full";
  const light = animate && hasMessages && !reading && value && value.variant !== "base" ? value : null;
  return {
    visible: environment.appActive, animate, status: scene.status, light,
    translucent: Boolean(light && appliesOrb(light.variant)),
  };
}
