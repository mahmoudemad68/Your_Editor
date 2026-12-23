import { test } from "node:test";
import assert from "node:assert/strict";
import { assertCoordinatorMemory } from "../../tools/render/coordinator-memory.mjs";

const healthy = { status: "running", oomKilledFlag: false, oom: 0, oomKill: 0, peakBytes: 1 };
const steps = (...evidence) => evidence.map((value, i) => ({ step: "step-" + i, evidence: value }));

test("render coordinator memory gate accepts readable telemetry without OOM", () => {
  assert.doesNotThrow(() => assertCoordinatorMemory(steps(healthy, healthy)));
  // CI runners may not expose the kernel journal; it is diagnosis, not evidence.
  assert.doesNotThrow(() =>
    assertCoordinatorMemory(steps({ ...healthy, unavailable: ["kernel: denied"] })),
  );
});

test("render coordinator memory gate rejects every OOM signal in any step", () => {
  for (const signal of [{ oom: 1 }, { oomKill: 1 }, { oomKilledFlag: true }])
    for (const position of [0, 1, 2]) {
      const evidence = [healthy, healthy, healthy];
      evidence[position] = { ...healthy, ...signal };
      assert.throws(
        () => assertCoordinatorMemory(steps(...evidence)),
        new RegExp(`step-${position}: out of memory`),
      );
    }
});

test("render coordinator memory gate names the first affected step", () => {
  assert.throws(
    () =>
      assertCoordinatorMemory(
        steps(healthy, { ...healthy, oom: 2, oomKill: 2 }, { ...healthy, oom: 3, oomKill: 2 }),
      ),
    /it began\): step-1: out of memory \(oom=2, oomKill=2, oomKilledFlag=false\); step-2: /,
  );
});

test("render coordinator memory gate never accepts missing or unreadable telemetry", () => {
  assert.throws(() => assertCoordinatorMemory([]), /never recorded/);
  for (const evidence of [null, undefined, {}])
    assert.throws(
      () => assertCoordinatorMemory(steps(healthy, evidence)),
      /step-1: telemetry missing or unreadable \(oom, oomKill, oomKilledFlag\)/,
    );
  for (const field of ["oom", "oomKill", "oomKilledFlag"])
    for (const value of [undefined, null, "max", "", "0", NaN, -1])
      assert.throws(
        () => assertCoordinatorMemory(steps({ ...healthy, [field]: value })),
        new RegExp(`missing or unreadable \\(${field}\\)`),
      );
});

test("render coordinator memory gate reports an OOM despite partial telemetry, without raw output", () => {
  assert.throws(
    () =>
      assertCoordinatorMemory(
        steps({ oomKilledFlag: true, unavailable: ["cgroup: raw docker output"] }),
      ),
    (error) => /out of memory/.test(error.message) && !error.message.includes("raw docker output"),
  );
});
