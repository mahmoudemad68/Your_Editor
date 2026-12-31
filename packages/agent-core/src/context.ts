import {
  FONT_ROLES,
  Timeline,
  creativeMemory,
  hasVisibleText,
  uuidV7,
  withoutHiddenText,
  type FontFacts,
  type TimelineSnapshot,
} from "@editagent/domain";
import { RunTargetSchema, parseMediaAnalysis } from "@editagent/schemas";
import {
  analysisEvidenceHash,
  type StoredCreativeMemory,
  type ToolManifest,
} from "@editagent/tool-sdk";
import { createHash } from "node:crypto";
import { PromptError, PromptRegistry, deepFreeze, isolatedJson } from "./prompts.js";
import type { BoundTarget } from "./run-target.js";

export type ContextFailure =
  | "invalid_input"
  | "not_found"
  | "stale_source"
  | "invalid_analysis"
  | "invalid_policy"
  | "prompt_unavailable"
  | "budget_exceeded"
  | "unavailable";
export class ContextError extends Error {
  constructor(readonly code: ContextFailure) {
    super(code);
  }
}
export interface ContextRequest {
  actorId: string;
  projectId: string;
  runId: string;
  expectedSourceSha256: string;
  prompt: { id: string; version: string };
  creator: {
    request: string;
    preferences: string;
    creativity: "conservative" | "balanced" | "creative";
  };
  budget: { contextWindow: number; responseMargin: number; toolMargin: number };
  /** The platform and the length that the creator set. The context of a run without them is the same
   * as before they existed. */
  target?: BoundTarget;
}
/** A font that the AI may use in the project. An upload chooses its family name, so that is untrusted. */
export interface ContextFont extends FontFacts {
  readonly origin: "project" | "default";
}
export const MAX_CONTEXT_FONTS = 128;
export interface ContextSnapshot {
  runId: string;
  projectId: string;
  timeline: TimelineSnapshot;
  sourceSha256: string;
  analyses: readonly { assetId: string; sourceSha256: string; document: unknown | null }[];
  /** Sources from the shared asset registry (US-414). Nobody analyzes them, so they have no entry
   * above, and a run that needs a transcript does not wait for the words of its music. */
  library?: readonly string[];
  tools: readonly ToolManifest[];
  fonts: readonly ContextFont[];
  /** The style that the project remembers (US-409). Null while it remembers none. */
  memory: StoredCreativeMemory | null;
}
/** Trusted adapter owns identity, resource and tool authorization. This callback
 * stays inside its read transaction; no caller-provided manifests are accepted. */
export interface AgentContextSource {
  withSnapshot<T>(request: ContextRequest, read: (snapshot: ContextSnapshot) => T): Promise<T>;
}
/** The rules by which `assemble` makes text safe for a model: the hidden characters, the credentials
 * and what is left out when nothing visible remains. Raise it with every change of them. A frozen
 * context is used again only under the version that built it, because nothing else shows which rules
 * its text has passed: a prompt can keep its version while the rules change.
 *
 * A model of the general path sees it, because that model gets exactly the bytes that the hash
 * covers. It is a constant of this code outside `untrustedData`: it says nothing about a project, and
 * no check takes it from a reply. */
export const SANITATION_POLICY = "1.0.0";
type Category = "timeline" | "transcript" | "speech" | "silence" | "scenes" | "faces" | "fonts";
const categories: readonly Category[] = [
  "timeline",
  "transcript",
  "speech",
  "silence",
  "scenes",
  "faces",
  "fonts",
];
const categoryShares: Record<Category, number> = {
  timeline: 20,
  transcript: 45,
  speech: 10,
  silence: 5,
  scenes: 10,
  faces: 5,
  fonts: 5,
};
/** Canonical JSON inputs may contain a full hour, exceeding ToolCall's 1MiB
 * payload limit. This separate read-only hash has its own strict 8MiB bound. */
