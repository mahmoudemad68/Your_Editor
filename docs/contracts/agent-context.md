# Prompt registry and safe context substrate

Issue #83 implements US-302 and US-304 for future planner composition. It does
not enable US-301/305, call a provider, execute a tool, or alter AgentRun events.
Production still stops at Planning with `PLANNER_NOT_CONFIGURED`. No provider
key is needed. CP1 is NOT_VERIFIED, CP2 NOT_MET, Tiny Arabic NOT_QUALIFIED.

## Reviewed prompt assets

`prompts/<id>@<semantic-version>.prompt` contains LF text: `---`, a single compact
JSON front-matter line, `---`, and a bounded plain-text body. The metadata schema
is [prompt-metadata.schema.json](prompt-metadata.schema.json), version 1.0.0.
Compact JSON is required so duplicate keys and noncanonical numeric spellings
cannot be hidden by the JSON parser. Names, versions, fields and features are
strictly allowlisted. There is no YAML execution, include, expression, callback,
environment expansion, arbitrary path or runtime download.

Author changes by adding a new pinned version and reviewing purpose, variable
types/trust, wording and tests. Do not overwrite an existing released version.
An intentional behavior change requires a new version. Existing pins remain
explicit; there is no `latest` default. Body placeholders are exactly `{{name}}`;
single JSON braces are literal. Undeclared, unknown, mistyped or missing required
variables fail with bounded errors. Optional absent values are explicit; trusted
enum variables admit only reviewed strings. All creator/transcript text is data.

`PromptRegistry.load(id, version).render(variables)` returns immutable instructions,
separate untrusted variables and ID/version/template SHA-256/rendering provenance.
The template hash covers exact UTF-8 file bytes. Untrusted values never interpolate
into instructions: placeholders become fixed data references. `isolatedJson` quotes
data and escapes angle brackets, ampersands and bidi controls. Delimiters in data
cannot create a second system/developer field. This structural boundary is not a
claim that an LLM will resist all persuasion; ToolExecutor must still authorize
every future call. Registry templates are deployment-owned code, never user input.

File loading uses fatal UTF-8 decoding and hashes the original byte buffer. Invalid
sequences are rejected as `bundle_unavailable`; they cannot become replacement
characters with different hash provenance. Direct string or byte-buffer templates
reject malformed encoding as `invalid_template`. Lone UTF-16 surrogates are rejected
before string encoding; parsed metadata remains under the strict existing schema.
Valid bilingual text, paired emoji and genuinely encoded U+FFFD remain valid. BOM
and CRLF rejection remain unchanged. Accepted strings must round-trip losslessly to
UTF-8, and input byte buffers are copied so later mutation cannot change provenance.

The build validates and packages assets into agent-core's `dist/prompts`. Docker
builds copy the source assets. The production agent-image gate loads the deployed
registry offline/non-root/read-only and verifies absent bundles fail closed. A
targeted AST lint rejects long prompt-bearing literals in agent/API production
code; it excludes UI copy, test fixtures, generated clients and dependencies.

No current AgentRun has rendered a prompt. Future planner integration must record
the returned provenance with its actual decision receipt; it must not manufacture
an existing prompt-use event or actual provider usage.

## Context authority and compatibility

`buildAgentContext(source, registry, request)` is a narrow typed library interface,
not a new public route or tool. It returns a discriminated success or bounded
failure. Actor identity must come from the existing authenticated server boundary.
`PostgresAgentContextSource` checks current membership, run ownership and project,
locks membership/project/run/media rows for the read transaction, and uses the
run's durable original Timeline snapshot/hash. It never loads the mutable Timeline
for context or changes state. A changed expected version fails as `stale_source`.
Revocation/deletion serializes against protected reads. A later planner must again
check session, membership, current source and generation at every decision/effect;
a context is not a lasting access grant.

Only snapshot source assets in that project can be included. Persisted analysis
must match the asset hash, identity and duration. MediaAnalysis 1.0/1.1/1.2 parsers
remain unchanged. Every source document and exact original Timeline is hashed.
Missing/failed sections report unavailable with safe reason codes. A measured audio
section without a silence result is marked `silence: "not_measured"`, so an empty list
is not read as proof that nothing is silent; only measured
speech, acoustic silence, scenes and face observations enter data. No synthetic
scores, annotations or multilingual labels are introduced. Acoustic silence never
authorizes automatic cuts, and is distinct from NON_SPEECH.

