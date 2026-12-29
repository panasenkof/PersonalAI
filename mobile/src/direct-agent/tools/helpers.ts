import type { ToolSpec } from "./types";

/** A one-turn limit belongs to the tool and gates both discovery and use. */
export function limited(exhausted:()=>boolean,error:string,hint?:string):Pick<ToolSpec,"availability"|"unavailable"> {
  return {
    availability:()=>exhausted()?"exhausted":"available",
    unavailable:()=>exhausted()?{error,...(hint?{hint}:{})}:{error:"tool_not_allowed"},
  };
}

/** All photos of the turn are the plain case. Another choice makes another draft. */
export const photoKey = (numbers:readonly number[] | undefined, count=0) =>
  !numbers || numbers.length===count && numbers.every((n,i)=>n===i+1) ? "" : JSON.stringify(numbers);

export const queryParameters = { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false };
export const text = (v: unknown, cap = 600) => typeof v === "string" ? v.slice(0, cap) : "";
const SECTION_TOOL_ERRORS = new Set([
  "application_locked","invalid_section_action_args","section_parent_unavailable",
  "section_parent_changed","section_sibling_name_exists","section_delete_protected_or_missing",
  "section_has_children","section_not_empty","collection_not_empty","collection_delete_protected",
  "stale_collection",
]);
export const sectionToolError = (error:unknown) => {
  const code=error instanceof Error ? error.message : "";
  return SECTION_TOOL_ERRORS.has(code) ? code : "section_action_unavailable";
};

/** Validate before exposing rows or updating the catalogue cursor.
 * Never replace a previously issued version or infer an order from retrieval scores. */
export function checkedPage<T extends {id:string;version:number}>(
  previous:readonly {id:string;version:number}[], rows:readonly T[], hasMore:boolean,
  nextId?:string,
) {
  const versions=new Map(previous.map(n=>[n.id,n.version]));
  if(versions.size!==previous.length || typeof hasMore!=="boolean")return;
  const fresh:T[]=[];
  for(const n of rows){
    if(!n || typeof n.id!=="string" || !/^[A-Za-z0-9:_-]{1,128}$/.test(n.id) ||
        !Number.isSafeInteger(n.version) || n.version<1)return;
    if(versions.has(n.id))return;
    fresh.push(n);
    versions.set(n.id,n.version);
  }
  if((!fresh.length && (rows.length || hasMore)) ||
      (hasMore && (!nextId || nextId!==fresh.at(-1)?.id)) || (!hasMore && nextId!==undefined))return;
  const added=fresh.map(({id,version})=>({id,version}));
  return {fresh,added,records:[...previous,...added]};
}
