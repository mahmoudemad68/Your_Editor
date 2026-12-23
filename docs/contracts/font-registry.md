# Font registry contract (US-406)

A Project's fonts are the default fonts plus the fonts its members uploaded. An uploaded font is
hostile input. It becomes a registry font only after it is validated and rewritten, and only the
rewritten bytes are ever served. Choosing a font for a text is US-407. The font library UI is US-408.

## HTTP API

All routes are under `/projects/:projectId/fonts` and need a signed-in member. A non-member, a
deleted Project and a font of another Project all get 404. Changes need an Owner or Editor; a
Viewer gets 403.

| Route                    | Result                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| `GET /`                  | The default fonts, then the Project's fonts in creation order.                   |
| `POST /uploads`          | A signed PUT, as for media uploads. MIME: `font/ttf`, `font/otf`, `font/woff2`.  |
| `POST /uploads/complete` | Validates the stored object and registers it. Optional `tags`.                   |
| `PUT /:fontId/tags`      | Replaces the tags of an uploaded font: `modern`, `clean`, `educational`.         |
| `GET /:fontId/file`      | `{url, expiresInSeconds, mimeType, sha256}`: a temporary signed GET. Any member. |

`fontId` is a UUIDv7 for an uploaded font. A default font has a fixed name: `cairo`, `inter`,
`montserrat` or `noto-sans-arabic`.

`complete` runs the validation and answers when it ends (about a second). The same source file
returns the font that is already registered, with its current tags. Failures:

- 409: the stored object is missing or does not match the declaration.
- 422: the font was refused. The body is `{statusCode, message, code}`; the codes and messages are
  `FONT_REJECTION_MESSAGES` in `packages/domain/src/modules/assets/font.ts`. The upload is deleted.
- 503: no validation slot is free for this account, or the validation passed its deadline. Neither is
  a verdict on the font. The upload is kept, so the request can be repeated.

The signed PUT fixes the declared byte size, so storage refuses a body of another size. The browser
sets `Content-Length` itself.

If the signed PUT answers 412, the same file is already waiting. Call `complete`.

## Font fields

- `family`: typographic family (name ID 16), else family (name ID 1).
- `weights`: CSS weights. A static font has one. A variable font lists every hundred that its
  `wght` axis reaches; one file covers them all.
- `styles`: `normal`, `italic`, `oblique`. A `slnt` or `ital` axis adds the style it reaches.
- `scripts`: ISO 15924 codes from the character map. A script counts only when the font maps every
  letter of its basic alphabet to a real glyph. Fonts that map most letters to one placeholder
  glyph do not count.
- `supportsArabic`: `scripts` contains `Arab`. It needs U+0621–U+063A and U+0641–U+064A, and joining:
  the `init`, `medi` and `fina` features for the script HarfBuzz selects, or the whole presentation
  form range U+FE80–U+FEF4. A font with unjoined letters is not reported as Arabic. Diacritics and
  Arabic-Indic digits are not required, so US-407 must still check glyph coverage per text.
- `licenseDescription`, `licenseUrl`: name IDs 13 and 14. The font's author wrote them. They are
  plain text and an HTTP(S) link, and they are not a verified grant.

## Storage

| Key                                              | Content                                         |
| ------------------------------------------------ | ----------------------------------------------- |
| `projects/<project>/fonts/quarantine/<sha256>`   | The upload. No route signs a GET for it.        |
| `projects/<project>/fonts/sha256/<sha256>.<ext>` | The rewritten font: uncompressed TTF or OTF.    |
| `fonts/default/<sha256>.ttf`                     | A default font. The API copies it on first use. |

A rejected font has no row, no registry key and no signed URL. The `fonts` table has a row only for
a rewritten font, and a trigger keeps everything except the tags unchanged. An upload that is never
completed stays in quarantine, as an uncompleted single-PUT media upload does.

## Validation

`packages/font-core` accepts a font in these steps and refuses it at the first failure:

1. Size at most 8 MiB. The signature is TTF, OTF or WOFF2 and matches the declared type.
   Collections, WOFF 1 and Apple `true` fonts are refused.
2. WOFF2: the directory may declare at most 16 MiB. The Brotli stream is decompressed with the
   declared size as a hard output limit and must fill it exactly. Only then does the decoder run.
3. Container: at most 64 tables, in order, aligned, inside the file, listed once, not overlapping,
   each matching its checksum.
4. Required tables, names, axes and character map are read with bounds checks. Limits come before the
   work: 4,096 name records with 1 MiB of text in total, 64 character map encodings, and 2,228,224
   mapped characters over all of them.
5. Every glyph outline is walked. The font has TrueType or CFF outlines, not both.
   - TrueType: glyph offsets stay in order. Contour ends rise. Instructions, flags and coordinates
     fit the glyph. Component glyphs exist and never form a loop. A composite is at most 16 levels
     deep and expands to at most 1,024 components and 65,535 points.
   - CFF and CFF2: every charstring is executed without drawing. Operand counts, the stack,
     subroutine calls (10 deep), hint masks and variation blends must be valid. A font can execute
     at most 16,777,216 operators and numbers. `div` is the only arithmetic operator accepted.
