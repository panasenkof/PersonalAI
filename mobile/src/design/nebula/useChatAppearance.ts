import { useSyncExternalStore } from "react";
import { defaultAppearance, type ChatAppearance } from "./visualMode";
import { readAppearance, writeAppearance } from "./visualPreference";

type Snapshot = {
  value: ChatAppearance | null;
  error: "load" | "save" | null;
};

// One device preference shared by Settings, empty chat, header and conversation.
// A quick Back must not race a second read of the previous SQLite value.
let snapshot: Snapshot = { value: null, error: null };
let saved: ChatAppearance | null = null;
let loading = false;
let writes = Promise.resolve();
const listeners = new Set<() => void>();

function publish(value: ChatAppearance | null, error: Snapshot["error"] = null) {
  snapshot = { value, error };
  listeners.forEach(listener => listener());
}

export async function loadAppearance() {
  if (loading || snapshot.value) return;
  loading = true;
  try {
    saved = await readAppearance();
    publish(saved);
  } catch {
    publish(null, "load");
  } finally {
    loading = false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!snapshot.value && !snapshot.error) void loadAppearance();
  return () => { listeners.delete(listener); };
}
const getSnapshot = () => snapshot;
export const useChatAppearance = () => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export function changeAppearance(change: Partial<ChatAppearance>) {
  if (!snapshot.value) return;
  const next = { ...snapshot.value, ...change };
  publish(next);
  // Serialize full snapshots. Only the latest failed intent may roll back the UI.
  writes = writes.then(async () => {
    try {
      await writeAppearance(next);
      saved = next;
    } catch {
      if (snapshot.value === next) publish(saved, "save");
    }
  });
  return writes;
}

export async function resetAppearance() {
  await loadAppearance();
  await changeAppearance(defaultAppearance);
  if (!snapshot.value || snapshot.error) throw new Error("appearance_reset_failed");
}
