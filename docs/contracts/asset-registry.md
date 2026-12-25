# Asset registry (US-411)

One registry for the assets that an edit can use and that no Project owns: music, sound effects,
B-roll and icons. Every asset has a license, a source, a content digest and a trust level. Uploaded
media (US-122) and [fonts](font-registry.md) keep their own registries.

The registry is shared by all Projects. There is no HTTP route yet: an operator imports packs, and
the search tools of US-412 to US-414 read through `IAssetProvider`.

## Asset

`packages/domain/src/modules/assets/asset.ts` holds the rules. The table `assets`
(`0035_assets.sql`, with the license rules of `0039_asset_license_rules.sql`) repeats those for
license, source, category, digest and key. A registered asset
is immutable, so a license cannot drift from the bytes it covers. A takedown deletes the row.

| Field           | Meaning                                                                                |
| --------------- | -------------------------------------------------------------------------------------- |
| `category`      | See the table below                                                                    |
| `name`          | 1 to 120 printable characters                                                          |
| `description`   | Optional, at most 500 characters                                                       |
| `tags`          | At most 20 lowercase words such as `slow-motion`                                       |
| `music`         | `bpm` (20 to 300, whole) and 1 to 5 `moods`. Required for music and refused elsewhere  |
| `license`       | See [Licenses](#licenses)                                                              |
| `source`        | Who published the asset, and an optional HTTPS link                                    |
| `trustLevel`    | `first_party`, `curated` or `untrusted`. The operator states it, never the pack        |
| `contentSha256` | Digest of the stored bytes. Unique in the registry                                     |
| `technical`     | Type, duration in integer microseconds, display size, codecs. Measured, never declared |
| `validator`     | What accepted the bytes, with the digest of its policy                                 |

The object key is `assets/sha256/<contentSha256>.<extension>`.

| Category                   | Accepted files                                     | Largest file |
| -------------------------- | -------------------------------------------------- | ------------ |
| `music`                    | Audio-only MP4 (`.m4a`)                            | 50 MiB       |
| `sound_effect`             | Audio-only MP4 (`.m4a`)                            | 10 MiB       |
| `broll`                    | MP4, MOV or WebM with video, with or without audio | 200 MiB      |
| `icon`                     | SVG made of plain shapes                           | 64 KiB       |
| `image`, `lut`, `template` | None yet: these categories have no validator       | —            |

Import into a category without a validator is refused with `unsupported_category`, and the database
refuses the row. The story that needs one adds its validator, its types and a migration.

## Licenses

A license is one of:

- `spdx`: `CC0-1.0`, `CC-BY-3.0`, `CC-BY-4.0`, `MIT`, `ISC` or `Apache-2.0`. All of them allow
  commercial use and edited copies.
- `named`: a license without an SPDX id, such as that of a stock library. The HTTPS URL of its terms
  is required.

The name of a `named` license has at least one letter and only ASCII characters, because letters of
other scripts can look the same. Case, separators and version numbers are ignored when it is checked,
and these names are refused:

- NonCommercial, NoDerivatives and ShareAlike licenses, as a code (`CC-BY-NC-4.0`, `by sa`,
  `CCBYNCLicense`) or in words, with some common misspellings. An exported video is an edited copy
  that its creator can sell.
- "Editorial" licenses, and licenses for personal, private, educational, academic, research or
  non-profit use.
- These copyleft licenses: GPL, LGPL, AGPL and GFDL, MPL, the Free Art License (LAL), ODbL and
  CDLA-Sharing, and any name with "copyleft". Other copyleft licenses, such as EPL or EUPL, are not
  recognised. Whoever imports the pack must refuse them.
- `CC0`, `CC-BY`, `MIT`, `ISC` and `Apache` ids of any version. They must be stated as `spdx`, which
  accepts only the versions above.
- Placeholders such as "unknown", "N.A.", "not specified" or "all rights reserved".

The URL of any license, `spdx` or `named`, may not lead to these pages, whatever the license is
called:

- `creativecommons.org/licenses/` with `nc`, `nd` or `sa` in the code, such as `by-nc-sa`.
- `gnu.org/licenses` and `gnu.org/copyleft`.

`REFUSED_LICENSE_NAMES` and `REFUSED_LICENSE_URLS` in
`packages/domain/src/modules/assets/asset-license.ts` are the full lists. The constraints
`assets_license` and `assets_license_url` repeat them, and a test compares them with the latest
migration that defines each constraint. The domain also decodes a URL before it tests it, and the
database tests it only as written.

The lists cannot recognise every wording or language, and nothing reads the page behind the URL.
Whoever imports a pack must read the terms of each named license in it. The import command prints
them.

Every license except `CC0-1.0` requires the `attribution` text to show, which has at least one
letter. The registry records what a pack claims. It cannot prove that the claim is true, which is
what the trust level is for.

The source name `project-generated` is reserved for `first_party` assets.

### When the lists change

The rules on SPDX ids, names and URLs decide what may be registered. They do not run again when an
asset is read. A row that an earlier list accepted stays readable, so one old row cannot break a
search, a repeated import or a Project that uses the asset. A read still checks everything else, such
as the shape of the license, the credit, the digest and the key.

To extend a list:

1. Change the domain list, and add a migration that replaces the constraint with `NOT VALID`, as
   `0039_asset_license_rules.sql` does. Never edit a released migration.
2. Look for old rows that the new list refuses. This statement fails while there is one:
   `ALTER TABLE assets VALIDATE CONSTRAINT assets_license;` (and the same for `assets_license_url`).
3. Read the terms of each such asset. If they do not allow commercial use and edited copies, take the
   asset down by deleting its row. Until then a search still returns it.

## Search and providers

`IAssetProvider.search(query)` returns candidates with their license, source and trust level.
`fetch(candidate)` returns the object key, digest, size, type and `quarantined`. Bytes with
`quarantined: true` have not passed validation and are not for use. `LocalAssetProvider` serves the
registry, and its bytes are never quarantined. US-507 adds internet providers behind the same port.

`AssetQuery` filters by category, tags (all must match), SPDX license ids, `attributionFree` and
trust levels. A named license never matches a license id. A search returns 1 to 200 assets (default
50), oldest first. `matchesAssetQuery` defines the meaning, and the Postgres repository is tested
against it.

## Import

```sh
node dist/import-assets.js <packDirectory> [--trust first_party|curated|untrusted]
```

The command runs in the media worker, which has the sandboxed validator. The default trust level is
`untrusted`. A pack is a directory with a `manifest.json`
(`packages/schemas/src/asset-pack-v1.schema.json`):

```json
{
  "schemaVersion": 1,
  "name": "Example pack",
  "assets": [
    {
      "file": "music/still-water.m4a",
      "category": "music",
      "name": "Still Water",
      "tags": ["instrumental"],
      "music": { "bpm": 60, "moods": ["calm"] },
      "license": { "kind": "spdx", "id": "CC-BY-4.0", "attribution": "Still Water by A. Author" },
      "source": { "name": "Example Library", "url": "https://library.example/still-water" }
    }
  ]
}
```

1. The whole manifest is checked first: at most 1 MiB, 1,000 assets and no unknown field. One asset
   without a license or a source refuses the pack, and nothing is imported.
2. `file` is a relative path of lowercase names without dot segments. No part of it may be a
   symbolic link, and it must be a regular file. Each folder is opened from the one before it, so a
   folder that is swapped for a link during the import is refused too.
3. The file is copied to a private directory with the size limit of its category, and hashed. Every
   later step reads that copy.
4. A digest that is already registered is a duplicate. The first asset stays as it is, with its
   license, source, trust level and category.
5. Audio and video pass the [US-127 validation](../../workers/media-worker/VALIDATION.md) in its
   sandbox. Music and sound effects use its audio-only mode: no video stream, not even cover art. An
   icon must match an allowlist of SVG shapes and attributes in full, so scripts, styles, links,
   entities and text are refused. So are a root `width` or `height` above 9999, numbers above 100,000
   and nested transforms that enlarge more than 1,000 times.
6. The object is stored with its digest, then the row. Two imports of the same file at the same time
   store the same object, and the unique digest lets one row win. The other reports a duplicate.

The command prints these lines, and then the counts:

| Line                                                     | Meaning                                                      | Exit code |
| -------------------------------------------------------- | ------------------------------------------------------------ | --------- |
| `rejected <file> <code>`                                 | The file was refused                                         | 1         |
| `rights-differ <file> kept <id>`                         | A duplicate whose pack claims another license or source      | 1         |
| `trust-differs <file> kept <id> as <kept>, not <new>`    | A duplicate that was imported with another trust level       | 0         |
| `category-differs <file> kept <id> as <kept>, not <new>` | A duplicate that is registered in another category           | 0         |
| `review-license "<name>" <url> assets=<count>`           | A named license of the imported and duplicate assets to read | 0         |

A new trust level or category is never applied to a registered asset. To change one, delete the row
and import the pack again. The other files of the pack are imported in every case. A storage or
database failure stops the command, and the same command can be run again.

## Starter pack

`pnpm assets:seed` generates the starter pack in a temporary directory and imports it as
`first_party`. It needs a built media worker, its environment, and an FFmpeg with the `gradients`
source, which the media worker image does not have. `pnpm assets:generate <directory>`
only writes the pack, so it can be imported where the image runs.

The pack has 16 music beds (60 to 140 BPM, with moods), 20 sound effects, 50 four-second B-roll clips
(25 landscape and 25 portrait) and 24 icons. `tools/assets` computes all of them. Nothing is
downloaded and no generated media is committed. The license is `CC0-1.0` and the source is
`project-generated`.

The same FFmpeg build gives the same bytes, so seeding again adds nothing. Another build can encode
other bytes, and those are new assets.

The pack makes the registry usable in development and tests. Real curated packs are an Owner
decision.
