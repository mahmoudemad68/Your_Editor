/**
 * Font upload fairness (US-406, QA-406B-2). Ten normal accounts complete one upload every two
 * seconds, first alone and then beside four accounts that keep as many slow fonts waiting as they
 * can. It drives the API's own FontRegistry, rate limit, admission and validator threads with
 * in-memory storage, so it needs no service: build first, then run
 *
 *   node tools/benchmarks/fonts/fairness.mjs [--runs 3] [--seconds 60] [--attack slowest]
 *
 * `slowest`: distinct copies of the slowest font we know that is accepted.
 * `refused`: the same two files again and again, which are refused at a work limit.
 * `private`: distinct CFF fonts whose 256 font dictionaries share one 7.5 MB dictionary (QA-406C-1).
 * `layout`: distinct fonts whose GSUB rules share one glyph list, which spend the whole work budget.
 *
 * Exit 1 when a run misses a floor. The floors are absolute times: use an otherwise idle host.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { availableParallelism, loadavg } from "node:os";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const require = createRequire(import.meta.url);
const api = "../../../apps/api/dist";
const { FontRegistry } = require(`${api}/application/fonts.js`);
const { InMemoryFontRepository } = require(`${api}/application/in-memory-fonts.js`);
const { InMemoryProjectRepository } = require(`${api}/application/in-memory-project-repository.js`);
const { MemoryObjectStorage } = require(`${api}/application/memory-object-storage.js`);
const { bundledFonts, NodeFontIdGenerator, ThreadFontInspector } = require(
  `${api}/infrastructure/font-inspector.js`,
);
const fromApi = createRequire(require.resolve(`${api}/main.js`));
const { fontQuarantineKey, instant, Project, projectId, userId } = fromApi("@editagent/domain");
const fixtures = require("../../../packages/font-core/dist/font-fixtures.js");

const NORMAL = 10;
const ATTACKERS = 4;
/** All that an account can always have admitted. More would be refused and spend its rate limit. */
const REQUESTS_PER_ATTACKER = 5;
const EVERY_MS = 2_000;
const FLOOR = { latencyMs: 10_000, windowMs: 10_000, throughput: 0.5 };

const ATTACKS = ["slowest", "refused", "private", "layout"];
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "3" },
    seconds: { type: "string", default: "60" },
    attack: { type: "string", default: "slowest" },
  },
});
const runs = Number(values.runs);
const seconds = Number(values.seconds);
if (!(runs >= 1 && seconds >= 20) || !ATTACKS.includes(values.attack))
  throw new Error(
    `usage: fairness.mjs [--runs n] [--seconds >=20] [--attack ${ATTACKS.join("|")}]`,
  );

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
let copies = 0;
/** The same font with new bytes in a table that the validator drops. */
function distinct(font, version) {
  const tables = fixtures.tablesOf(font);
  tables.set("zzzz", new Uint8Array(fixtures.u32(++copies)));
  return fixtures.build(tables, version);
}
const OTTO = 0x4f54544f;
/** Each returns the font for one more upload. */
const attacks = {
  slowest() {
    const font = fixtures.nestedCalls(3, 52, true);
    return () => ({ bytes: distinct(font, OTTO), mimeType: "font/otf" });
  },
  refused() {
    const fonts = [
      { bytes: fixtures.nestedCalls(10, 60), mimeType: "font/otf" },
      { bytes: fixtures.withSelectors(600_000, 60), mimeType: "font/ttf" },
    ];
    return (turn) => fonts[turn % fonts.length];
  },
  private() {
    const font = fixtures.sharedPrivate(256, 7_500_000);
    return () => ({ bytes: distinct(font, OTTO), mimeType: "font/otf" });
  },
  layout() {
    const font = fixtures.sharedCoverage(2000, 1000);
    return () => ({ bytes: distinct(font), mimeType: "font/ttf" });
  },
};
const attack = attacks[values.attack]();

