import type { SQL } from "./repository/shared";
import type { CollectionRecord, MemoryRepository, MemorySensitivity } from "./types";

/** The built-in sections memory is organised into. Each is an ordinary
 * collection identified by its slug, so a user can still rename it, change its
 * sensitivity or add their own sections next to it. */
export type SectionSlug = "about" | "people" | "projects" | "preferences" | "dates" | "documents" | "notes";
export type SectionDefinition = {
  slug: SectionSlug; name: string; icon: string;
  /** What belongs here, shown in manual memory management. */
  hint: string;
  sensitivity: MemorySensitivity;
};

export const SECTIONS: SectionDefinition[] = [
  { slug: "about", name: "Обо мне", icon: "user", sensitivity: "standard",
    hint: "Имя, как обращаться, город, работа, чем живёте, что для вас важно" },
  { slug: "people", name: "Люди", icon: "users", sensitivity: "standard",
    hint: "Близкие, коллеги, друзья: кто они вам и что о них важно помнить" },
  { slug: "projects", name: "Дела и проекты", icon: "briefcase", sensitivity: "standard",
    hint: "Текущие задачи, цели, проекты на работе и дома, решения" },
  { slug: "preferences", name: "Предпочтения", icon: "heart", sensitivity: "standard",
    hint: "Что нравится и не нравится, привычки, как вам удобнее получать ответы" },
  { slug: "dates", name: "Важные даты", icon: "calendar", sensitivity: "standard",
    hint: "Дни рождения, годовщины, сроки, повторяющиеся события" },
  { slug: "documents", name: "Документы", icon: "file-text", sensitivity: "sensitive",
    hint: "Номера, полисы, договоры. Раздел личный: его содержимое не отправляется модели" },
  { slug: "notes", name: "Заметки", icon: "book-open", sensitivity: "standard",
    hint: "Всё остальное: идеи, рецепты, мысли" },
];
export const SECTION_SLUGS = SECTIONS.map(s => s.slug);
export const isSectionSlug = (value: unknown): value is SectionSlug =>
  typeof value === "string" && (SECTION_SLUGS as string[]).includes(value);
/** Sections the app creates by itself. Without records they hold nothing of the owner's. */
export const BUILT_IN_SLUGS: readonly string[] = [...SECTION_SLUGS, "inbox"];
/** Zero for a new profile and after a full cleanup, also once the empty sections
 * have been created again. Only app-owned constants enter this SQL. */
export const OWN_MEMORY_COUNT_SQL = "SELECT (SELECT count(*) FROM memory_entities)+(SELECT count(*) FROM memory_collections " +
  "WHERE slug IS NULL OR slug NOT IN ('" + BUILT_IN_SLUGS.join("','") + "')) AS n";
/** Call inside a transaction and only when no records are left. */
export async function deleteSections(tx: Pick<SQL, "runAsync">): Promise<void> {
  await tx.runAsync("DELETE FROM memory_profile_self");
  // parent_id is ON DELETE RESTRICT: detach the tree before deleting it.
  await tx.runAsync("UPDATE memory_collections SET parent_id=NULL WHERE parent_id IS NOT NULL");
  await tx.runAsync("DELETE FROM memory_collections");
}
export const sectionBySlug = (slug: string) => SECTIONS.find(s => s.slug === slug);

// Only app-owned constants enter this SQL. The same reserved sections and
// rootward reachability apply in standardCollectionIds and before SQL paging.
const privateRoots=["documents","inbox"];
const ordinary="c.sensitivity='standard' AND coalesce(c.slug,'') NOT IN ('"+privateRoots.join("','")+"')";
export const STANDARD_COLLECTIONS_SQL = "(WITH RECURSIVE safe(id) AS (" +
  "SELECT c.id FROM memory_collections c WHERE c.parent_id IS NULL AND "+ordinary+
  " UNION SELECT c.id FROM memory_collections c JOIN safe s ON c.parent_id=s.id WHERE "+ordinary+
  ") SELECT id FROM safe)";

/** Legacy profiles may still carry ordinary records under protected folders.
 * Check the current ancestry for both lookup and direct reads. */