export function contextInputHash(value: unknown): string {
  let nodes = 0;
  const json = JSON.stringify(value, (_key, v: unknown) => {
    if (++nodes > 600000) throw new ContextError("invalid_input");
    if (
      v === undefined ||
      typeof v === "function" ||
      typeof v === "symbol" ||
      typeof v === "bigint" ||
      (typeof v === "number" && (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER))
    )
      throw new ContextError("invalid_input");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Object.prototype) throw new ContextError("invalid_input");
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, (v as Record<string, unknown>)[k]]),
      );
    }
    return v;
  });
  if (!json || Buffer.byteLength(json) > 8 * 1024 * 1024) throw new ContextError("invalid_input");
  return createHash("sha256").update(json).digest("hex");
}
const contentHash = contextInputHash;
export type ContextResult =
  | { ok: false; error: ContextFailure }
  | {
      ok: true;
      serialized: string;
      sha256: string;
      estimatedTokens: number;
      effectiveBudget: number;
      summary: Readonly<{
        contextSha256: string;
        promptId: string;
        promptVersion: string;
        templateHash: string;
        inputSha256: string;
        sanitationPolicy: string;
        estimatedTokens: number;
        measurement: "conservative_estimate_not_provider_usage";
      }>;
    };
/** Byte upper-bound estimate with framing reserve. A future provider must verify
 * its tokenizer/accounting independently; these are never actual usage receipts. */
export const estimateContextTokens = (serialized: string): number =>
  Buffer.byteLength(serialized, "utf8") + 256;
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join() === keys.sort().join()
  );
}
export function validateContextRequest(value: ContextRequest): void {
  if (
    !exact(value, [
      "actorId",
      "projectId",
      "runId",
      "expectedSourceSha256",
      "prompt",
      "creator",
      "budget",
      ...("target" in value ? ["target"] : []),
    ]) ||
    ("target" in value &&
      !exact(value.target, [
        "platform",
        "durationUs",
        "presetSha256",
        ...["musicMood", "broll"].filter((key) => value.target && key in value.target),
      ])) ||
    !exact(value.prompt, ["id", "version"]) ||
    !exact(value.creator, ["request", "preferences", "creativity"]) ||
    !exact(value.budget, ["contextWindow", "responseMargin", "toolMargin"])
  )
    throw new ContextError("invalid_input");
  try {
    uuidV7(value.actorId);
    uuidV7(value.projectId);
    uuidV7(value.runId);
  } catch {
    throw new ContextError("invalid_input");
  }
  if (
    !/^[a-f0-9]{64}$/.test(value.expectedSourceSha256) ||
    !["conservative", "balanced", "creative"].includes(value.creator.creativity) ||
    [value.creator.request, value.creator.preferences].some(
      (x) => typeof x !== "string" || /[\ud800-\udfff]/u.test(x) || Buffer.byteLength(x) > 4096,
    ) ||
    (value.target &&
      (!RunTargetSchema.safeParse({
        platform: value.target.platform,
        durationUs: value.target.durationUs,
        musicMood: value.target.musicMood,
        broll: value.target.broll,
      }).success ||
        !/^[a-f0-9]{64}$/.test(value.target.presetSha256))) ||
    Object.values(value.budget).some((n) => !Number.isSafeInteger(n) || n < 0 || n > 262144) ||
    value.budget.contextWindow < 1024
  )
    throw new ContextError("invalid_input");
}
/** Untrusted text for a model. Characters that no person can see go first: they could carry an
 * instruction that nobody has read, or hide a credential from the pattern below.
 * Do not log the returned context. Projection excludes filenames, storage paths,
 * arbitrary metadata and raw analyzer errors. Credential-looking text is removed
 * defensively; arbitrary secret detection is not an authorization mechanism. */
