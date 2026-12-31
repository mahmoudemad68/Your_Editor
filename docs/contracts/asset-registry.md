# Asset registry (US-411)

One registry for the assets that an edit can use and that no Project owns: music, sound effects,
B-roll and icons. Every asset has a license, a source, a content digest and a trust level. Uploaded
media (US-122) and [fonts](font-registry.md) keep their own registries.

The registry is shared by all Projects. There is no HTTP route yet: an operator imports packs, and
[the search by meaning](#search-by-meaning-us-412) reads the tables directly. The
[music choice](audio-mix.md#music-from-the-registry-us-414) of US-414 and the
[B-roll tool](broll.md) of US-413 put assets into a timeline.

## Asset

`packages/domain/src/modules/assets/asset.ts` holds the rules. The table `assets`
(`0035_assets.sql`, with the license rules of `0039_asset_license_rules.sql`) repeats those for
license, source, category, digest and key. A registered asset
is immutable, so a license cannot drift from the bytes it covers. A takedown deletes the row.

| Field           | Meaning                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `category`      | See the table below                                                                                                                  |
| `name`          | 1 to 120 printable characters                                                                                                        |
| `description`   | Optional, at most 500 characters                                                                                                     |
| `tags`          | At most 20 lowercase words such as `slow-motion`                                                                                     |
| `music`         | `bpm` (20 to 300, whole) and 1 to 5 `moods`. Required for music and refused elsewhere. A [loop](#loop-of-a-track-us-414) is optional |
| `license`       | See [Licenses](#licenses)                                                                                                            |
| `source`        | Who published the asset, and an optional HTTPS link                                                                                  |
| `trustLevel`    | `first_party`, `curated` or `untrusted`. The operator states it, never the pack                                                      |
| `contentSha256` | Digest of the stored bytes. Unique in the registry                                                                                   |
| `technical`     | Type, duration in integer microseconds, display size, codecs. Measured, never declared                                               |
| `validator`     | What accepted the bytes, with the digest of its policy                                                                               |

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
   asset down by deleting its row. Until then `IAssetProvider` still returns it.
   The search by meaning does not.

## Credits of a project (US-414)

`project_asset_credits` (`0044_project_asset_credits.sql`) records which registry assets a project has
used: the asset ID, its digest and name, the license (kind, ID and link), the attribution, and the name
and link of the source. A video that uses an asset under CC BY needs exactly these to credit it.

- A trigger on `editing_timelines` writes the row in the transaction that saves the timeline. Every way
  to save a timeline is covered, and no tool can forget it. The rule holds for every category, so [B-roll](broll.md)
  gets its credit the same way.
- The row is a copy. A takedown deletes the asset, and a video that is already published still needs its
  credit.
- The trigger finds nothing to copy when the asset is already gone. A run therefore checks its new music and
  B-roll in the transaction that saves them: each asset must have its credit, still be reviewed, and still have
  a license that a run may use. The check locks the rows (`FOR SHARE`), so it waits for a takedown that has
  started, and a later one waits for the commit. When an asset fails, the transaction saves no timeline and no
  credit, the step fails with `library_asset_withdrawn`, and the run goes on without the stage.
- An undo does not remove the row, because an earlier export can contain the asset. The table therefore
  says what the project has used, not what its timeline holds now.
- The render worker reads library music and B-roll only for a project that has the credit with the same
  digest. The preview of B-roll has the same rule.

Nothing shows the credits to a person yet: there is no API route, no screen and no text in the export.

## Search and providers

`IAssetProvider.search(query)` returns candidates with their license, source and trust level.
`fetch(candidate)` returns the object key, digest, size, type and `quarantined`. Bytes with
`quarantined: true` have not passed validation and are not for use. `LocalAssetProvider` serves the
registry, and its bytes are never quarantined. US-507 adds internet providers behind the same port.

`AssetQuery` filters by category, tags (all must match), SPDX license ids, `attributionFree` and
trust levels. A named license never matches a license id. A search returns 1 to 200 assets (default
50), oldest first. `matchesAssetQuery` defines the meaning, and the Postgres repository is tested
against it.

## Search by meaning (US-412)

`assets.search-assets@1.0.0` in the Tool SDK takes a short text in Arabic or English and one category,
and returns the assets that fit best. No agent run has this tool and no API route uses it. The
[B-roll tool](broll.md) uses the same search inside trusted code, and takes only reviewed packs from it.
US-414 chooses music without it.

| Input                            | Rule                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `query`                          | 1 to 200 characters, and something to see. See below                      |
| `category`                       | `music`, `sound_effect`, `broll` or `icon`                                |
| `orientation`                    | `landscape`, `portrait` or `square`. For a 9:16 video, ask for `portrait` |
| `minDurationUs`, `maxDurationUs` | Whole microseconds, both inclusive                                        |
| `licenses`                       | SPDX ids, or `named` for a license without one                            |
| `limit`                          | 1 to 20                                                                   |

Invisible characters are removed from `query`. The joiners and direction marks that Arabic and Persian
texts need stay (U+200C to U+200F and U+061C). A query with nothing to see, such as spaces or only
those marks, is refused with `invalid_input`.

Every filter is strict. The SQL applies all of them before it ranks and before it cuts at `limit`, so
the answer has fewer assets only when fewer match. An asset without an orientation or a duration
never matches a filter on it. The [license rules](#licenses) are a filter of every search: an asset
whose license is refused today is not returned, also when it was registered before the rule.

The answer has the id, category, score, measured values, SPDX id or `named`, whether a credit is
required, and the trust level. It has no name, tag, description or credit, because those are texts of
an asset pack and a model would read them. `notIndexed` counts the assets that match the filters but
have no vector yet. The license rules hold for this count exactly as for the results.

### Models

Both models run on the CPU of the AI worker, inside its image. No text, transcript or picture goes to
another service. `infrastructure/embedding_model.py` pins each file by commit, size and SHA-256. The
image build downloads them, and the worker checks them when it starts.

| Compares                | Model                                                                                           | License    | Vector | Files  |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ---------- | ------ | ------ |
| Texts of every category | `sentence-transformers/paraphrase-multilingual-mpnet-base-v2`, 8-bit ONNX                       | Apache-2.0 | 768    | 288 MB |
| Text with B-roll frames | `google/siglip2-base-patch16-224`, 8-bit ONNX of `onnx-community/siglip2-base-patch16-224-ONNX` | Apache-2.0 | 768    | 412 MB |

The text of an asset is its category, name, moods, tags and description. The score is the cosine of
the two texts, and for B-roll plus the cosine of the query and the frame. The sum has no weights. An
asset without a vector for its frame gets nothing for that part.

### Vectors

`0040_asset_search.sql` needs the [pgvector](https://github.com/pgvector/pgvector) extension, which
`infra/postgres/Dockerfile` builds from a pinned commit. The extension is not a trusted one: the role
that runs the migrations must be a superuser, or a superuser must create it in the schema `public`
first.

- `asset_frames` holds the frame of each B-roll clip.
- `asset_embeddings` holds the vectors, with asset, kind, model name and revision as the key. The name
  also states the quantization and the version of the input. A search compares only vectors of the
  model that embedded its text.
- `asset_search_queries` holds a search in progress.

There is no approximate index. It would apply the filters after its own cut and could lose assets
that match. A search reads the vectors of all assets that match, which is fast for thousands of
assets. A much larger library needs another design.

The AI worker looks for assets without a vector of the current models every five seconds. That covers
new assets, an outage, and every asset after a change of a model. An asset that fails is logged as
`asset.embedding.failed` and tried again after a restart. Vectors of an earlier model stay in the
table and are not used.

### A search

1. The tool stores the text in `asset_search_queries` and queues the job `asset.embed-query.v1` on
   `asset-embed-query-v1`. The job has the id of the row and no text, because jobs are kept.
2. The AI worker replaces the text with its vectors.
3. The tool ranks the assets in one SQL query and deletes the row.

A process that stops in the middle can leave its row behind, with the text if it is not embedded yet.
The worker deletes such a row within ten minutes after the search began. It looks every ten seconds
for rows older than nine minutes. This has its own loop, so assets that wait for a vector do not delay
it. While no AI worker runs or the database is away, nothing deletes the row. The worker does it as
soon as both are back.

The tool gives up after 20 seconds. The first search of a worker is slower because it loads the
models, which then take about 900 MB of memory.

### Relevance

`tests/fixtures/asset-search/queries-v1.json` has 44 queries, 22 in English and 22 in Arabic, about
the starter pack. The implementer wrote the labels before a model ran, and a person still has to
review them. The numbers are precision in the first five results. A random order gives 0.20, and the
best possible order gives 0.94, because some queries have fewer than five relevant assets.

| Queries       | Precision at 5 |
| ------------- | -------------- |
| All           | 0.78           |
| English       | 0.80           |
| Arabic        | 0.76           |
| B-roll        | 0.90           |
| Icons         | 0.90           |
| Sound effects | 0.68           |
| Music         | 0.62           |

`tests/integration/asset-search.integration.test.mjs` measures them through the tool, the queue, the
worker and PostgreSQL, and fails below 0.6 for all, English or Arabic. This is not a blind test: the
model and the wording of the asset text were chosen on the same queries. The B-roll is abstract color
motion, so the numbers say little about real footage. Measure again with a real pack.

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

Music that can repeat also has a `loop`, for example `"loop": { "startUs": 0, "endUs": 16000000 }`.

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
6. The same sandbox takes one frame from the middle of a B-roll clip, as 224x224 pixels without a
   container. The search compares it. A clip that gives no frame is refused.
7. The same sandbox decodes the sound around the [loop](#loop-of-a-track-us-414) of a track. If it
   does not go on evenly, the file is refused with `loop_not_continuous`.
8. The object is stored with its digest, then the row, then the frame. Two imports of the same file at
   the same time store the same object, and the unique digest lets one row win. The other reports a
   duplicate. A registered clip without a frame, such as one from before US-412, gets its frame when
   its pack is imported again.

The command prints these lines, and then the counts:

| Line                                                     | Meaning                                                        | Exit code |
| -------------------------------------------------------- | -------------------------------------------------------------- | --------- |
| `rejected <file> <code>`                                 | The file was refused                                           | 1         |
| `rights-differ <file> kept <id>`                         | A duplicate whose pack claims another license or source        | 1         |
| `trust-differs <file> kept <id> as <kept>, not <new>`    | A duplicate that was imported with another trust level         | 0         |
| `category-differs <file> kept <id> as <kept>, not <new>` | A duplicate that is registered in another category             | 0         |
| `loop-differs <file> kept <id> as <kept>, not <new>`     | A duplicate that is registered with another loop, or with none | 0         |
| `review-license "<name>" <url> assets=<count>`           | A named license of the imported and duplicate assets to read   | 0         |

A new trust level, category or loop is never applied to a registered asset. To change one, delete the row
and import the pack again. The other files of the pack are imported in every case. A storage or
database failure stops the command, and the same command can be run again.

## Loop of a track (US-414)

`music.loop` is the part of a track that can repeat, `[startUs, endUs)` in microseconds of the file.
The person who reviews the pack chooses it by ear. A track without one is never repeated.

- It lasts at least 2 s, and the music goes on for at least 250 ms behind it. A repetition starts on a
  frame of the video, so the track plays on behind the loop for up to one frame, and the repetition
  starts as far behind the start of the loop.
- The import measures the sound around every cut that a frame can make, because a wrong range is heard
  at every repetition. The second before the end of the loop is above -60 dBFS, and the second after its
  start differs from it by at most 6 dB. No 50 ms are more than 12 dB below the music around them: not in
  the second before the end or the 250 ms behind it, not in the first 450 ms of the loop, and not across
  a cut. The 50 ms can start at every sample, and the channels are added as energy, so opposite phases
  are not silence.
- A rest elsewhere in the loop is part of the music. With a rest at these places, move the loop, or leave
  it out.
- A video cuts at most 200 ms behind the loop, which every rate of 5 frames per second or more keeps. A
  bed that would need a later cut is not made.
- The measured ranges are not the melody and the harmony. No measurement here replaces listening.

`0045_music_loop.sql` adds the columns. Tracks that were registered before it have no loop, so they are
chosen only for videos that they cover. To give them one, delete the rows and import the pack again.
For the starter pack that means `pnpm assets:seed` after the deletion. The columns store the range and
not which check accepted it, and a duplicate is not measured again. So do the same with a loop that was
imported before this check, in a development or test registry. A project that uses such a track
keeps its credit, but it cannot render the old track any more: its bed has to be chosen again.

## Starter pack

`pnpm assets:seed` generates the starter pack in a temporary directory and imports it as
`first_party`. It needs a built media worker, its environment, and an FFmpeg with the `gradients`
source, which the media worker image does not have. `pnpm assets:generate <directory>`
only writes the pack, so it can be imported where the image runs.

The pack has 16 music beds (60 to 140 BPM, with moods and a loop), 20 sound effects, 50 four-second B-roll clips
(25 landscape and 25 portrait) and 24 icons. `tools/assets` computes all of them. Nothing is
downloaded and no generated media is committed. The license is `CC0-1.0` and the source is
`project-generated`.

The same FFmpeg build gives the same bytes, so seeding again adds nothing. Another build can encode
other bytes, and those are new assets.

The pack makes the registry usable in development and tests. Real curated packs are an Owner
decision.
