/** Photos become searchable by themselves: after a note with a photo is saved,
 * after the model is downloaded and after the app opens. Everything stays on
 * the phone. The work is always read from the saved photos that have no vector
 * of the current model yet, so an interrupted pass simply continues later. */
import { useSyncExternalStore } from "react";
import { STANDARD_COLLECTIONS_SQL } from "../local-memory/sections";
import { localMemorySessionUnlocked, onLocalMemorySessionChange, withLocalMemoryDatabase } from "../local-memory/storage";
import { indexSavedPhoto83 } from "./vision-index-attachment";
import { readyNativeVisionModel83 } from "./vision-native-model";

export type PhotoIndexState = { running: boolean; done: number; left: number; failed: number };
let state: PhotoIndexState = { running: false, done: 0, left: 0, failed: 0 };
const listeners = new Set<() => void>();
const publish = (patch: Partial<PhotoIndexState>) => { state = { ...state, ...patch }; listeners.forEach(l => l()); };
export const getPhotoIndexState = () => state;
export const usePhotoIndexState = () => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; },
  getPhotoIndexState, getPhotoIndexState);

// Private notes stay out: their originals are never staged for the model.
const WAITING = `FROM memory_attachments a
  JOIN memory_entities e ON e.id=a.entity_id
  JOIN memory_collections c ON c.id=e.collection_id
  LEFT JOIN memory_attachment_vectors v ON v.attachment_id=a.id AND v.model=?
  WHERE v.attachment_id IS NULL AND a.id>? AND e.record_status='active' AND e.domain='notes'
    AND e.sensitivity IN ('standard','inherit') AND e.collection_id IN ${STANDARD_COLLECTIONS_SQL}
    AND a.mime IN ('image/jpeg','image/png','image/webp')`;

let current: Promise<void> | null = null, again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
export function schedulePhotoIndex(profile: string, delayMs = 1500): void {
  if (!profile) return;
  if (current) { again = true; return; }
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void indexWaitingPhotos(profile); }, delayMs);
}

export function indexWaitingPhotos(profile: string): Promise<void> {
  // A photo saved during a pass can sort before the ones already seen.
  if (current) { again = true; return current; }
  return current = run(profile).catch(() => undefined).finally(() => {
    current = null;
    publish({ running: false });
    if (again) { again = false; schedulePhotoIndex(profile); }
  });
}

async function run(profile: string) {
  if (!localMemorySessionUnlocked()) return;
  const model = await readyNativeVisionModel83();
  if (!model) return;
  const aborter = new AbortController();
  const off = onLocalMemorySessionChange(unlocked => { if (!unlocked) aborter.abort(); });
  const waiting = <T,>(sql: string, after: string) => withLocalMemoryDatabase(profile, db => db.getAllAsync<T>(sql, [model.modelSpace, after]));
  try {
    const [count] = await waiting<{ n: number }>("SELECT count(*) AS n " + WAITING, "");
    publish({ running: Boolean(count?.n), done: 0, left: count?.n ?? 0, failed: 0 });
    // A photo that could not be prepared is passed over and tried on the next pass.
    for (let after = "";;) {
      const [next] = await waiting<{ id: string }>("SELECT a.id AS id " + WAITING + " ORDER BY a.id LIMIT 1", after);
      if (!next || aborter.signal.aborted) return;
      after = next.id;
      try {
        const result = await indexSavedPhoto83(profile, next.id, aborter.signal);
        if (!result.indexed && result.reason !== "source_changed" && result.reason !== "unsupported_format") return;
        publish({ done: state.done + 1, left: Math.max(0, state.left - 1) });
      } catch {
        if (aborter.signal.aborted || !localMemorySessionUnlocked()) return;
        publish({ failed: state.failed + 1, left: Math.max(0, state.left - 1) });
      }
    }
  } finally { off(); }
}
