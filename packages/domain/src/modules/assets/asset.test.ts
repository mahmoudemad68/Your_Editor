import { describe, expect, it } from "vitest";
import { instant } from "../../kernel/clock.js";
import { DomainError } from "../../kernel/error.js";
import {
  Asset,
  ASSET_CATEGORIES,
  assetDetails,
  assetQueryLimit,
  type AssetQuery,
  type AssetSnapshot,
  assetStorageKey,
  matchesAssetQuery,
  maxAssetBytes,
} from "./asset.js";
import { AssetUnavailable, LocalAssetProvider } from "./asset-provider.js";
import {
  assetLicense,
  registeredLicense,
  requiresAttribution,
  SPDX_LICENSE_IDS,
} from "./asset-license.js";

const CONTENT = "ab".repeat(32);
const CC0 = { kind: "spdx", id: "CC0-1.0", url: null, attribution: null } as const;
const CC_BY = { kind: "spdx", id: "CC-BY-4.0", url: null, attribution: "Song by A" } as const;
const music: AssetSnapshot = {
  id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
  category: "music",
  name: "Calm bed",
  description: null,
  tags: ["ambient", "loop"],
  music: { bpm: 80, moods: ["calm"] },
  license: CC0,
  source: { name: "project-generated", url: null },
  trustLevel: "first_party",
  contentSha256: CONTENT,
  byteSize: 1000,
  technical: {
    mimeType: "audio/mp4",
    durationUs: 24_000_000n,
    width: null,
    height: null,
    videoCodec: null,
    audioCodec: "aac",
    sampleRate: 48_000,
    audioChannels: 2,
  },
  validator: "media-v1",
  createdAt: instant(1n),
};
const clip: AssetSnapshot = {
  ...music,
  category: "broll",
  music: null,
  technical: {
    mimeType: "video/mp4",
    durationUs: 4_000_000n,
    width: 1280,
    height: 720,
    videoCodec: "h264",
    audioCodec: null,
    sampleRate: null,
    audioChannels: null,
  },
};
const icon: AssetSnapshot = {
  ...music,
  category: "icon",
  music: null,
  technical: {
    mimeType: "image/svg+xml",
    durationUs: null,
    width: 24,
    height: 24,
    videoCodec: null,
    audioCodec: null,
    sampleRate: null,
    audioChannels: null,
  },
};
const refuse = (change: object, message?: RegExp) => {
  const act = () => Asset.restore({ ...music, ...change } as AssetSnapshot);
  expect(act).toThrow(DomainError);
  if (message) expect(act).toThrow(message);
};

describe("asset license", () => {
  it("refuses an asset without a license or a source", () => {
    refuse({ license: null }, /requires a license/);
    refuse({ license: undefined }, /requires a license/);
    refuse({ source: null }, /requires a source/);
    refuse({ source: { name: "", url: null } });
    refuse({ source: { name: "stock", url: "http://insecure.example" } });
  });

  it("accepts only SPDX licenses that allow commercial, edited use", () => {
    for (const id of SPDX_LICENSE_IDS)
      expect(assetLicense({ kind: "spdx", id, url: null, attribution: "A" }).id).toBe(id);
    for (const id of [
      "",
      "cc0-1.0",
      "NOASSERTION",
      "NONE",
      "CC-BY-NC-4.0",
      "CC-BY-ND-4.0",
      "CC-BY-SA-4.0",
      "toString",
    ])
      expect(() => assetLicense({ kind: "spdx", id, url: null, attribution: "A" })).toThrow(
        DomainError,
      );
    expect(() => assetLicense({ ...CC0, kind: "other" })).toThrow(DomainError);
  });

  it("requires credit text unless the license waives it", () => {
    expect(assetLicense(CC0).attribution).toBeNull();
    expect(() => assetLicense({ ...CC_BY, attribution: null })).toThrow(/attribution/);
    for (const attribution of ["line\nbreak", "", " ", "\u00a0", "-", "?", "2024"])
      expect(() => assetLicense({ ...CC_BY, attribution }), attribution).toThrow(DomainError);
    expect(assetLicense({ ...CC_BY, attribution: "موسيقى" }).attribution).toBe("موسيقى");
    expect(requiresAttribution({ kind: "named", id: "CC0-1.0" })).toBe(true);
    expect(requiresAttribution({ kind: "spdx", id: "constructor" })).toBe(true);
  });

  it("requires a real name, terms and credit for a named license", () => {
    const named = {
      kind: "named",
      id: "Example Stock License",
      url: "https://stock.example/license",
      attribution: "Example Stock",
    };
    expect(assetLicense(named)).toEqual(named);
    for (const id of ["unknown", "None", "N/A", "All rights reserved", " padded", "", "a‮b"])
      expect(() => assetLicense({ ...named, id }), id).toThrow(DomainError);
    for (const url of [null, "http://stock.example", "javascript:alert(1)", "https://a b"])
      expect(() => assetLicense({ ...named, url })).toThrow(DomainError);
    expect(() => assetLicense({ ...named, attribution: null })).toThrow(/attribution/);
  });
});

