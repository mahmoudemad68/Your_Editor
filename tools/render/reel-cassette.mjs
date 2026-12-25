/** The reading request of the US-321 cassette, as the production code builds it.
 * `node tools/render/reel-cassette.mjs --write` stores its hash after a reviewed change of the
 * prompt, the presets or the configuration. It needs a build and calls no model. */
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import console from "node:console";

const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "workers/agent-worker/package.json"));

export function readingRequestHash({ configuration }) {
  const core = require("@editagent/agent-core"),
    { platformPresets } = require("@editagent/schemas"),
    { shortFormRequestHash } = require("./dist/replay-scenario.js"),
    { request, creativity } = configuration.creator,
    { id, version } = core.creativityPrompt(core.SHORT_FORM_PROMPT, creativity),
    { instructions } = core.packagedPrompts().load(id, version).render({ request, creativity });
  return shortFormRequestHash(
    core.shortFormReadingRequest(configuration, platformPresets, [], instructions, 0),
  );
}

if (import.meta.filename === path.resolve(process.argv[1] ?? "")) {
  const file = path.join(root, "tests/fixtures/podcast/reel-45s.cassette.json"),
    text = await readFile(file, "utf8"),
    { reading } = JSON.parse(text),
    hash = readingRequestHash(JSON.parse(text)),
    current = reading.requestSha256 === hash;
  if (!current && process.argv.includes("--write"))
    await writeFile(
      file,
      text.replace(`"requestSha256": "${reading.requestSha256}"`, `"requestSha256": "${hash}"`),
    );
  else if (!current) process.exitCode = 1;
  console.info(current ? "The cassette is current." : `The reading request hash is ${hash}.`);
}
