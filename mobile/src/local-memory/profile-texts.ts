/** Two free texts the owner keeps for the model. Each is an ordinary note of the
 * «Обо мне» section with a fixed id, so backup, history, undo, the trash and the
 * private mark work as for any other note. There is no second store. */
import { MAX_PROFILE_TEXT_CHARS } from "./note-limits";
import { insertEntity } from "./repository/entities";
import { SqliteMemoryRepository } from "./repository";
import { ensureSections, standardCollectionIds } from "./sections";
import { withLocalMemoryDatabase } from "./storage";
import { withUnlockedTransaction } from "./transaction";
import { MemoryConflictError, type NoteSource } from "./types";

export const PROFILE_TEXTS = [
  { key: "about", id: "profile-about", title: "Обо мне" },
  { key: "instructions", id: "profile-instructions", title: "Как мне помогать" },
] as const;
export type ProfileTextKey = typeof PROFILE_TEXTS[number]["key"];
/** version 0: there is no note yet. closed: private or in a closed section. removed: archive or trash. */
export type ProfileText = { key: ProfileTextKey; id: string; title: string; version: number; collectionId: string;
  text: string; state: "empty" | "open" | "too_long" | "closed" | "removed" };
type Database = ConstructorParameters<typeof SqliteMemoryRepository>[0];

export const profileText = (id: unknown) => PROFILE_TEXTS.find(item => item.id === id);
export const cleanProfileText = (text: string) => text.replace(/\r\n?/g, "\n").trim();

export async function readProfileTexts(repo: SqliteMemoryRepository): Promise<ProfileText[]> {
  const allowed = standardCollectionIds(await repo.listCollections());
  const result: ProfileText[] = [];
  for (const { key, id, title } of PROFILE_TEXTS) {
    const note = await repo.entity(id);
    const text = typeof note?.payload.body === "string" ? note.payload.body : "";
    result.push({ key, id, title, version: note?.record_version ?? 0, collectionId: note?.collection_id ?? "", text,
      state: !note ? "empty" : note.record_status !== "active" ? "removed" :
        !allowed.has(note.collection_id) || !["standard", "inherit"].includes(note.sensitivity) ? "closed" :
        !text.trim() ? "empty" : text.length > MAX_PROFILE_TEXT_CHARS ? "too_long" : "open" });
  }
  return result;
}
export const loadProfileTexts = (profile: string) =>
  withLocalMemoryDatabase(profile, db => readProfileTexts(new SqliteMemoryRepository(db)));

/** The first text needs its note. A note written meanwhile is never replaced. */
export async function createProfileText(db: Database, id: string, body = ""): Promise<NoteSource & { collectionId: string }> {
  const item = profileText(id);
  if (!item) throw new Error("unknown_profile_text");
  const about = (await ensureSections(new SqliteMemoryRepository(db))).find(c => c.slug === "about");
  if (!about) throw new Error("collection_not_found");
  await withUnlockedTransaction(db, async tx => {
    if (await tx.getFirstAsync("SELECT id FROM memory_entities WHERE id=?", [id]))
      throw new MemoryConflictError("stale_memory_version");
    await insertEntity(tx, { collection_id: about.id, domain: "notes", title: item.title, payload: { body },
      sensitivity: "inherit", source_kind: "user", source_ref: "device" }, undefined, id);
  });
  return { id, version: 1, collectionId: about.id };
}

/** The owner's own edit on the settings screen. `version` is the one that was shown. */
export async function saveProfileText(profile: string, id: string, version: number, value: string): Promise<void> {
  const text = cleanProfileText(value);
  if (text.length > MAX_PROFILE_TEXT_CHARS) throw new Error("profile_text_too_long");
  await withLocalMemoryDatabase(profile, async db => {
    if (!version) { await createProfileText(db, id, text); return; }
    const repo = new SqliteMemoryRepository(db);
    const note = await repo.entity(id);
    if (!note || note.record_version !== version) throw new MemoryConflictError("stale_memory_version");
    await repo.reviseEntity(id, version, { ...note.payload, body: text }, "Изменено в настройках");
  });
}