describe("the name of a named license", () => {
  const name = (id: string) => () =>
    assetLicense({ kind: "named", id, url: "https://a.example/x", attribution: "A" });

  it.each([
    ..."CC-BY-NC-4.0|CC-BY-NC-ND-4.0|CC-BY-NC-SA-3.0|CC-BY-ND-4.0|CC-BY-SA-4.0".split("|"),
    ..."cc-by-nc-4.0|CC BY NC 4.0|CC_BY_NC_2.0|CCBYNC4.0|CC-BY-NC-SA-3.0-IGO|CC BY-SA 3.0 DE".split(
      "|",
    ),
    ..."BY-NC|by-sa|CC-NC-1.0|CC-SA-1.0|CC-ND-1.0|C.C. B.Y. N.C.|CC 4.0 BY-NC|CCBYNCv4".split("|"),
    ..."Creative Commons Attribution-NonCommercial 4.0|Creative Commons BY-SA 4.0".split("|"),
    ..."Attribution-NC|AttributionNC|Non-Commercial License|NonCommercial|No commercial use".split(
      "|",
    ),
    ..."Not for commercial use|Attribution-NoDerivatives 4.0|No Derivs|No derivative works".split(
      "|",
    ),
    ..."Attribution-ShareAlike 4.0|Share-Alike|share alike".split("|"),
    ..."GPL-3.0-only|LGPL-2.1-or-later|AGPLv3|GNU General Public License|Copyleft".split("|"),
    ..."Editorial use only|Personal use only".split("|"),
    // FU-209R1: a code that runs into the next word, misspellings, and other limits on use.
    ..."CCBYNCLicense|CC-BY-NClicense|CCBYSALicense|CC-BY-NDlicence|GPLv3License".split("|"),
    ..."Attribution-NonCommerical|Non Commerical|NonComercial|AttributionNon Commercial".split("|"),
    ..."Attribution-NonDerrivative|AttributionNo Derivatives".split("|"),
    ..."Shutterstock Editorial License|EDITORIAL|Editorial_Licence".split("|"),
    ..."Research use only|research-use-only|For academic purposes|Education only".split("|"),
    ..."Non-profit use only|Nonprofit license|Not for profit use|NON PROFIT ONLY".split("|"),
    ..."Personal license|PersonalLicense|Private use|Educational License".split("|"),
    ..."LAL-1.3|lal 1.2|Free Art License 1.3|Licence Art Libre|ODbL-1.0|odbl_1.0".split("|"),
    ..."Open Database License|CDLA-Sharing-1.0|cdla sharing|MPL-2.0|MPLv2|mpl 2.0".split("|"),
    ..."Community Data License Agreement - Sharing|Mozilla Public License 2.0".split("|"),
  ])("cannot be the refused license %s", (id) => {
    expect(name(id)).toThrow(/commercial use and edited copies/);
  });

  it.each([
    ...SPDX_LICENSE_IDS,
    ..."cc0-1.0|CC0|CC0 1.0|CC Zero|CC BY 4.0|CC-BY-2.0|mit|MIT License|MITLicense|Apache License 2.0".split(
      "|",
    ),
  ])("cannot borrow the SPDX id %s", (id) => {
    expect(name(id)).toThrow(/stated as an SPDX license/);
  });

  it.each([
    ..."unknown|Unknown license|License unknown|None|N/A|N.A.|n. a.|not specified|Not known".split(
      "|",
    ),
    ..."NOASSERTION|No license|License|TBD|x|All rights reserved|All rights reserved 2024".split(
      "|",
    ),
  ])("cannot be the placeholder %s", (id) => {
    expect(name(id)).toThrow(/known license/);
  });

  it.each(["-", "?", "...", "4.0", "غير معروف", "СС-BY-NC-4.0", "CC\u2010BY\u2010NC"])(
    "has letters and only ASCII, unlike %s",
    (id) => {
      expect(name(id)).toThrow(/ASCII/);
    },
  );

  it.each([
    ..."Example Stock License|Pixabay Content License|Pexels License|Jamendo SA License".split("|"),
    ..."Canon Commercial License|Music licensed by Sarah|MIT No Attribution|Dance Music License".split(
      "|",
    ),
    ..."Standard Commercial License 2.0|Sand and Sample Pack License|Unlicense".split("|"),
    ..."CDLA-Permissive-2.0|Personal and Commercial License|Lal Records License".split("|"),
    ..."Research Audio License|Profit Music License|No Comment Records License".split("|"),
  ])("can be %s", (id) => {
    expect(name(id)()).toMatchObject({ kind: "named", id });
  });
});

