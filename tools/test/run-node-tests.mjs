import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import process from "node:process";

const testFiles = process.argv.slice(2);
if (testFiles.filter((arg) => !arg.startsWith("--")).length === 0) {
  process.stderr.write("usage: run-node-tests.mjs <test-file>...\n");
  process.exit(1);
}

mkdirSync("coverage", { recursive: true });

// Retained node:test suites emit reports; domain Vitest owns its 80% line gate.
const args = [
  "--test",
  // A runaway test fails instead of growing without bound. Node applies the
  // limit to each test and to each whole file. The slowest integration test
  // allows 11 minutes for a cold container pull. A later --test-timeout in the
  // arguments overrides this: the web suite (slowest test about 4 s, whole run
  // about 22 s) passes 120000.
  "--test-timeout=720000",
  "--experimental-test-coverage",
  "--test-coverage-exclude=**/node_modules/**",
  "--test-coverage-exclude=**/.venv/**",
  "--test-reporter=spec",
  "--test-reporter=lcov",
  "--test-reporter-destination=stdout",
  "--test-reporter-destination=coverage/lcov.info",
  ...testFiles,
];

const result = spawnSync(process.execPath, args, { stdio: "inherit" });
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);
