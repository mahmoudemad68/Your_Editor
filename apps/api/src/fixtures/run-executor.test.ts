import type { RunToolGuard, ToolExecutor } from "@editagent/tool-sdk";

/** Stands in for the run guard where a test drives the steps of an agent run itself. It states the
 * level of that run, which `ToolExecutor` requires, and checks nothing else. */
export const atBalanced = (executor: ToolExecutor): Pick<RunToolGuard, "executeWithIdentity"> => ({
  executeWithIdentity: (id, call, signal) =>
    executor.executeWithIdentity(id, call, "balanced", signal),
});