Tool pins and creativity restrictions are trusted composition policy. A pinned tool that the
[creativity level](../security/agent-security-model.md#creativity-level) of the run does not allow is
left out. Names,
versions, parameter schemas, relational validation rules and fingerprints come
from the existing ToolRegistry; each candidate is checked through the existing
PostgresToolAuthority. The output is their intersection, not permissions extracted
from descriptions or creator text. This initial substrate binds timeline-resource
tools only. Context contract v1 accepts only the complete reviewed SDK manifests
for `editing.trim-video@1.0.0`, `editing.split-video@1.0.0`,
`editing.remove-ranges@1.0.0`, `editing.select-highlights@1.0.0`,
`editing.reframe-video@1.0.0`, `editing.add-caption@1.0.0`,
`editing.update-caption-style@1.0.0`, `editing.mix-audio@2.0.0` and
`editing.set-font-role@1.0.0`, including their registered identity, permission set and parameter schemas. A non-timeline,
unreviewed or altered pin rejects the entire policy deterministically with
`invalid_policy`; mixed valid/invalid pins never return partial authority. Manifest
descriptions and caller text do not determine resource scope. A new manifest/version
requires explicit scope review before this allowlist grows. Empty or role-denied
sets remain empty. There is no SDK execution or
EditCommand in context generation. Normal ToolExecutor checks remain mandatory.

## Fonts (US-407)

`source.fontRoles` gives the font ID of each role (`captions`, `titles`, `keywords`, `metadata`), or
null for the font of the renderer. `untrustedData.selection.fonts` lists the fonts that the AI
may use in the project: ID, origin (`project` or `default`), family, scripts, weights, styles and tags. Assigned
fonts come first, then the 124 newest fonts of the project, then the default fonts. A small budget
omits fonts from the end, and `truncation.fonts` counts them.

The rows are read in the same transaction as the timeline, and the list is part of `inputSha256`. An
upload chooses its family name, so the name is untrusted data and is redacted like other text. File
name, licence text, licence link, storage key and hashes are left out. When a
person saved a font choice (US-408), the list has only those fonts, default fonts too. Without one it
has every validated font of the project and every default font. An ID in `source.fontRoles` can be
missing from the list: a role keeps a font that was unticked later. See
[Fonts the AI may use](font-registry.md#fonts-the-ai-may-use).

## Remembered style (US-409)

`untrustedData.creativeMemory` holds the [style that the project remembers](creative-memory.md): the
revision, the timeline hash it was written for and the remembered fields, or null. The row is read in
the same transaction as the timeline and is part of `inputSha256`. The memory is at most a few
kilobytes and is never truncated, because a context without the style would let a long edit drift. A
stored memory that does not match its schema fails the build with `invalid_input`. The preferences of
the user are text that a person wrote, and they are redacted like other text.

Every untrusted text in the context first loses the
[characters that a reader does not see](creative-memory.md#hidden-characters), so nobody can hide an
instruction or a credential in them. The stored text does not change.

## Sanitation policy

`sanitationPolicy` in the serialized context names the rules that made its text safe: which hidden
characters go, which credentials are redacted and what is left out. The value is `SANITATION_POLICY`
in `packages/agent-core/src/context.ts`. **Raise it with every change of these rules.** The prompt
version does not show such a change, because the prompt can stay the same.

- The field is part of the bytes that `contextSha256` covers and of the token estimate. The summary
  has a copy.
- A run that continues uses its frozen context only when both have exactly the current value. The
  check comes after the authorization, the two hash comparisons and the comparison of the prompt, and before any
  stored reply is used or a model is called. A missing, malformed, older or unknown value stops the
  run with `PLAN_INVALID`. This includes every context from before the field.
- An old context is never relabelled, hashed again or built again. The creator starts a new run.
- The planner of a general run sees the value, because it gets exactly the hashed bytes. It is a
  constant of the code beside `untrustedData`: it says nothing about the project, and no check reads
  it from a reply. The readings of short-form and revision runs and the scores do not contain it.

After the cleaning, a text can have [no visible content](creative-memory.md#hidden-characters) left.
A request without content fails the build with `invalid_input`. An optional text is left out: the
preferences, the family name of a font, and the text of a transcript segment or a word, which keeps
its index and times. The text of a clip is then null.

## Budget, source coordinates and privacy

The deterministic estimator is UTF-8 bytes plus 256 framing units. It is a
conservative estimate for byte-based tokenization, not a provider tokenizer or
actual measured usage. Effective allowance is context window minus reserved response
and tool margins. Future model adapters must independently verify their tokenizer.
The final serialized envelope, instructions, tools, references and omission metadata
are included in this check. If mandatory headers cannot fit, the build fails.

Remaining allowance uses fixed priority shares: Timeline 20%, transcript 45%, speech
10%, silence 5%, scenes 10%, faces 5%, fonts 5%. Selection is deterministic and prefix-oriented;
unused shares are not reassigned. Transcript excerpts retain original segment/word
indices, unchanged measured microsecond intervals and confidence, in groups of at
most 16 words. Excerpt grouping is context-only and never rewrites a transcript.
Oversize units are explicitly omitted, never cut through a lexical/time unit. Each
unit is bounded to 4096 encoded bytes. Creator fields are at most 4096 bytes each.
At most 16 source assets, 4096 clips, 32 tools, 8MiB per document, 600000 hash nodes
and a 262144-unit context window are accepted; invalid/oversize input fails closed.

Omission counts, first missing category index, original word indices, input hashes
and timecodes support future authorized retrieval. `executionAvailable=false`
explicitly identifies references; `get_transcript_range` is not implemented or
advertised as live. Timeline IDs, clip IDs, source in/out coordinates and rational
frame rate are preserved exactly; no conversion to floating-point seconds occurs.

Output is privileged bounded context, never an audit payload. Do not log it.
Only the returned allowlisted summary/provenance is suitable for later audit use.
Filenames, storage keys, arbitrary media metadata and raw errors are excluded.
Credential/URL-looking text is defensively redacted in data, with the immutable
original input hash retained. This cannot identify every arbitrary secret: secret
material must never be supplied to content fields. Existing artifact auditing and
security review still apply. Security-sensitive review is required for the template,
untrusted-data, permission-filtering and context/redaction boundaries before merge.

## Qualification

Portable tests cover pinned templates, missing variables, injection-like input,
hour-long bilingual data, deterministic hashes, strict budgets, whole-unit truncation,
historical analysis versions, invalid sources and safe errors. Constructed fixtures
are not independent speech ground truth or provider qualification.

The real PostgreSQL/API lifecycle suite additionally persists MediaAnalysis, reads
the original AgentRun snapshot, checks actual Tool SDK permissions and zero new
tool/audit effects, tests foreign/revoked identities and preserves existing lifecycle
recovery. The production image probe and exact-head CI/Walking Skeleton/Supply Chain
remain mandatory. The final handoff records actual executed results separately from
these executable test definitions. Independent QA is assigned separately.

## Independent QA informational risks — unchanged by F1/F2 repairs

- **P12 / O1:** The AST prompt lint is a heuristic. Alternate names such as
  `SYSTEM_PROMPT`/`agentPrompt`, concatenation, array joins, reassignment, role
  indirection/type assertions and provider-shaped calls can evade it. It is not
  a security boundary or exhaustive prompt-use detector.
- **IMG04 / O2:** The loader has no separately pinned expected bundle hash. A
  test-only replacement bundle with the same valid metadata can load and will
  report its changed byte hash. Trust still rests on reviewed source and the
  immutable production image, not tamper-proof filesystem attestation.
- **O3:** Context processing remains synchronous and repeatedly serializes the
  envelope while PostgreSQL share locks are held. Independent QA measured
  0.41–0.74 seconds for 60-minute/262k contexts and 0.72–1.13 seconds for 4096
  clips in its runner profile. These observations indicate a future concurrency
  risk, not universal latency guarantees. No optimization or cap relaxation is
  claimed by these repairs.
- **O4:** Redaction remains best-effort. Content split across separate words,
  such as a credential scheme followed by a separate value, can survive
  per-word filtering. This repair does not claim multiword detection or stronger
  secret protection. Do not feed sensitive material into content fields or log
  raw contexts; normal artifact controls and security review remain required.