describe("the URL of a license", () => {
  const claims = [
    CC_BY,
    { ...CC_BY, id: "MIT" },
    { kind: "named", id: "Example Stock License", attribution: "A" },
  ];
  const cc = "https://creativecommons.org/licenses";

  it.each([
    ..."by-nc/4.0/|by-nd/4.0|by-sa/4.0/deed.en|by-nc-sa/3.0/igo/|by-nc-nd/4.0/|by-nd-nc/1.0/"
      .split("|")
      .map((path) => `${cc}/${path}`),
    ..."nc/1.0/|nd|sa/1.0/|nd-nc/1.0/|nc-sampling+/1.0/|BY-NC/4.0/|by-nc?x=1|by-sa#top"
      .split("|")
      .map((path) => `${cc}/${path}`),
    "https://www.creativecommons.org/licenses/by-nc/4.0/",
    "https://CreativeCommons.ORG/Licenses/by-nc/4.0/",
    "https://creativecommons.org:443/licenses/by-nc/4.0/",
    "https://creativecommons.org.//licenses//by-nc/4.0/",
    "https://reader@creativecommons.org/licenses/by-nc/4.0/",
    "https://creativecommons.org\\licenses\\by-nc\\4.0",
    "https://creative%63ommons.org/licenses/by-nc/4.0/",
    `${cc}/by%2Dnc/4.0/`,
    `${cc}/by-%6Ec/4.0/`,
    `${cc}/by/../by-nc/4.0/`,
    `${cc}/by/%2e%2e/by-nc/4.0/`,
    // The database tests the URL as written, so the domain does too.
    `${cc}/by-nc/../by/4.0/`,
    "https://web.archive.org/web/2024/https://creativecommons.org/licenses/by-nc/4.0/",
    "https://gnu.org/licenses/gpl-3.0.html",
    "https://www.gnu.org/licenses/",
    "https://www.gnu.org/copyleft/gpl.html",
  ])("cannot be %s, whatever the license is called", (url) => {
    for (const claim of claims)
      expect(() => assetLicense({ ...claim, url })).toThrow(/must not lead to/);
  });

  it.each([
    `${cc}/by/4.0/`,
    `${cc}/by/3.0/us/legalcode`,
    "https://creativecommons.org/publicdomain/zero/1.0/",
    "https://stock.example/licenses/by-nc-free",
    "https://notcreativecommons.org/licenses/by-nc/4.0/",
    "https://example.org/100%/terms",
    "https://pixabay.com/service/license-summary/",
  ])("can be %s", (url) => {
    for (const claim of claims) expect(assetLicense({ ...claim, url }).url).toBe(url);
  });

  it("must be a valid URL", () => {
    expect(() => assetLicense({ ...CC_BY, url: "https://a.example:port/" })).toThrow(DomainError);
  });
});

