import Storage from "expo-sqlite/kv-store";
import { NEBULA_VISUAL_MODE_KEY, parseAppearance, type ChatAppearance } from "./visualMode";

export async function readAppearance(): Promise<ChatAppearance> {
  return parseAppearance(await Storage.getItem(NEBULA_VISUAL_MODE_KEY));
}

export async function writeAppearance(value: ChatAppearance): Promise<void> {
  await Storage.setItem(NEBULA_VISUAL_MODE_KEY, JSON.stringify(value));
}
