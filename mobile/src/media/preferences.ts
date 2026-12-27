import * as SecureStore from "expo-secure-store";
import { loadDirectConnections, type DirectConnection } from "../direct-agent/settings";

/** One choice for photos, audio and scans. «online» is the owner's standing
 * permission for ordinary saved files, so it is never derived from the narrower
 * settings of earlier releases: those read as «device» until chosen again. */
export type ReadingMode = "device" | "online";
/** An empty connectionId means the active connection. */
export type MediaPreferences = { mode: ReadingMode; connectionId: string };
export const DEFAULT_MEDIA_PREFERENCES: MediaPreferences = { mode: "device", connectionId: "" };
const key = (profile: string) => "pia.media.connections." + profile.replace(/[^a-zA-Z0-9_.-]/g, "_");

export function checkedMediaPreferences(value: unknown): MediaPreferences {
  const p = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { mode: p.mode === "online" ? "online" : "device", connectionId: typeof p.connectionId === "string" ? p.connectionId : "" };
}
export async function loadMediaPreferences(profile: string): Promise<MediaPreferences> {
  const value = await SecureStore.getItemAsync(key(profile));
  try { return checkedMediaPreferences(JSON.parse(value || "{}")); }
  catch { return DEFAULT_MEDIA_PREFERENCES; }
}
export async function saveMediaPreferences(profile: string, prefs: MediaPreferences) {
  await SecureStore.setItemAsync(key(profile), JSON.stringify(prefs));
}
/** The service that reads files, or null when the phone does. */
export async function readingConnection(profile: string): Promise<DirectConnection | null> {
  const prefs = await loadMediaPreferences(profile);
  if (prefs.mode !== "online") return null;
  const { connections, activeId } = await loadDirectConnections(profile);
  return connections.find(c => c.id === (prefs.connectionId || activeId)) ?? null;
}
