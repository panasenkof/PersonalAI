/** Applied after each source has enforced its own access rules. These limits
 * describe one result page, never the number of records in the database. */
export const SEARCH_PAGE_SIZE = 12;
export const SEARCH_PAGE_CHARS = 24_000;
/** The page is full, so other matches may exist. An exactly full page counts too. */
export const SEARCH_LIMIT_HINT = `Показаны первые ${SEARCH_PAGE_SIZE} совпадений, могут быть и другие. Для полной истории или перечня пройди list_local_notes до hasMore=false.`;
export const FULL_RESULT_CHARS = 12_000;
export const EXCERPT_CHARS = 900;
/** One reading of notes: all texts together, and one note of a group. */
export const READ_CHARS = 6000;
export const GROUP_MAX = 2200;

/** Leave space for the remaining hits. Only take an excerpt from the part
 * already approved for display (e.g. a note's permitted contact range). */
export function searchWindow(body:string, visible:string, wholeAllowed:boolean,
    remaining:number, laterHits:number, offset:()=>number) {
  const available=Math.max(0,remaining-laterHits*EXCERPT_CHARS);
  if (wholeAllowed && body.length<=Math.min(FULL_RESULT_CHARS,available))
    return {text:body,complete:true,start:0};
  const size=Math.min(EXCERPT_CHARS,available);
  let start=Math.max(0,offset()-Math.min(240,Math.floor(size/2)));
  if (/[\uDC00-\uDFFF]/.test(visible.charAt(start))) start++;
  const text=visible.slice(start,start+size).replace(/[\uD800-\uDBFF]$/,"");
  return {text,complete:false,start};
}