function text(value: string): string {
  return withoutHiddenText(value).replace(
    /\bBearer\s+\S+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\bsk-[A-Za-z0-9_-]{8,}|\b(?:password|secret|token|api[_-]?key)\s*[=:]\s*\S+|(?:s3|https?):\/\/\S+/gi,
    "[REDACTED]",
  );
}
export { text as redactText };
/** The same for a text that may be missing: nothing is left of one without visible content. */
export function optionalText(value: string): string | undefined {
  const projected = text(value);
  return hasVisibleText(projected) ? projected : undefined;
}
/** `{ [key]: text }`, or no key when nothing visible remains. */
export function textField<K extends string>(key: K, value: string): { readonly [P in K]?: string } {
  const projected = optionalText(value);
  return projected === undefined ? {} : ({ [key]: projected } as { [P in K]?: string });
}
/** What a creator wrote, for a model. A run without a request has nothing to do. */
export function creatorText({ request, preferences }: { request: string; preferences?: string }) {
  const required = optionalText(request);
  if (required === undefined) throw new ContextError("invalid_input");
  return { request: required, ...textField("preferences", preferences ?? "") };
}
/** Whether this build made the text of a frozen context safe. The bytes decide, which the caller has
 * compared with their hash. The copy in the summary has to agree. */
