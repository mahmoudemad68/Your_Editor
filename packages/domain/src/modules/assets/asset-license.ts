/**
 * The right to use an asset (US-411). The rules on names, SPDX ids and URLs decide what may be
 * registered. They do not apply again when a registered asset is read, because they can change
 * later and a registered asset cannot.
 */
import { DomainError } from "../../kernel/error.js";

/**
 * SPDX licenses that allow commercial use and edited copies, which every export of this product is.
 * NonCommercial, NoDerivatives and ShareAlike terms are absent on purpose. The value tells whether
 * the license asks for credit.
 */
const SPDX_LICENSES = {
  "CC0-1.0": { attribution: false },
  "CC-BY-3.0": { attribution: true },
  "CC-BY-4.0": { attribution: true },
  MIT: { attribution: true },
  ISC: { attribution: true },
  "Apache-2.0": { attribution: true },
} as const;
export type SpdxLicenseId = keyof typeof SPDX_LICENSES;
export const SPDX_LICENSE_IDS = Object.freeze(Object.keys(SPDX_LICENSES)) as readonly string[];

/**
 * What a named license may not be called. Each pattern is tested on licenseWords(id), so case,
 * separators and versions do not matter. The assets_license constraint repeats the patterns, and a
 * test compares the two, so they use only syntax that PostgreSQL shares. A change here needs a new
 * migration that replaces the constraint, as 0039 does.
 */
export const REFUSED_LICENSE_NAMES: readonly {
  readonly reason: string;
  readonly patterns: readonly RegExp[];
}[] = [
  {
    reason: "An asset requires a known license.",
    patterns: [
      /^((the |a )?licen[cs]e )?(unknown|none|null|nil|n ?a|no ?assertion|unlicensed|undefined|unspecified|tb[acd]|todo|pending|missing|other|custom|various)( licen[cs]e)?$/,
      /^((the |a )?licen[cs]e )?(is )?not (known|specified|stated|provided|given|available|applicable|sure)$/,
      /^([a-z]|(the |a |no |without )?(a )?licen[cs]e|to be (determined|confirmed|announced)|all rights reserved)$/,
    ],
  },
  {
    reason: "This license has an SPDX id, so it must be stated as an SPDX license.",
    patterns: [/^(the )?(c ?c( ?zero)?|c ?c ?b ?y|mit|isc|apache)( v)?( ?licen[cs]e)?( v)?$/],
  },
  {
    reason:
      "An asset license must allow commercial use and edited copies, without share-alike terms.",
    patterns: [
      // NC, ND and SA, alone or in a Creative Commons code. A bare "SA" can be a company. A code
      // can also run into the word after it, as in "CCBYNCLicense".
      /(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)*n ?[cd]( ?(b ?y|n ?[cd]|s ?a))*( ?v)?( |$|licen)/,
      /(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)+s ?a( ?b ?y)?( ?v)?( |$|licen)/,
      // Up to the letters that common misspellings such as "NonCommerical" still have.
      /no[nt]?comm?e[cr]|(^| |attribution)(no|non|not) (for )?comm?e[cr]/,
      /non?der+iv|(^| |attribution)(no|non) der+iv/,
      /share ?alike|copy ?left/,
      /(^| )([al] ?)?gpl ?v?( |$|licen)|(^| )(gnu|gfdl)( |$)|general public licen[cs]e/,
      /(^| )mpl ?v?( |$|licen)|mozilla public|^(the )?lal( v)?( ?licen[cs]e)?$|free art licen|licen[cs]e art libre/,
      /(^| )odbl ?v?( |$|licen)|open database licen|(cdla|licen[cs]e agreement) ?sharing/,
      /(^| )editorial( |$|licen)/,
      /(^| )(personal|private|educational|education|academic|research|(non|not|not for) ?profit) ?(use|only|purposes?|licen[cs]e)( |$)/,
    ],
  },
];

/**
 * Pages whose terms are refused, whatever the license is called: Creative Commons licenses with NC,
 * ND or SA, and the GNU licenses. Each pattern is tested on the URL in lower case. The
 * assets_license_url constraint repeats the patterns, in the same way as the names.
 */
