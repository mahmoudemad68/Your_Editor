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

/** Words that stand in for a license when nobody knows it. */
const NOT_A_LICENSE =
  /^(?:unknown|none|null|n\/?a|noassertion|unlicensed|no licen[cs]e|tbd|other|custom|all rights reserved)$/i;

export const LICENSE_KINDS = ["spdx", "named"] as const;
export type LicenseKind = (typeof LICENSE_KINDS)[number];

export interface AssetLicense {
  readonly kind: LicenseKind;
  /** An SPDX id, or the name its publisher gives a license that has none. */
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
    if (NOT_A_LICENSE.test(id)) throw new DomainError("An asset requires a known license.");
    if (url === null) throw new DomainError("A named asset license requires the URL of its terms.");
  }
  const attribution =
    value.attribution === null
      ? null
      : printable(value.attribution, 500, "The attribution of an asset");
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