6. HarfBuzz parses the tables and writes a new font. Only 28 known tables are kept. TrueType
   bytecode, SVG, bitmaps, AAT tables, signatures and unknown tables are dropped. A required or
   `fvar` table, or a layout table with lookups, that HarfBuzz cannot parse refuses the font.
7. The new font passes steps 3 to 5 again, and each glyph has as many contours as before, so a glyph
   that HarfBuzz emptied refuses the font. The metadata is read from the new font.

HarfBuzz copies the deltas in `gvar` without checking each one, and an accented CFF glyph (`endchar`
with four operands) can name a character that the font does not have.

Each validation runs in its own thread with no environment, a 128 MiB JavaScript heap and a
10-second deadline. HarfBuzz is a WebAssembly module with no imports and a fixed 65 MiB memory, so a
fault in it cannot reach the process, files or the network. Two validations run at once and eight
wait. One account runs one at a time and has at most two waiting. Chromium's own OpenType Sanitizer still checks each font it loads.

## Dependency decision

The roadmap names the OpenType Sanitizer (OTS). It has no maintained npm or WebAssembly package, and
building it would add a native binary. The approved alternative is a full parse with strict limits
and re-serialization:

| Package            | License | Use                                                                  |
| ------------------ | ------- | -------------------------------------------------------------------- |
| `harfbuzzjs` 1.6.4 | MIT     | Official HarfBuzz build. Only `harfbuzz-subset.wasm` is loaded.      |
| `wawoff2` 2.0.1    | MIT     | Google's WOFF2 decoder as WebAssembly. Runs only after step 2 above. |

Both are pinned exactly and run no install script. `harfbuzzjs` has no dependencies; `wawoff2` depends
on `argparse`, which the lockfile already had, for its command line only. OSV listed no advisory for
either npm package on 2026-12-23. HarfBuzz itself has had CVEs in its native code; the WebAssembly
sandbox and the limits above contain that class of fault.

`harfbuzzjs` is released by the HarfBuzz project, most recently in October 2026. `wawoff2` is stable
but quiet: its last release is from January 2022. It is used widely, and its output is still treated
as hostile and goes through steps 3 to 7. `woff2-encoder` wraps the same decoder and had a stable
release in 2025, but it is ESM only and the repository's dependency check cannot resolve it.
`fontkit` and `opentype.js` do not write back a complete font with its layout and variation tables.

## Default fonts

The files are the unmodified variable fonts of the Google Fonts repository at commit
`ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9`, which is the publishing channel of all four projects.
Each directory in `packages/font-core/assets/` also has the font's `OFL.txt`. All four are SIL Open
Font License 1.1. One variable file per family is 3.1 MB in total and covers every weight; static
files for weights 400 to 900 alone would be 24 files.

The base URL is `https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/`.

| Font             | Path below the base URL                        | Weights  | SHA-256                                                            |
| ---------------- | ---------------------------------------------- | -------- | ------------------------------------------------------------------ |
| Cairo            | `cairo/Cairo[slnt,wght].ttf`                   | 200–1000 | `667c987182391c91f4e57a2f455b1794fb5e3ee6ca4ef3383e86bb690fa9c964` |
| Inter            | `inter/Inter[opsz,wght].ttf`                   | 100–900  | `29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031` |
| Montserrat       | `montserrat/Montserrat[wght].ttf`              | 100–900  | `0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7` |
| Noto Sans Arabic | `notosansarabic/NotoSansArabic[wdth,wght].ttf` | 100–900  | `63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e` |

| License file             | SHA-256                                                            |
| ------------------------ | ------------------------------------------------------------------ |
| `cairo/OFL.txt`          | `a4554e1799d42e1405924b61eb0e0722ae1623b1f1f07f995348f96c496362a9` |
| `inter/OFL.txt`          | `5b9321a4298cfeb6b34354164a1c3afc3db114569984c502b9b35d988fd58c57` |
| `montserrat/OFL.txt`     | `8b7141c03fa4f8d44e6345d5d4931709290f0f67875e452e95ac1fd3a027802e` |
| `notosansarabic/OFL.txt` | `07fc70bfeb985cc1a87a8587d0a0c80bab11c86c9dc3fd95b6f0cb332f983e96` |

Noto Sans Arabic is the fallback for Arabic text (`arabicFallback`). Montserrat and Inter are upright
only. To update a font, replace the file and its license, then the entry in
`packages/font-core/src/bundled.ts` and these tables. A test compares the manifest with the files.

## Render worker

`RenderFonts.stage` in `workers/render-worker/src/infrastructure/font-staging.ts` puts up to eight
fonts into a render workspace. It selects rows by the Job's Project, signs a 60-second GET for each
object, refuses redirects, and checks size and SHA-256 before it writes a file. Default fonts come
from the worker image. The render contract has no font field yet, so no render calls it: US-407 adds
the selection, the executor's staged-font check and the `@font-face` binding.

## Browser preview

A page that uses the signed URL in `@font-face` makes a cross-origin GET. The object store must allow
GET for the web origin, and the page's `font-src` must allow the object store. The deployed CORS
policy is documented for PUT only (`docs/operations/seaweedfs-object-storage.md`). US-408 must
confirm both.
