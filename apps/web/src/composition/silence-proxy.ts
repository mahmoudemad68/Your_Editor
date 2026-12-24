import { isMicrosecondString } from "../contracts/capability-outcome";
import type { SilenceCut, SilenceProposal, SilenceReceipt } from "../silence-contract";

type Route =
  | { kind: "proposal"; path: string; clipId: string }
  | { kind: "history" | "apply" | "undo"; path: string };
type Row = Record<string, unknown>;

const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const hash = (value: unknown): value is string =>
  typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const row = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The four silence routes of one timeline, or null. The query is rebuilt from checked values. */
export function silenceRoute(request: Request, parts: readonly string[]): Route | null {
  const [timeline, resource, target, action] = parts;
  if (!uuid(timeline) || resource !== "silence-removals") return null;
  const path = `timelines/${timeline}/silence-removals`;
  const get = request.method === "GET";
  if (parts.length === 2) return { kind: get ? "history" : "apply", path };
  if (parts.length === 4 && uuid(target) && action === "undo" && !get)
    return { kind: "undo", path: `${path}/${target}/undo` };
  if (parts.length !== 3 || target !== "proposal" || !get) return null;
  const query = new URL(request.url).searchParams;
  const names = [...query.keys()];
  const clipId = query.get("clipId"),
    paddingUs = query.get("paddingUs");
  if (
    names.some((name) => name !== "clipId" && name !== "paddingUs") ||
    new Set(names).size !== names.length ||
    !uuid(clipId) ||
    (paddingUs !== null && !isMicrosecondString(paddingUs))
  )
    return null;
  return {
    kind: "proposal",
    path: `${path}/proposal?${new URLSearchParams({ clipId, ...(paddingUs === null ? {} : { paddingUs }) }).toString()}`,
    clipId,
  };
}

function span(value: unknown) {
  if (!row(value) || !isMicrosecondString(value.startUs) || !isMicrosecondString(value.endUs))
    throw new Error("Invalid silence range");
  if (BigInt(value.startUs) >= BigInt(value.endUs)) throw new Error("Invalid silence range");
  return { startUs: value.startUs, endUs: value.endUs };
}

function cut(value: unknown): SilenceCut {
  if (!row(value) || !hash(value.id)) throw new Error("Invalid silence cut");
  const level = value.loudestRmsDbfs;
  if (level !== null && typeof level !== "number") throw new Error("Invalid silence level");
  return {
    id: value.id,
    timeline: span(value.timeline),
    source: span(value.source),
    silence: span(value.silence),
    loudestRmsDbfs: level,
  };
}

function proposal(data: unknown, timeline: string, clipId: string): SilenceProposal {
  if (
    !row(data) ||
    data.mode !== "creator-reviewed" ||
    data.timelineId !== timeline ||
    data.clipId !== clipId ||
    !hash(data.stateSha256) ||
    !hash(data.analysisSha256) ||
    !isMicrosecondString(data.paddingUs) ||
    !Array.isArray(data.cuts) ||
    data.cuts.length > 100 ||
    !count(data.remaining)
  )
    throw new Error("Invalid silence proposal");
  return {
    mode: data.mode,
    timelineId: timeline,
    clipId,
    stateSha256: data.stateSha256,
    analysisSha256: data.analysisSha256,
    paddingUs: data.paddingUs,
    cuts: data.cuts.map(cut),
    remaining: data.remaining,
  };
}

function receipt(value: unknown): SilenceReceipt {
  if (
    !row(value) ||
    !uuid(value.id) ||
    (value.status !== "committed" && value.status !== "undone") ||
    typeof value.createdAt !== "string" ||
    Number.isNaN(Date.parse(value.createdAt)) ||
    !count(value.cutCount) ||
    !isMicrosecondString(value.removedUs) ||
    typeof value.undoable !== "boolean"
  )
    throw new Error("Invalid silence history");
  const { id, status, createdAt, cutCount, removedUs, undoable } = value;
  return { id, status, createdAt, cutCount, removedUs, undoable };
}

/** Closed view of an API answer. The caller has already checked the identity of a timeline. */
export function silenceAnswer(route: Route, timeline: string, data: unknown): unknown {
  if (route.kind === "proposal") return proposal(data, timeline, route.clipId);
  if (route.kind === "history") {
    if (!Array.isArray(data) || data.length > 100) throw new Error("Invalid silence history");
    return data.map(receipt);
  }
  const saved = data as Row;
  const state = { timeline: saved.timeline, stateSha256: saved.stateSha256 };
  if (route.kind === "undo") return state;
  const { commandId, cutCount, removedUs } = saved;
  if (!uuid(commandId) || !count(cutCount) || !isMicrosecondString(removedUs))
    throw new Error("Invalid silence edit");
  return { ...state, commandId, cutCount, removedUs };
}
