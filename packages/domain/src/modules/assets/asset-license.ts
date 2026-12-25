/** The right to use an asset (US-411). Import and search fail closed on what is not listed here. */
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
 * separators and versions do not matter. The assets_license constraint of migration 0035 repeats
 * the patterns, and a test compares the two, so they use only syntax that PostgreSQL shares.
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
    patterns: [/^(the )?(c ?c( ?zero)?|c ?c ?b ?y|mit|isc|apache)( v)?( licen[cs]e)?( v)?$/],
  },
  {
    reason:
      "An asset license must allow commercial use and edited copies, without share-alike terms.",
    patterns: [
      // NC, ND and SA, alone or in a Creative Commons code. A bare "SA" can be a company.
      /(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)*n ?[cd]( ?(b ?y|n ?[cd]|s ?a))*( ?v)?( |$)/,
      /(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)+s ?a( ?b ?y)?( ?v)?( |$)/,
      /no[nt]?comm?er[cs]|(^| )(no|non|not) (for )?comm?er[cs]/,
      /non?deriv|(^| )(no|non) deriv/,
      /share ?alike|copy ?left/,
      /(^| )([al] ?)?gpl ?v?( |$)|(^| )(gnu|gfdl)( |$)|general public licen[cs]e/,
      /(^| )(editorial|personal|educational) (use|only)( |$)/,
    ],
  },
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

export function assetLicense(value: {
  readonly kind: string;
  readonly id: string;
  readonly url: string | null;
  readonly attribution: string | null;
}): AssetLicense {
  const { kind, id } = value;
  if (kind !== "spdx" && kind !== "named")
    throw new DomainError("An asset license must be an SPDX license or a named license.");
  if (kind === "spdx" && !SPDX_LICENSE_IDS.includes(id))
    throw new DomainError(`An SPDX asset license must be one of ${SPDX_LICENSE_IDS.join(", ")}.`);
  const url = optionalHttpsUrl(value.url, "license");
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
    if (url === null) throw new DomainError("A named asset license requires the URL of its terms.");
  }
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
