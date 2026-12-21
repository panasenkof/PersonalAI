/** Device graphics only. The previous version wrote a single live/static string to this key. */
export const NEBULA_VISUAL_MODE_KEY = "persai.nebula.home-render-mode.v1";

export const variants = ["base", "edge", "orb", "both"] as const;
export type Variant = typeof variants[number];
export type ChatAppearance = Readonly<{
  mode: "live" | "static";
  variant: Variant;
  brightness: number;
  moving: boolean;
}>;

export const defaultAppearance: ChatAppearance = {
  mode: "live", variant: "both", brightness: 70, moving: true,
};

export function parseAppearance(raw: string | null): ChatAppearance {
  if (raw === null || raw === "live") return defaultAppearance;
  if (raw === "static") return { ...defaultAppearance, mode: "static" };
  // An unreadable record must not get stuck behind a retry that can never succeed.
  // Leave motion off until the next deliberate choice. Do not write during load.
  let value: Partial<ChatAppearance> | null;
  try { value = JSON.parse(raw); } catch { value = null; }
  if (!value || (value.mode !== "live" && value.mode !== "static")) {
    return { ...defaultAppearance, mode: "static" };
  }
  return {
    mode: value.mode,
    variant: value.variant && variants.includes(value.variant) ? value.variant : defaultAppearance.variant,
    brightness: typeof value.brightness === "number" && Number.isInteger(value.brightness) && value.brightness >= 10 && value.brightness <= 100
      ? value.brightness : defaultAppearance.brightness,
    moving: typeof value.moving === "boolean" ? value.moving : defaultAppearance.moving,
  };
}