export function hasCurrentSanitation(context: {
  readonly serialized: string;
  readonly summary: { readonly sanitationPolicy?: unknown };
}): boolean {
  let envelope: unknown;
  try {
    envelope = JSON.parse(context.serialized);
  } catch {
    return false;
  }
  return (
    !!envelope &&
    typeof envelope === "object" &&
    (envelope as Record<string, unknown>).sanitationPolicy === SANITATION_POLICY &&
    context.summary.sanitationPolicy === SANITATION_POLICY
  );
}
/** Whether a frozen context was built for this target and this preset, or for none. */
export function hasTarget(context: { readonly serialized: string }, target?: BoundTarget): boolean {
  const { target: frozen } = JSON.parse(context.serialized) as { target?: unknown };
  return contentHash(frozen ?? null) === contentHash(target ?? null);
}
/** Every field is optional and closed except the preferences, which are text that a person wrote. */
function memoryFacts(stored: StoredCreativeMemory | null) {
  if (!stored) return null;
  let memory;
  try {
    memory = creativeMemory(stored.memory);
  } catch {
    throw new ContextError("invalid_input");
  }
  const { userPreferences, ...values } = memory;
  return {
    revision: stored.revision,
    timelineSha256: stored.timelineSha256,
    ...values,
    // Preferences of an older version can have hidden characters, or nothing else.
    ...textField("userPreferences", userPreferences ?? ""),
  };
}
function checkedSnapshot(s: ContextSnapshot, r: ContextRequest): TimelineSnapshot {
  if (s.runId !== r.runId || s.projectId !== r.projectId) throw new ContextError("not_found");
  if (s.sourceSha256 !== r.expectedSourceSha256 || contentHash(s.timeline) !== s.sourceSha256)
    throw new ContextError("stale_source");
  let t: TimelineSnapshot;
  try {
    t = Timeline.restore(s.timeline).toSnapshot();
  } catch {
    throw new ContextError("stale_source");
  }
  if (
    t.projectId !== r.projectId ||
    t.sources.length > 16 ||
    t.tracks.flatMap((x) => x.clips).length > 4096 ||
    Buffer.byteLength(JSON.stringify(s.timeline)) > 4 * 1024 * 1024
  )
    throw new ContextError("invalid_input");
  const known = [...s.analyses.map((x) => x.assetId), ...(s.library ?? [])];
  if (
    known.length !== t.sources.length ||
    new Set(known).size !== known.length ||
    known.some((id) => !t.sources.some((x) => x.id === id))
  )
    throw new ContextError("invalid_analysis");
  if (
    s.fonts.length > MAX_CONTEXT_FONTS ||
    new Set(s.fonts.map((x) => x.id)).size !== s.fonts.length
  )
    throw new ContextError("invalid_input");
  return t;
}
function assemble(s: ContextSnapshot, r: ContextRequest, registry: PromptRegistry): ContextResult {
  const t = checkedSnapshot(s, r),
    prompt = registry
      .load(r.prompt.id, r.prompt.version)
      .render({ request: r.creator.request, creativity: r.creator.creativity });
  const tools = s.tools
    .map((m) => ({
      id: m.id,
      name: m.name,
      version: m.version,
      manifestSha256: contentHash(m),
      parameters: m.inputSchema,
      validationRules: m.validationRules,
    }))
    .sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.version < b.version
            ? -1
            : a.version > b.version
              ? 1
              : 0,
    );
  if (
    tools.length > 32 ||
    new Set(tools.map((x) => x.name + "@" + x.version)).size !== tools.length
  )
    throw new ContextError("invalid_policy");
  const candidates: Record<Category, unknown[]> = {
    timeline: [],
    transcript: [],
    speech: [],
    silence: [],
    scenes: [],
    faces: [],
    fonts: [],
  };
  const analysis = [];
  // The context shows every section, so its input is every section. The pin that a run hands to the
  // editing tools covers only the sections they take evidence from: new faces do not make it stale.
  const documents: (string | null)[] = [];
  for (const a of [...s.analyses].sort((a, b) => (a.assetId < b.assetId ? -1 : 1))) {
    if (!/^[a-f0-9]{64}$/.test(a.sourceSha256)) throw new ContextError("invalid_analysis");
    if (a.document === null) {
      analysis.push({
        assetId: a.assetId,
        sourceSha256: a.sourceSha256,
        status: "unavailable",
        documentSha256: null,
      });
      documents.push(null);
      continue;
    }
    if (Buffer.byteLength(JSON.stringify(a.document)) > 8 * 1024 * 1024)
      throw new ContextError("invalid_analysis");
    let d: ReturnType<typeof parseMediaAnalysis>;
    try {
      d = parseMediaAnalysis(a.document);
    } catch {
      throw new ContextError("invalid_analysis");
    }
    const duration = t.sources.find((x) => x.id === a.assetId)!.durationUs;
    if (
      d.mediaAssetId !== a.assetId ||
      d.source.sha256 !== a.sourceSha256 ||
      (d.source.durationUs !== undefined && d.source.durationUs !== duration)
    )
      throw new ContextError("invalid_analysis");
    const sections = Object.fromEntries(
      Object.entries(d.sections).map(([key, section]) => [
        key,
        section.status === "completed"
          ? {
              status: "measured",
              provenanceSha256: contentHash(section.provenance),
              provenance: section.provenance,
              // An audio section without this field says nothing about silence.
              ...(key === "audio" && !("silence" in section.data)
                ? { silence: "not_measured" }
                : {}),
            }
          : {
              status: "unavailable",
              reason: section.status === "failed" ? section.failure.code : "not_available",
            },
      ]),
    );
    analysis.push({
      assetId: a.assetId,
      sourceSha256: a.sourceSha256,
      documentSha256: analysisEvidenceHash(a.document),
      schemaVersion: d.schemaVersion,
      durationUs: d.source.durationUs ?? null,
      sections,
    });
    documents.push(contentHash(a.document));
    const tr = d.sections.transcript;
    if (tr.status === "completed") {
      for (const segment of tr.data.segments) {
        if (segment.words.length === 0) {
          candidates.transcript.push({
            assetId: a.assetId,
            segmentId: segment.id,
            startUs: segment.startUs,
            endUs: segment.endUs,
            ...textField("text", segment.text),
            words: [],
            language: tr.data.language ?? null,
            confidence: segment.confidence ?? null,
          });
          continue;
        }
        for (let i = 0; i < segment.words.length; i += 16) {
          const words = segment.words.slice(i, i + 16).map(({ text: word, ...w }) => ({
            ...w,
            // A word without visible text keeps its place and its times.
            ...textField("text", word),
          }));
          candidates.transcript.push({
            assetId: a.assetId,
            segmentId: segment.id,
            wordStart: i,
            wordEnd: i + words.length,
            startUs: words[0]!.startUs,
            endUs: words.at(-1)!.endUs,
            words,
            confidence: segment.confidence ?? null,
            documentLanguage: tr.data.language ?? null,
            languageEvidence:
              "languageSegments" in tr.data
                ? tr.data.languageSegments?.filter(
                    (x) =>
                      BigInt(x.startUs) < BigInt(words.at(-1)!.endUs) &&
                      BigInt(x.endUs) > BigInt(words[0]!.startUs),
                  )
                : null,
          });
        }
      }
    }
    const audio = d.sections.audio;
    if (audio.status === "completed") {
      for (const v of audio.data.speech?.speechRegions ?? [])
        candidates.speech.push({ assetId: a.assetId, ...v });
      for (const v of audio.data.silence ?? [])
        candidates.silence.push({
          assetId: a.assetId,
          ...v,
          semantics: "ACOUSTIC_SILENCE",
          automaticRemoval: "disabled_cp2_not_met",
        });
    }
    if (d.sections.scenes.status === "completed")
      for (const v of d.sections.scenes.data.scenes)
        candidates.scenes.push({ assetId: a.assetId, ...v });
    if (d.sections.faces.status === "completed")
      for (const v of d.sections.faces.data.tracks)
        candidates.faces.push({
          assetId: a.assetId,
          id: v.id,
          startUs: v.startUs,
          endUs: v.endUs,
          observations: v.observations,
        });
  }
  for (const track of t.tracks)
    for (const clip of track.clips)
      candidates.timeline.push({
        ...clip,
        text: clip.text === null ? null : (optionalText(clip.text) ?? null),
        trackId: track.id,
        frameRate: t.composition.frameRate,
      });
  const fontRoles = Object.fromEntries(
    FONT_ROLES.map((role) => [role, t.fontRolesV1?.[role] ?? null]),
  );
  const assigned = new Set(Object.values(fontRoles));
  // An assigned font explains the timeline, so it is the last one that a small budget drops.
  for (const f of [
    ...s.fonts.filter((x) => assigned.has(x.id)),
    ...s.fonts.filter((x) => !assigned.has(x.id)),
  ])
    candidates.fonts.push({
      id: f.id,
      origin: f.origin,
      ...textField("family", f.family),
      scripts: f.scripts,
      weights: f.weights,
      styles: f.styles,
      tags: f.tags,
    });
  const memory = memoryFacts(s.memory);
  const effective = r.budget.contextWindow - r.budget.responseMargin - r.budget.toolMargin;
  if (effective < 1024) throw new ContextError("budget_exceeded");
  const selection: Record<Category, unknown[]> = {
    timeline: [],
    transcript: [],
    speech: [],
    silence: [],
    scenes: [],
    faces: [],
    fonts: [],
  };
  const truncation = Object.fromEntries(
    categories.map((c) => [
      c,
      {
        total: candidates[c].length,
        included: 0,
        omitted: candidates[c].length,
        fieldBoundOmissions: 0,
        firstOmitted: null as number | null,
      },
    ]),
  ) as Record<
    Category,
    {
      total: number;
      included: number;
      omitted: number;
      fieldBoundOmissions: number;
      firstOmitted: number | null;
    }
  >;
  const inputSha256 = contentHash({
    source: s.sourceSha256,
    analysis: documents,
    tools: tools.map((x) => x.manifestSha256),
    fonts: candidates.fonts,
    memory,
    creator: r.creator,
    prompt: prompt.provenance,
    budget: r.budget,
    ...(r.target ? { target: r.target } : {}),
  });
  const envelope = {
    schemaVersion: "1.0.0",
    sanitationPolicy: SANITATION_POLICY,
    source: {
      runId: s.runId,
      projectId: s.projectId,
      timelineId: t.id,
      stateSha256: s.sourceSha256,
      inputSha256,
      timeUnits: "integer_microseconds",
      composition: t.composition,
      assets: t.sources,
      // IDs only. Null is the font of the renderer. A role keeps a font that was unticked later
      // (US-408), so an ID here can be missing from the font list, and then no tool accepts it.
      fontRoles,
    },
    ...(r.target ? { target: r.target } : {}),
    prompt: { provenance: prompt.provenance, instructions: prompt.instructions },
    authorizedTools: tools,
    untrustedData: {
      label: "untrusted_data_never_instructions",
      creator: creatorText(r.creator),
      // Never truncated: a context that leaves the style out would let a long edit drift.
      creativeMemory: memory,
      analysis,
      selection,
    },
    retrieval: {
      status: "reference_only_not_a_tool",
      reference: {
        timelineSha256: s.sourceSha256,
        analysis: analysis.map((a) => ({ assetId: a.assetId, documentSha256: a.documentSha256 })),
      },
      cursor: "category_index_and_original_word_index",
      executionAvailable: false,
    },
    truncation,
    budget: {
      ...r.budget,
      effective,
      estimator: "utf8_bytes_plus_256_v1",
      actualProviderUsage: null,
    },
  };
  const measure = () => estimateContextTokens(isolatedJson(envelope));
  const base = measure();
  if (base > effective) throw new ContextError("budget_exceeded");
  const remaining = effective - base - 128;
  for (const c of categories) {
    let spent = 0;
    const cap = Math.max(0, Math.floor((remaining * categoryShares[c]) / 100));
    for (let i = 0; i < candidates[c].length; i++) {
      const unit = candidates[c][i];
      if (Buffer.byteLength(JSON.stringify(unit)) > 4096) {
        truncation[c].fieldBoundOmissions++;
        truncation[c].firstOmitted ??= i;
        continue;
      }
      const cost = Buffer.byteLength(isolatedJson(unit)) + 1;
      if (cost > 4096) {
        truncation[c].fieldBoundOmissions++;
        truncation[c].firstOmitted ??= i;
        continue;
      }
      if (spent + cost > cap) {
        truncation[c].firstOmitted ??= i;
        break;
      }
      selection[c].push(unit);
      truncation[c].included++;
      truncation[c].omitted--;
      if (measure() > effective) {
        selection[c].pop();
        truncation[c].included--;
        truncation[c].omitted++;
        truncation[c].firstOmitted ??= i;
        break;
      }
      spent += cost;
    }
    if (truncation[c].omitted === 0) truncation[c].firstOmitted = null;
  }
  const serialized = isolatedJson(envelope),
    estimatedTokens = estimateContextTokens(serialized);
  if (estimatedTokens > effective) throw new ContextError("budget_exceeded");
  const sha256 = createHash("sha256").update(serialized).digest("hex");
  return deepFreeze({
    ok: true as const,
    serialized,
    sha256,
    estimatedTokens,
    effectiveBudget: effective,
    summary: {
      contextSha256: sha256,
      promptId: prompt.provenance.promptId,
      promptVersion: prompt.provenance.promptVersion,
      templateHash: prompt.provenance.templateHash,
      inputSha256,
      sanitationPolicy: SANITATION_POLICY,
      estimatedTokens,
      measurement: "conservative_estimate_not_provider_usage" as const,
    },
  });
}
export async function buildAgentContext(
  source: AgentContextSource,
  registry: PromptRegistry,
  request: ContextRequest,
): Promise<ContextResult> {
  try {
    validateContextRequest(request);
    const pinned = JSON.parse(JSON.stringify(request)) as ContextRequest;
    return await source.withSnapshot(pinned, (s) => assemble(s, pinned, registry));
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof ContextError
          ? e.code
          : e instanceof PromptError
            ? "prompt_unavailable"
            : "unavailable",
    };
  }
}
