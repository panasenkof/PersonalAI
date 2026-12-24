import { useEffect, useSyncExternalStore } from "react";
import * as SecureStore from "expo-secure-store";

/** When to ask before data leaves the phone. A device-profile preference: it
 * never widens access, so closed notes, disabled web search and AppLock keep
 * their own checks. Like the other send consents, it is not in the backup. */
export type TransferPrompts = "all" | "sensitive" | "none";
/** `original` is a saved file sent to a service; `reading` stays on the phone. */
export type TransferKind = "photo" | "web" | "document" | "audio" | "original" | "reading" | "inbox" | "section";
const SENSITIVE: readonly TransferKind[] = ["photo", "document", "audio", "original", "inbox"];

const key = (profile: string) => {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(profile)) throw new Error("invalid_local_profile");
  return "pia.agent.transfer-prompts.v1." + profile;
};
// The latest choice applies to the very next transfer, even inside a running
// turn. Until it is read, the app asks.
const current = new Map<string, TransferPrompts>();
const listeners = new Set<() => void>();
const publish = (profile: string, mode: TransferPrompts) => {
  current.set(profile, mode);
  listeners.forEach(listener => listener());
};
export const transferPrompts = (profile: string): TransferPrompts => current.get(profile) ?? "all";

export async function loadTransferPrompts(profile: string): Promise<TransferPrompts> {
  if (!current.has(profile)) {
    try {
      const saved = await SecureStore.getItemAsync(key(profile));
      if (!current.has(profile)) publish(profile, saved === "sensitive" || saved === "none" ? saved : "all");
    } catch { /* Unreadable: keep asking and read again next time. */ }
  }
  return transferPrompts(profile);
}
/** A failed write leaves the strictest mode in force for this session. */
export async function saveTransferPrompts(profile: string, mode: TransferPrompts): Promise<void> {
  publish(profile, "all");
  await SecureStore.setItemAsync(key(profile), mode);
  publish(profile, mode);
}
export function needsTransferPrompt(profile: string, kind: TransferKind): boolean {
  const mode = transferPrompts(profile);
  return mode === "all" || (mode === "sensitive" && SENSITIVE.includes(kind));
}
export function useTransferPrompts(profile: string): TransferPrompts {
  useEffect(() => { void loadTransferPrompts(profile); }, [profile]);
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => transferPrompts(profile), () => transferPrompts(profile));
}