export const REFUSED_LICENSE_URLS: readonly RegExp[] = [
  /(^|[^a-z0-9-])creativecommons\.org\.?(:[0-9]*)?\/+licenses\/+([^/?#]*[^a-z/?#])?(nc|nd|sa)([^a-z]|$)/,
  /(^|[^a-z0-9-])gnu\.org\.?(:[0-9]*)?\/+(licenses|copyleft)([^a-z]|$)/,
];

/** A name without case, digits and separators: "CC-BY_NC 4.0" becomes "cc by nc". */
function licenseWords(id: string): string {
  return id
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
}

export const LICENSE_KINDS = ["spdx", "named"] as const;
export type LicenseKind = (typeof LICENSE_KINDS)[number];

export interface AssetLicense {
  readonly kind: LicenseKind;
  /** An SPDX id, or the name its publisher gives a license that has none. See the refused names. */
  readonly id: string;
  /** Where the terms are. A named license requires it. */
  readonly url: string | null;
  /** The credit to show. Null only when the license asks for none. */
  readonly attribution: string | null;
}

interface LicenseClaim {
  readonly kind: string;
  readonly id: string;
  readonly url: string | null;
  readonly attribution: string | null;
}

/** The license of an asset that is about to be registered. */
export function assetLicense(value: LicenseClaim): AssetLicense {
  const { kind, id } = value;
  if (kind === "spdx" && !SPDX_LICENSE_IDS.includes(id))
    throw new DomainError(`An SPDX asset license must be one of ${SPDX_LICENSE_IDS.join(", ")}.`);
  if (kind === "named") {
    printable(id, 100, "An asset license name");
    // Letters of other scripts can look like these, so they would hide a refused name.
    if (!/^[ -~]*[A-Za-z][ -~]*$/.test(id))
      throw new DomainError(
        "An asset license name must have letters and use only ASCII characters.",
      );
    const words = licenseWords(id);
    for (const { reason, patterns } of REFUSED_LICENSE_NAMES)
      if (patterns.some((pattern) => pattern.test(words))) throw new DomainError(reason);
  }
  const url = optionalHttpsUrl(value.url, "license");
  if (url !== null && hasRefusedTerms(url))
    throw new DomainError(
      "The license URL of an asset must not lead to non-commercial, no-derivatives, share-alike or GNU terms.",
    );
  return registeredLicense(value);
}

/**
 * The license of a registered asset. It checks the shape and not the rules above: those can grow
 * after the asset was registered, and one old row must not break every search that finds it.
 */
export function registeredLicense(value: LicenseClaim): AssetLicense {
  const { kind } = value;
  if (kind !== "spdx" && kind !== "named")
    throw new DomainError("An asset license must be an SPDX license or a named license.");
  const id = printable(value.id, 100, "An asset license name");
  const url = optionalHttpsUrl(value.url, "license");
  if (kind === "named" && url === null)
    throw new DomainError("A named asset license requires the URL of its terms.");
  const attribution =
    value.attribution === null
      ? null
      : printable(value.attribution, 500, "The attribution of an asset");
  if (attribution !== null && !/\p{L}/u.test(attribution))
    throw new DomainError("The attribution of an asset must have letters.");
  if (attribution === null && requiresAttribution({ kind, id }))
    throw new DomainError("The license of this asset requires an attribution text.");
  return Object.freeze({ kind, id, url, attribution });
}

/** Tests the URL as written, as the database does, and as a browser reads it. */
function hasRefusedTerms(url: string): boolean {
  let address: string;
  try {
    address = new URL(url).href;
  } catch {
    throw new DomainError("The license URL of an asset must be a valid URL.");
  }
  const plain = address.replace(/%([2-7][0-9a-f])/gi, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );
  return [url, plain].some((text) =>
    REFUSED_LICENSE_URLS.some((pattern) => pattern.test(text.toLowerCase())),
  );
}

/** True for every license that is not known to waive credit. */
export function requiresAttribution(license: Pick<AssetLicense, "kind" | "id">): boolean {
  return !(
    license.kind === "spdx" &&
    Object.hasOwn(SPDX_LICENSES, license.id) &&
    !SPDX_LICENSES[license.id as SpdxLicenseId].attribution
  );
}

export function optionalHttpsUrl(value: string | null, label: string): string | null {
  if (value !== null && (value.length > 500 || !/^https:\/\/[A-Za-z0-9][!-~]*$/.test(value)))
    throw new DomainError(`The ${label} URL of an asset must be HTTPS.`);
  return value;
}

/** Text without control, format or surrogate characters, and without outer spaces. */
export function printable(value: string, limit: number, label: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > limit ||
    value !== value.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  )
    throw new DomainError(`${label} must be 1 to ${limit} printable characters.`);
  return value;
}