describe("the license of a registered asset", () => {
  const old = (change: object) => ({
    ...clip,
    source: { name: "stock", url: null },
    trustLevel: "curated" as const,
    license: {
      kind: "named" as const,
      id: "Shutterstock Editorial License",
      url: "https://creativecommons.org/licenses/by-nc/4.0/",
      attribution: "A",
      ...change,
    },
  });

  it("stays readable when the rules for new assets grow", () => {
    for (const snapshot of [old({}), old({ kind: "spdx", id: "CC-BY-2.0" })]) {
      expect(() => assetDetails(snapshot)).toThrow(DomainError);
      expect(Asset.restore(snapshot).toSnapshot()).toEqual(snapshot);
    }
  });

  it("still needs its shape", () => {
    for (const change of [
      { kind: "other" },
      { id: "" },
      { id: "a\nb" },
      { url: null },
      { url: "http://a.example" },
      { attribution: null },
      { attribution: "-" },
    ])
      expect(() => registeredLicense(old(change).license)).toThrow(DomainError);
  });
});

describe("Asset", () => {
  it("round-trips each category that can be imported and owns its key", () => {
    for (const snapshot of [music, clip, icon])
      expect(Asset.restore(snapshot).toSnapshot()).toEqual(snapshot);
    expect(Asset.restore(music).storageKey).toBe(`assets/sha256/${CONTENT}.m4a`);
    expect(() => assetStorageKey("../../etc/passwd", "audio/mp4")).toThrow(DomainError);
    expect(() => assetStorageKey(CONTENT, "text/html")).toThrow(DomainError);
  });

  it("keeps the project's own source for first-party assets", () => {
    refuse({ trustLevel: "untrusted" }, /first-party/);
    refuse({ source: { name: "stock", url: null } }, /first-party/);
    refuse({ trustLevel: "verified" }, /trust level/);
  });

  it("has a tempo and moods for music only", () => {
    refuse({ music: null });
    refuse({ music: { bpm: 19, moods: ["calm"] } });
    refuse({ music: { bpm: 80.5, moods: ["calm"] } });
    refuse({ music: { bpm: 80, moods: [] } });
    refuse({ ...clip, music: music.music });
  });

  it("repeats music only inside a loop that the music goes on behind", () => {
    const end = music.technical.durationUs!,
      loop = (startUs: bigint, endUs: bigint) => ({
        music: { ...music.music!, loop: { startUs, endUs } },
      });
    expect(Asset.restore(music).details.music?.loop).toBeUndefined();
    const longest = { ...music, ...loop(0n, end - 250_000n) };
    expect(Asset.restore(longest).details.music?.loop).toEqual({
      startUs: 0n,
      endUs: end - 250_000n,
    });
    refuse(loop(0n, end - 249_999n), /behind/);
    refuse(loop(-1n, 5_000_000n), /loop/);
    refuse(loop(1n, 2_000_000n), /loop/);
    refuse(loop(9_000_000n, 5_000_000n), /loop/);
  });

  it("refuses categories that have no validator", () => {
    for (const category of ASSET_CATEGORIES.filter((c) => maxAssetBytes(c) === 0))
      refuse({ category, music: null }, /byte size/);
    expect(ASSET_CATEGORIES.filter((c) => maxAssetBytes(c) === 0)).toEqual([
      "image",
      "lut",
      "template",
    ]);
    refuse({ category: "malware" }, /category/);
  });

  it("refuses measurements that do not fit the category", () => {
    refuse({ technical: { ...music.technical, mimeType: "image/svg+xml" } }, /file type/);
    refuse({ technical: { ...music.technical, durationUs: null } }, /measured/);
    refuse({ technical: { ...music.technical, audioCodec: null } }, /measured/);
    refuse({ technical: { ...music.technical, width: 1, height: 1, videoCodec: "h264" } });
    refuse({ ...clip, technical: { ...clip.technical, width: null } }, /measured/);
    refuse({ ...clip, technical: { ...clip.technical, audioCodec: "aac" } }, /measured/);
    refuse({ ...icon, technical: { ...icon.technical, durationUs: 1n } }, /measured/);
  });

  it("refuses other invalid fields", () => {
    refuse({ byteSize: 0 });
    refuse({ byteSize: maxAssetBytes("music") + 1 });
    refuse({ contentSha256: "AB".repeat(32) });
    refuse({ validator: "" });
    refuse({ tags: ["a", "a"] });
    refuse({ tags: ["Not a slug"] });
    refuse({ name: "" });
    refuse({ description: "" });
  });
});