export function standardCollectionIds(collections: CollectionRecord[]): Set<string> {
  const byId = new Map(collections.map(c => [c.id, c]));
  const allowed = new Set<string>();
  for (const collection of collections) {
    const seen = new Set<string>();
    let current: CollectionRecord | undefined = collection;
    while (current && !seen.has(current.id) && current.sensitivity === "standard" &&
           !privateRoots.includes(current.slug)) {
      seen.add(current.id);
      if (!current.parent_id || allowed.has(current.id)) {
        for (const id of seen) allowed.add(id);
        break;
      }
      current = byId.get(current.parent_id);
    }
  }
  return allowed;
}

/** Collections in display order: built-in sections first, then the user's own. */
export function orderCollections(collections: CollectionRecord[]): CollectionRecord[] {
  const rank = (c: CollectionRecord) => { const i = SECTION_SLUGS.indexOf(c.slug as SectionSlug); return i < 0 ? SECTIONS.length : i; };
  return [...collections].sort((a, b) => rank(a) - rank(b) || String(a.created_at).localeCompare(String(b.created_at)));
}

/** Creates any built-in section that is missing; never changes existing ones. */
export async function ensureSections(db: Pick<MemoryRepository, "listCollections" | "createCollection">): Promise<CollectionRecord[]> {
  const existing = await db.listCollections();
  const missing = SECTIONS.filter(s => !existing.some(c => c.slug === s.slug));
  const created: CollectionRecord[] = [];
  for (const section of missing) {
    try { const record = await db.createCollection({ name: section.name, slug: section.slug, sensitivity: section.sensitivity }); if (record) created.push(record); }
    catch { /* a concurrent screen created it first; re-read below */ }
  }
  return orderCollections(created.length === missing.length ? [...existing, ...created] : await db.listCollections());
}

/** Paths disambiguate equal leaf names; iteration supports arbitrary nesting depth. */
export function collectionPath(collection: Pick<CollectionRecord,"id"|"name"|"parent_id">, collections: CollectionRecord[]): string {
  const byId = new Map(collections.map(c => [c.id, c]));
  const seen = new Set<string>();
  const names: string[] = [];
  let current: typeof collection | undefined = collection;
  while (current && !seen.has(current.id)) {
    seen.add(current.id); names.push(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return names.reverse().join(" / ");
}

/** Display every collection exactly once, with parents preceding children. */
export function collectionTree(collections: CollectionRecord[]): Array<{collection: CollectionRecord; depth: number; path: string}> {
  const ids = new Set(collections.map(c => c.id));
  const children = new Map<string | null, CollectionRecord[]>();
  for (const c of orderCollections(collections)) {
    const parent = c.parent_id && ids.has(c.parent_id) ? c.parent_id : null;
    children.set(parent, [...(children.get(parent) || []), c]);
  }
  const result: Array<{collection: CollectionRecord; depth: number; path: string}> = [];
  const visited = new Set<string>();
  const stack = [...(children.get(null) || [])].reverse().map(collection => ({collection,depth:0,path:collection.name}));
  while (stack.length) {
    const item = stack.pop()!;
    if (visited.has(item.collection.id)) continue;
    visited.add(item.collection.id); result.push(item);
    const next = children.get(item.collection.id) || [];
    for (let i=next.length-1;i>=0;i--) stack.push({collection:next[i],depth:item.depth+1,path:item.path+" / "+next[i].name});
  }
  return result;
}

/** Reject malformed backup graphs (dangling parent/self/cycle) before a restore. */
export function validCollectionParents(rows: Array<{id:string;parent_id:string|null;sensitivity?:string}>): boolean {
  const parents = new Map(rows.map(row => [row.id,row.parent_id]));
  const sensitivity = new Map(rows.map(row => [row.id,row.sensitivity]));
  for (const row of rows) {
    if (row.parent_id && row.sensitivity && sensitivity.get(row.parent_id) &&
        row.sensitivity !== sensitivity.get(row.parent_id)) return false;
  }
  if (parents.size !== rows.length) return false;
  const valid = new Set<string>();
  for (const row of rows) {
    let id: string | null = row.id;
    const route = new Set<string>();
    while (id !== null && !valid.has(id)) {
      if (!parents.has(id) || route.has(id)) return false;
      route.add(id); id = parents.get(id) ?? null;
    }
    for (const key of route) valid.add(key);
  }
  return true;
}
