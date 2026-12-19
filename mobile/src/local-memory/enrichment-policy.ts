import { restrictedPassages } from "./passage-use";
import { standardCollectionIds } from "./sections";
import type { CollectionRecord, EntityRecord } from "./types";

/** Shared by request admission and the transaction that accepts its answer. */
export function enrichable(entity: EntityRecord, collections: CollectionRecord[]): boolean {
  return standardCollectionIds(collections).has(entity.collection_id) &&
    entity.record_status === "active" && entity.domain === "notes" &&
    (entity.sensitivity === "standard" || entity.sensitivity === "inherit") &&
    !restrictedPassages(entity.payload) && entity.payload.index_enrichment_opt_out !== true;
}

/** Aliases t/e/c refer to terms, entity, collection. NULL legacy versions are pending. */
export const CURRENT_MODEL_TERMS = "(t.source_record_version=e.record_version AND t.source_collection_name=c.name)";

export type EnrichmentSnapshot = {
  entityId: string; recordVersion: number;
  collectionId: string; collectionName: string; collectionSlug: string;
  sensitivity: EntityRecord["sensitivity"];
  observations: {id:string;version:number}[];
};

// Search-only inferences: never author/date provenance, legal identity, verified
// relationships, canonical record title/type, or source-derived timestamps.
export const AUTO_SEARCH_VERSION = 1;
export type SearchMetadataSuggestion = {
  topic: string; summary: string; titleHint: string;
  places: string[]; dates: string[]; people: string[];
};