describe("asset search", () => {
  const free = assetDetails(music);
  const credited = assetDetails({
    ...clip,
    license: CC_BY,
    source: { name: "stock", url: null },
    trustLevel: "curated",
  });
  const found = (query: AssetQuery) =>
    [free, credited].filter((details) => matchesAssetQuery(details, query));

  it("filters by license, attribution, category, tags and trust", () => {
    expect(found({})).toHaveLength(2);
    expect(found({ licenseIds: ["CC0-1.0"] })).toEqual([free]);
    expect(found({ licenseIds: [] })).toEqual([]);
    // Not through assetDetails, which refuses this name: the filter has to hold by itself.
    const borrowed = { ...credited, license: { ...CC_BY, kind: "named", id: "CC0-1.0" } as const };
    expect(matchesAssetQuery(borrowed, { licenseIds: ["CC0-1.0"] })).toBe(false);
    expect(matchesAssetQuery(borrowed, { attributionFree: true })).toBe(false);
    expect(found({ attributionFree: true })).toEqual([free]);
    expect(found({ attributionFree: false })).toHaveLength(2);
    expect(found({ category: "broll" })).toEqual([credited]);
    expect(found({ tags: ["loop", "ambient"] })).toHaveLength(2);
    expect(found({ tags: ["loop", "other"] })).toEqual([]);
    expect(found({ trustLevels: ["curated"] })).toEqual([credited]);
  });

  it("bounds the number of results", () => {
    expect(assetQueryLimit({})).toBe(50);
    for (const limit of [0, 201, 1.5]) expect(() => assetQueryLimit({ limit })).toThrow();
  });

  it("offers local assets through the provider port", async () => {
    const asset = Asset.restore(music);
    const provider = new LocalAssetProvider({
      find: async (id) => (id === asset.id ? asset : null),
      findByContent: async () => null,
      search: async (query) => [asset].filter((a) => matchesAssetQuery(a.details, query)),
      save: async () => undefined,
    });
    const [candidate] = await provider.search({ category: "music" });
    expect(candidate).toEqual({ provider: "local", reference: asset.id, details: asset.details });
    expect(await provider.fetch(candidate!)).toEqual({
      storageKey: asset.storageKey,
      contentSha256: CONTENT,
      byteSize: 1000,
      mimeType: "audio/mp4",
      quarantined: false,
    });
    await expect(provider.fetch({ ...candidate!, provider: "stock" })).rejects.toThrow(
      AssetUnavailable,
    );
    const missing = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e40";
    await expect(provider.fetch({ ...candidate!, reference: missing })).rejects.toThrow(
      AssetUnavailable,
    );
  });
});
