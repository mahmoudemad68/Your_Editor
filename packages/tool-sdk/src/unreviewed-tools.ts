/** Test-only. A `ToolRegistry` created with this exact object may execute tools that are not in
 * `REVIEWED_TOOLS`, so the SDK's own tests can drive the executor with small proof tools.
 *
 * It is not exported from the package entry point, and
 * tests/architecture/agent-tool-surface.test.mjs fails when a production file names it. It has no
 * effect on the run guard or on `assertReviewedToolSurface`, which are always strict. */
export const UNREVIEWED_TEST_TOOLS = Object.freeze({ acceptsUnreviewedTools: true as const });
export type ReviewExemption = typeof UNREVIEWED_TEST_TOOLS;
