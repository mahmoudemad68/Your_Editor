import { AgentError } from "./contracts.js";

/** In-process composition capability, never serialized or admitted over HTTP.
 * The process configuration boundary supplies these facts. Production composition
 * never creates this permit, even if replay-like fields appear in a request. */
export interface ControlledReplayPermit {
  readonly mode: "isolated-replay-v1";
}
/** The other in-process capability: the operator turned a planner on. It holds the hash of the one
 * provider profile that its runs may use. `planner.ts` issues it. */
export interface ConfiguredPlannerPermit {
  readonly mode: "configured-planner-v1";
  readonly profileSha256: string;
}
export type LoopPermit = ControlledReplayPermit | ConfiguredPlannerPermit;
const replays = new WeakSet<object>(),
  planners = new WeakSet<object>();
export function createControlledReplayPermit(configuration: {
  nodeEnvironment: string | undefined;
  runtime: string | undefined;
  qualification: string | undefined;
}): ControlledReplayPermit {
  if (
    configuration.nodeEnvironment !== "test" ||
    configuration.runtime !== "development" ||
    configuration.qualification !== "isolated-v1"
  )
    throw new AgentError("forbidden");
  const permit = Object.freeze({ mode: "isolated-replay-v1" as const });
  replays.add(permit);
  return permit;
}
export function assertControlledReplayPermit(
  permit: LoopPermit | undefined,
): asserts permit is ControlledReplayPermit {
  if (!permit || !replays.has(permit)) throw new AgentError("forbidden");
}
/** Not exported by the package: only `planner.ts` calls it, with a profile that it built itself. */
export function issueConfiguredPlannerPermit(profileSha256: string): ConfiguredPlannerPermit {
  const permit = Object.freeze({ mode: "configured-planner-v1" as const, profileSha256 });
  planners.add(permit);
  return permit;
}
/** The profile that a configured planner is bound to, and null for an isolated replay. */
export function loopPermitProfile(permit: LoopPermit | undefined): string | null {
  if (permit && planners.has(permit)) return (permit as ConfiguredPlannerPermit).profileSha256;
  assertControlledReplayPermit(permit);
  return null;
}
