import { sharedLinkPreview } from "./messenger-share-links";
import { publicImportUrl } from "./link-import";

/** Source evidence in the canonical note payload; not an upstream revision ID. */
export type SourceCoverage =
  "url_only" | "telegram_post_text_only" | "web_text_unverified" | "file_downloaded";
/** An observed local text snapshot after exact data-post HTML matching.
 * Not a remote revision/edit timestamp, identity of an author or authenticity signature. */
export type TelegramTextObservation = {
  messageKey: string;
  textSha256: string;
  textLength: number;
  evidence: "telegram_html_data_post_v1";
};
export function validTelegramTextObservation(sourceUrl: unknown, coverage: unknown, value: unknown):
  value is TelegramTextObservation {
  if (typeof sourceUrl !== "string" || coverage !== "telegram_post_text_only" ||
      !value || typeof value !== "object" || Array.isArray(value)) return false;
  const v=value as Record<string,unknown>;
  const source=sharedLinkPreview({shareType:"url",value:sourceUrl});
  return source?.platform === "telegram" && source.kind === "public_post_candidate" &&
    typeof v.messageKey === "string" && source.messageKey?.toLowerCase() === v.messageKey.toLowerCase() &&
    v.evidence === "telegram_html_data_post_v1" &&
    typeof v.textSha256 === "string" && /^[a-f0-9]{64}$/.test(v.textSha256) &&
    Number.isSafeInteger(v.textLength) && Number(v.textLength)>0 && Number(v.textLength)<=60_000 &&
    Object.keys(v).length === 4;
}
export type SourceProvenanceInput = { sourceUrl?: unknown; coverage?: unknown; sourceRef?: unknown };
export type SourceProvenance = { title: string; url?: string };

export function validSourceCoverage(coverage: unknown): coverage is SourceCoverage {
  return coverage === "url_only" || coverage === "telegram_post_text_only" ||
    coverage === "web_text_unverified" || coverage === "file_downloaded";
}
/** One line for a draft and a saved note, from the stored source_* fields only.
 * It names what was read and never vouches for an author, a date or a revision. */
export function describeSourceProvenance(input: SourceProvenanceInput): SourceProvenance | null {
  let url: string | undefined;
  if (typeof input.sourceUrl === "string") {
    try { url = publicImportUrl(input.sourceUrl); } catch { /* Invalid old source is not an external link. */ }
  }
  if (!url) return input.sourceRef === "android-share" ? { title: "Получено через «Поделиться»" } : null;
  const preview = sharedLinkPreview({shareType:"url",value:url});
  const post = preview?.platform === "telegram" && preview.kind === "public_post_candidate";
  const read = input.coverage === "url_only" ? "ссылка без текста страницы" :
    input.coverage === "telegram_post_text_only" && post ? "текст публичного поста" :
    input.coverage === "web_text_unverified" ? "текст страницы" :
    input.coverage === "file_downloaded" ? "скачанный файл" : "ссылка";
  return { title: new URL(url).hostname.replace(/^www\./, "") + " · " + read, url };
}