async function phase(attackers) {
  const projects = new InMemoryProjectRepository();
  const objects = new MemoryObjectStorage();
  const clock = { now: () => instant(BigInt(Date.now())) };
  const registry = new FontRegistry(
    projects,
    new InMemoryFontRepository(),
    objects,
    new ThreadFontInspector(),
    bundledFonts,
    new NodeFontIdGenerator(),
    clock,
    900,
  );
  const accounts = await Promise.all(
    Array.from({ length: NORMAL + attackers }, async (_, index) => {
      const digits = String(index).padStart(12, "0");
      const account = {
        user: userId(`018f6b6e-7c3a-7111-8d3e-${digits}`),
        project: projectId(`018f6b6e-7c3a-7b2a-8d3e-${digits}`),
      };
      await projects.save(
        Project.create(account.project, "Fairness", account.user, clock.now()),
        null,
      );
      return account;
    }),
  );
  /** Stores the upload as the signed PUT does. Returns its completion, which gives the outcome. */
  const store = async ({ user, project }, { bytes, mimeType }) => {
    const digest = sha256(bytes);
    await objects.put(fontQuarantineKey(project, digest), bytes, mimeType, digest);
    const upload = { filename: "font", mimeType, byteSize: bytes.byteLength, sha256: digest };
    return () =>
      registry.complete(user, project, upload).then(
        () => "accepted",
        (error) => error.code ?? error.name,
      );
  };
  const upload = async (account, font) => (await store(account, font))();

  const cpu = process.cpuUsage();
  const start = performance.now();
  const end = start + seconds * 1000;
  const results = [];
  const outcomes = {};
  const normal = accounts.slice(0, NORMAL).map(async (account, id) => {
    const pending = [];
    // The accounts do not start together. Each upload starts on time, whatever the last one does.
    for (let at = start + (id * EVERY_MS) / NORMAL; at < end; at += EVERY_MS) {
      await sleep(Math.max(0, at - performance.now()));
      const font = { bytes: distinct(fixtures.cairo), mimeType: "font/ttf" };
      const from = performance.now();
      pending.push(
        upload(account, font).then((outcome) => {
          const done = performance.now();
          results.push({ id, outcome, latencyMs: done - from, doneMs: done - start });
        }),
      );
    }
    await Promise.all(pending);
  });
  const hostile = accounts.slice(NORMAL).flatMap((account) =>
    Array.from({ length: REQUESTS_PER_ATTACKER }, async (_, lane) => {
      for (let turn = lane; performance.now() < end; turn++) {
        const complete = await store(account, attack(turn));
        for (let again = true; again && performance.now() < end;) {
          const outcome = await complete();
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
          // The upload is kept, so the same one is tried again. Ignores Retry-After.
          again = /Busy|RateLimited/.test(outcome);
          if (again) await sleep(100);
        }
      }
    }),
  );
  await Promise.all([...normal, ...hostile]);
  const used = process.cpuUsage(cpu);
  return { ...summary(results), attackers: outcomes, cpuSeconds: (used.user + used.system) / 1e6 };
}

function summary(results) {
  const accepted = results.filter(({ outcome }) => outcome === "accepted");
  const latencies = accepted.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  const at = (share) => Math.round(latencies[Math.ceil(latencies.length * share) - 1] ?? 0);
  let emptyWindows = 0;
  for (let id = 0; id < NORMAL; id++)
    for (let from = 0; from + FLOOR.windowMs <= seconds * 1000; from += FLOOR.windowMs)
      if (
        !accepted.some(
          ({ id: own, doneMs }) => own === id && doneMs >= from && doneMs < from + FLOOR.windowMs,
        )
      )
        emptyWindows++;
  return {
    sent: results.length,
    accepted: accepted.length,
    // Completed inside the measured time, so a late rush does not count as throughput.
    inTime: accepted.filter(({ doneMs }) => doneMs <= seconds * 1000).length,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    slowestMs: at(1),
    emptyWindows,
  };
}

let failed = false;
process.stdout.write(
  `${availableParallelism()} CPUs, load ${loadavg()[0].toFixed(1)}, attack ${values.attack}\n`,
);
for (let run = 1; run <= runs; run++) {
  const alone = await phase(0);
  const beside = await phase(ATTACKERS);
  const share = beside.inTime / alone.inTime;
  const checks = {
    everyUploadAccepted: beside.accepted === beside.sent,
    within10Seconds: beside.slowestMs <= FLOOR.latencyMs,
    everyWindowServed: beside.emptyWindows === 0,
    halfOfBaseline: share >= FLOOR.throughput,
  };
  const pass = Object.values(checks).every(Boolean);
  failed ||= !pass;
  process.stdout.write(
    `${JSON.stringify({ run, pass, share: Number(share.toFixed(2)), checks, alone, beside }, null, 2)}\n`,
  );
}
process.exitCode = failed ? 1 : 0;
