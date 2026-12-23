// Exercise the production lookup and its privacy filter with the same browser
// repository that handles manual notes. SQL + FTS have separate SQLite tests.
import { readApprovedNote, searchApprovedNotes as search } from "../src/direct-agent/memory";
import { localMemoryRepository } from "./repository";

export { readApprovedNote };
export { readApprovedObservations, readApprovedVersions, verifyNoteSources } from "../src/direct-agent/memory";
export async function searchApprovedNotes(profile: string, query: string) {
  return search(profile, query, await localMemoryRepository(profile));
}
