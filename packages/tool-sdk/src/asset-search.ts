/** US-412: what a search of the asset library asks for and gives back. */
import type { AssetTrustLevel, SpdxLicenseId } from "@editagent/domain";

/** The CHECK of asset_search_queries.text has the same limit, in code points. */
export const MAX_ASSET_SEARCH_TEXT = 200;
export const MAX_ASSET_SEARCH_RESULTS = 20;
export const ASSET_SEARCH_CATEGORIES = ["music", "sound_effect", "broll", "icon"] as const;
export type AssetSearchCategory = (typeof ASSET_SEARCH_CATEGORIES)[number];
export const ASSET_ORIENTATIONS = ["landscape", "portrait", "square"] as const;
export type AssetOrientation = (typeof ASSET_ORIENTATIONS)[number];
/** The SPDX id, or "named" for a license that has none. Its own name is text of an asset pack. */
export type AssetSearchLicense = SpdxLicenseId | "named";

/** Every filter is strict: an asset that does not match is not returned, also when nothing else is
 * left. An asset without a picture has no orientation, and one without a duration matches no range. */
export interface AssetSearchRequest {
  readonly projectId: string;
  readonly text: string;
  readonly category: AssetSearchCategory;
  readonly orientation?: AssetOrientation;
  readonly minDurationUs?: bigint;
  readonly maxDurationUs?: bigint;
  readonly licenses?: readonly AssetSearchLicense[];
  /** Only assets of a pack that a person has reviewed. For a caller that shows them to nobody. */
  readonly reviewedOnly?: boolean;
  readonly limit: number;
}
export interface AssetSearchHit {
  readonly assetId: string;
  readonly category: AssetSearchCategory;
  /** Orders the assets of one search. Between searches it only tells a match from none, with a
   * limit that was measured for the models (US-413). */
  readonly score: number;
  readonly durationUs: bigint | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly byteSize: bigint;
  readonly bpm: number | null;
  readonly license: AssetSearchLicense;
  readonly attributionRequired: boolean;
  readonly trustLevel: AssetTrustLevel;
}
export interface AssetSearchResult {
  /** Best match first. */
  readonly hits: readonly AssetSearchHit[];
  /** Assets that match the filters but have no vector yet, so the search could not rank them. */
  readonly notIndexed: number;
}
export interface AssetSearch {
  search(request: AssetSearchRequest, signal: AbortSignal): Promise<AssetSearchResult>;
}

// ZWNJ and ZWJ join letters in Arabic and Persian words, and the two marks order mixed text.
const KEPT = new Set(["\u200c", "\u200d", "\u200e", "\u200f", "\u061c"]);
/** Anything a person can see. Some letters, and the empty Braille cell, are drawn as nothing. */
const VISIBLE = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]/u;
/** The text that is embedded: without characters that a person cannot see, in one line. It is empty
 * when only such characters are left, because the marks above mean nothing without a letter.
 * TODO(QA-214-2): use the shared rule of FU-PRELLM when it is merged. */
export function assetSearchText(raw: string): string {
  const text = raw
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cn}\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/gu, (character) =>
      KEPT.has(character) ? character : "",
    )
    .replace(/\s+/g, " ")
    .trim();
  return VISIBLE.test(text) ? text : "";
}
