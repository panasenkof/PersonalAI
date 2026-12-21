import type { NebulaEnvironment } from "./motion";

// The browser QA build has no native Skia surface.
export function useMotionEnvironment(visible: boolean, _enabled: boolean): NebulaEnvironment {
  return { appActive: visible, reduceMotion: true, powerConstrained: false, preferredQuality: "static" };
}
