import { Skia } from "@shopify/react-native-skia";
import { NEBULA_HYBRID_SKSL } from "./hybridShader";

export function compileEffect(source: string) {
  try {
    return Skia.RuntimeEffect.Make(source);
  } catch {
    return null;
  }
}

// Reuse the program and the original source for all native sizes.
export const nebulaEffect = compileEffect(NEBULA_HYBRID_SKSL);
export const poster = require("./assets/nebula-orb-ref-b.png");
