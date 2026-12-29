/**
 * Generates the starter pack in a temporary directory and imports it into the registry. Needs a
 * built media worker, its environment, and an FFmpeg with the lavfi gradients source. Running it
 * again imports nothing new.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { generateStarterPack } from "./generate-starter-pack.mjs";

const importer = path.resolve(
  import.meta.dirname,
  "../../workers/media-worker/dist/import-assets.js",
);
const directory = mkdtempSync(path.join(tmpdir(), "editagent-starter-pack-"));
try {
  generateStarterPack(directory, { log: (line) => process.stdout.write(`generated ${line}\n`) });
  const result = spawnSync(process.execPath, [importer, directory, "--trust", "first_party"], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
