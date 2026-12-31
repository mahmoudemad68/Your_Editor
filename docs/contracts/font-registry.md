# Font registry contract (US-406)

A Project's fonts are the default fonts plus the fonts its members uploaded. An uploaded font is
hostile input. It becomes a registry font only after it is validated and rewritten, and only the
rewritten bytes are ever served. Choosing a font for a text is described in
[Font roles](#font-roles-us-407). The font library and the choice of which fonts the AI may use are
US-408.

## HTTP API

All routes are under `/projects/:projectId/fonts` and need a signed-in member. A non-member, a
deleted Project and a font of another Project all get 404. Changes need an Owner or Editor; a
Viewer gets 403.

| Route                    | Result                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| `GET /`                  | The default fonts, then the Project's fonts in creation order.                   |
| `POST /uploads`          | A signed PUT, as for media uploads. MIME: `font/ttf` or `font/otf`.              |
| `POST /uploads/complete` | Validates the stored object and registers it. Optional `tags`.                   |
| `PUT /:fontId/tags`      | Replaces the tags of an uploaded font: `modern`, `clean`, `educational`.         |
| `GET /selection`         | `{fonts}`: the fonts the AI may use, or null when nobody chose. Any member.      |
| `PUT /selection`         | Replaces that choice. Body: `{fonts: [{fontId, roles}]}`.                        |
| `GET /:fontId/file`      | `{url, expiresInSeconds, mimeType, sha256}`: a temporary signed GET. Any member. |

`fontId` is a UUIDv7 for an uploaded font. A default font has a fixed name: `cairo`, `inter`,
`montserrat` or `noto-sans-arabic`.

`complete` runs the validation and answers when it ends (about a second). The same source file
returns the font that is already registered, with its current tags. Failures:

- 409: the stored object is missing or does not match the declaration.
- 422: the font was refused. The body is `{statusCode, message, code}`; the codes and messages are
  `FONT_REJECTION_MESSAGES` in `packages/domain/src/modules/assets/font.ts`. The upload is deleted.
  `POST /uploads` gives the same answer to the MIME types `font/woff` and `font/woff2`, and signs
  nothing. `complete` refuses those two types without reading storage.
- 429: the account asked for more than 40 validations in one minute, over all its Projects. The
  upload was not read.
- 503: no waiting place is free, none was reached within 30 seconds, or the validation passed its
  deadline. None is a verdict on the font. After a deadline, the same account cannot validate the same
  file for 60 seconds; then the next request is one new attempt.

A 429 and a 503 have `Retry-After` in seconds. The upload is kept, so the request can be repeated.

The web app has its own copy for each `code`, in English and Arabic, in
`apps/web/src/presentation/fonts/copy.ts`. It declares a WOFF or WOFF2 file as what it is, so the
answer of the API is what the person reads.

The signed PUT fixes the declared byte size, so storage refuses a body of another size. The browser
sets `Content-Length` itself.

If the signed PUT answers 412, the same file is already waiting. Call `complete`.

## Font fields

- `family`: typographic family (name ID 16), else family (name ID 1).
- `weights`: CSS weights. A static font has one, so every uploaded font has one. A variable default
  font lists every hundred that its `wght` axis reaches; one file covers them all.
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

1. Size at most 8 MiB.
2. The first four bytes are the signature of TTF (`0x00010000`) or OTF (`OTTO`) and match the declared
   type. The file name is never used. WOFF and WOFF2 are refused with `compressed_font_unsupported`
   (see below). Collections, Apple `true` fonts and everything else are `unsupported_format`.
3. Container: at most 64 tables, in order, aligned, inside the file, listed once, not overlapping,
   each matching its checksum.
4. The font is static (see below).
5. Required tables, names, axes and character map are read with bounds checks. Limits come before the
   work: 4,096 name records with 1 MiB of text in total, 64 character map encodings, and 2,228,224
   visits to mapped characters and variation selectors. Each encoding pays for its subtable, also
   when it shares it, and a selector counts even when it maps nothing.
6. Every glyph outline is walked. The font has TrueType or CFF outlines, not both.
   - TrueType: glyph offsets stay in order. Contour ends rise. Instructions, flags and coordinates
     fit the glyph. Component glyphs exist and never form a loop. A composite is at most 16 levels
     deep and expands to at most 1,024 components and 65,535 points.
   - CFF and CFF2: every charstring is executed without drawing. Operand counts, the stack,
     subroutine calls (10 deep) and hint masks must be valid. A font can execute at most 16,777,216
     operators and numbers. `div` is the only arithmetic operator accepted. The dictionaries can
     have at most 1 MiB in total. A dictionary that several font dictionaries name counts each time.
7. HarfBuzz parses the tables and writes a new font. Only 27 known tables are kept. TrueType
   bytecode, SVG, bitmaps, AAT tables, `STAT`, signatures and unknown tables are dropped. A required
   table, or a layout table with lookups, that HarfBuzz cannot parse refuses the font.
8. The new font passes steps 3 to 6 again, and each glyph has as many contours as before, so a glyph
   that HarfBuzz emptied refuses the font. The metadata is read from the new font.

Steps 5 to 8 share one work budget of 67,108,864 units; see "Work limits and fairness".

An accented CFF glyph (`endchar` with four operands) can name a character that the font does not have.

### No web fonts

WOFF and WOFF2 uploads are refused by their signature, before any decompression (Owner decision,
2026-12-24). A limit on the decompressed size does not limit the decoder's work: a legal 8 MB WOFF2
kept the Brotli decoder busy for 13 seconds, and Node cannot stop that native call at the deadline. No
code here decompresses a font. The person converts the font to TTF or OTF first. This replaces the
WOFF2 upload in the story text of US-406.

### Static fonts only

An uploaded font must be static. HarfBuzz copies variation data without a full check, and damaged
data makes every glyph fail at any weight but the default, so an upload with variation data is
refused with `variable_font_unsupported`, damaged or not. This holds without an `fvar` table too:

- any `fvar`, `gvar`, `avar`, `cvar`, `HVAR`, `VVAR`, `MVAR` or `VARC` table;
- a variation offset in `GDEF`, `GSUB`, `GPOS`, `BASE` or `COLR`;
- a variation store, `vsindex` or `blend` in `CFF2`.

A `STAT` table does not make a font variable (Owner decision, 2026-12-24). It names style axes and
holds no variation data, and tools that cut a static file from a variable font leave it in place: the
static files of Cairo, Inter, Roboto and most other Google Fonts families have one. The table is
dropped, whatever it contains. Nothing reads it, so it is never in a stored font, in the metadata or
in a renderer input. A static file that a tool made by only deleting the tables above, and that still
has a variation offset, is refused.

The one exception is a file with the SHA-256 of a default font below. Those four are variable,
reviewed and pinned, and the API and the render worker serve their original bytes. An upload of
exactly those bytes is accepted and lists all its weights. A name proves nothing: the same font with
one changed byte is refused.

### Work limits and fairness

Each validation runs in its own thread with no environment, a 128 MiB JavaScript heap and a
10-second deadline. At the deadline the thread is terminated, which also stops WebAssembly, and its
slot is free again. HarfBuzz is a WebAssembly module with no imports and a fixed 65 MiB memory, so a
fault in it cannot reach the process, files or the network. Threads share its compiled code only.

Counts and offsets in a font can name the same bytes any number of times, so a small file can ask for
minutes of work. One budget pays for all of it, and a font that spends it is refused with
`resource_limit_exceeded`. The count does not depend on the machine.

- Our own readers pay for each record, dictionary byte, charstring operator, contour, flag, component
  and mapped character that they visit, each time they visit it. The limits in steps 5 and 6 are parts
  of the budget.
- HarfBuzz pays for each loop iteration and function call, and for the bytes it copies. `metering.ts`
  adds this counter to the module when the process loads it, because a list of the tables that can
  share data would never be complete. It covers lookups, coverage lists, mark sets and colour paints
  without knowing them. The output is the same with and without the counter.
- Outside the budget are the checksums. Tables cannot overlap, so each byte is read once.

The whole budget takes about two seconds on the development host. The most expensive real font measured
(Noto Sans SC, OTF, 8.3 MB) uses 42% of it; the 19 others use less than 10%.

- Two validations run at once, at most one of them for one account.
- Accounts take turns. The next slot goes to the waiting account that used the least slot time lately;
  used time counts half after 30 seconds. With fonts of equal cost this is a round robin. A round
  robin that counts requests would give an account with slow fonts more time than one with quick fonts.
- 32 accounts can run or wait at once, and each can have five requests waiting. An account's extra
  requests never take the place of another account's first request.
- Only a reference waits. The upload is read when its turn comes, so at most two are read at once. A
  read that takes over 10 seconds gives 502.

These counts are in the memory of one API process. Two API replicas each allow the full amount and
forget it on a restart; a service-wide limit needs shared state. More than 32 hostile accounts at
once can still fill the waiting places, and registration is open. A font that reaches the deadline,
which should need an overloaded host, holds a slot for 10 seconds, and a changed copy of it is not in
the cooldown.

`tools/benchmarks/fonts/fairness.mjs` measures this: ten normal accounts, each with one upload every
two seconds, alone and then beside four accounts that keep slow or refused fonts waiting. It needs no
service.

Chromium's own OpenType Sanitizer still checks each font it loads.

## Dependency decision

The story text of US-406 names the OpenType Sanitizer (OTS). The implementation does not use it. OTS
has no maintained npm or WebAssembly package, and building it would add a native binary. HarfBuzz and
the validation above are used instead: a full parse with strict limits and re-serialization, with no
new native dependency.

| Package            | License | Use                                                             |
| ------------------ | ------- | --------------------------------------------------------------- |
| `harfbuzzjs` 1.6.4 | MIT     | Official HarfBuzz build. Only `harfbuzz-subset.wasm` is loaded. |

It is pinned exactly, runs no install script and has no dependencies. OSV listed no advisory for the
npm package on 2026-12-23. HarfBuzz itself has had CVEs in its native code; the WebAssembly sandbox
and the limits above contain that class of fault.

`harfbuzzjs` is released by the HarfBuzz project, most recently in October 2026. `fontkit` and `opentype.js` do not write back a complete font with its layout and variation tables.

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

## Fonts the AI may use

An Owner or Editor chooses the fonts of a Project that the AI may use (US-408). A Viewer can read the
choice. `project_font_selections` has one row for each Project that made a choice:

- No row: nobody chose, and every font is allowed, also fonts that are added later. `fonts` is null.
- A row: only the listed fonts are allowed. A font that is uploaded later is not. An empty list allows
  none, and the renderer then uses its standard font.

`roles` has any of `captions`, `titles`, `keywords` and `metadata`, the role names of US-407. It says
what the person has the font in mind for. It is a hint for the AI and never a permission. A font that
is unknown or belongs to another Project gives 404 for the whole request, and nothing is saved. The
last save wins.

**A selected font is an authorization rule for the agent.** The server applies it in three places.
What the page shows is no protection.

1. **Project fonts in the agent context.** `PostgresAgentContextSource` reads the selection once and
   selects only those rows, before the limit of 124 fonts. Otherwise newer fonts that are not selected
   could push out a selected one.
2. **Default fonts in the agent context.** They have no row in `fonts`. `allowedFonts(fonts, selection)`
   in `packages/domain` filters them by the same choice. The description of the font tool names no font.
3. **Tool authority.** A model can name a font that it was not given. `PostgresToolAuthority` checks the
   selection for every font that a call or a command names, default fonts too. A font that is not
   selected gets the same `denied` as an unknown font or a font of another Project.

The hints in `roles` are stored and shown, but the agent does not get them yet.

**A font that is unticked while a timeline uses it.** The timeline does not change:

- The role keeps its font. Renders still use it, and characters that it does not have still come from
  the fallback fonts. The renderer does not read the selection, so a video never changes its look, or
  fails, because somebody changed a tick box.
- The AI cannot assign the font again. Its next `set-font-role` with that font is `denied`, for every
  role. All other edits still work, and so does another font for the same role.
- Undo and redo can bring the assignment back. They restore an earlier state and choose nothing new.
- The agent context keeps the ID in `source.fontRoles`, because it describes the timeline. The font is
  not in the font list, so its name and other facts are not given.

To remove such a font from a timeline, assign another font to the role or undo the assignment. No page
and no agent run assigns fonts yet.

**Fallback fonts are not a choice of the AI.** The renderer draws characters that the font of a role
does not have with the default fonts, also when they are not selected. Without this, Arabic text would
be boxes in a Project that selected only an English font.

## Font roles (US-407)

A timeline can name one registry font for each role: `captions`, `titles`, `keywords` and `metadata`.
The assignment is `fontRolesV1`, for example `{"captions": "inter", "titles": "<font UUID>"}`. A
value is the name of a default font or the ID of a font of the Project, never a path, a URL or a
family name. A missing role uses the font of the renderer (DejaVu Sans).

The renderer draws captions and titles today. `keywords` and `metadata` are stored for later
elements and change no picture yet.

**Why on the timeline.** Undo, history and replay come from the command system. The render route and
the agent's render step already fence the timeline by its hash, so a render cannot use a font that
was chosen after it was requested. Render settings belong to one job and have no history.

`SetFontRole {role, fontId}` is an edit command with `schemaVersion` 6; its undo restores the previous
timeline. A document with an assignment has version 1.5.0: `project-v1_5`, `edit-history-v1_5` and
`edit-command-v6`. Documents without one keep their earlier version. A 1.5.0 document may also hold
an [audio mix](audio-mix.md). A mix without font roles stays 1.4.0, and an undo that removes the last
font role gives back the 1.4.0 document. A document with a [zoom](zoom.md) is 1.6.0, one with a
[component](components.md) is 1.7.0, one with [B-roll](broll.md) is 1.8.0, one with a
[transition plugin](transitions.md) is 1.9.0, and all of them keep their font roles.

**Tool.** `editing.set-font-role@1.0.0` returns a proposal with one command. The tool executor asks
the Project authority whether the AI may use the font in the Project
([Fonts the AI may use](#fonts-the-ai-may-use)), before it reserves anything and again for the
resulting command. Only a validated font has a row, so an upload that was refused or is still
waiting cannot be chosen. No API route offers the tool, and no agent run is granted it: see the
[agent security model](../security/agent-security-model.md). The agent context lists the fonts that
may be chosen and the current roles: see [agent context](agent-context.md).

## Fonts in a render

1. **Coordinator.** It takes the project fonts of the roles that have text from the timeline of the
   job. `RenderFonts` (`workers/render-worker/src/infrastructure/font-staging.ts`) selects their rows by
   the Job's Project, signs a 60-second GET for each object, refuses redirects, and checks size and
   SHA-256 before it writes a file. A font that is missing or belongs to another Project fails the job
   without a retry. The downloads use up the time limit of the render, not extra time.
2. **Workspace.** Project fonts count in the same 512 MiB as originals and proxies
   ([rendering](rendering.md#fonts-us-407)). There are at most two in a render today.
3. **Executor.** It derives the expected font IDs from the timeline again, and checks name, size, hash
   and total for every file. The render child repeats this. Default fonts are not staged. The child
   reads them from its image and checks their pinned hash.
4. **Coverage.** Before the browser starts, `planFontFaces` in `packages/font-core` reads the character
   map of each font with HarfBuzz and gives every character of every text to one font. The order is:
   the chosen font, Inter, Montserrat, Noto Sans Arabic, Cairo, DejaVu Sans. Without a chosen font,
   DejaVu Sans is first, so those renders do not change.
5. **Browser.** Each planned file becomes a `FontFace` whose `unicode-range` is its part of the plan.
   The first frame waits for all of them. A file that does not load fails the render.

Rules of the plan:

- A font draws a supported script (`Latn`, `Arab`, `Cyrl`, `Grek`, `Hebr`) only if the registry says
  that it supports the whole script. For Arabic this includes joined letters.
- All Arabic of a role comes from one font when any font of the order has all of it. Letters of two
  fonts do not join.
- A letter and its marks are never split between two fonts.
- Emoji stay in Noto Color Emoji.
- A character of a supported script that no font has, such as U+1D6F, fails the job without a retry.
  The reason is `render_text_glyphs_missing`. Other scripts, such as Chinese, are not checked. They
  are still drawn by whatever the browser finds, as before.

Fonts are drawn at weight 400. A font with a line height of its own is laid out with fixed line
metrics (110% above the baseline, 40% below), because an uploaded file can declare any value.

## Browser preview

The font library shows sample text in the stored file itself. It loads the signed URL with the
FontFace API, which makes a cross-origin GET without cookies. Two rules make this work, and both name
exact origins only:

- The object store answers with CORS headers for the origins in `AUTH_TRUSTED_ORIGINS`
  (`docs/operations/seaweedfs-object-storage.md`).
- The page policy is `font-src 'self' <origin of S3_PUBLIC_ENDPOINT>`. The web server reads the
  endpoint when it runs (`apps/web/src/composition/content-security-policy.ts`). Without it, only
  previews fail. The policy has no rule for other resource types.

The [composition preview](rendering.md#in-browser-preview) of the editor loads the chosen fonts the same
way, under the same two rules.

Until the file is loaded, and when it does not load, the library shows no sample text. Another font in
its place would look like a preview.
