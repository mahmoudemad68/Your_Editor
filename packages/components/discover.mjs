/**
 * Finds the component packages: every folder of `src/plugins` that holds a `manifest.ts` and a
 * `component.tsx`. It writes them as static imports, so the tools, the render bundle and the browser
 * get the same list, and no process loads code by a name that it read at run time. The build runs
 * it, so a new component needs no change outside its own folder.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const source = path.join(import.meta.dirname, "src"),
  root = path.join(source, "plugins");
const folders = readdirSync(root, { withFileTypes: true })
  .map((entry) => {
    const files = ["manifest.ts", "component.tsx"];
    // A symbolic link is neither a directory nor a file here, so code from elsewhere never joins.
    const isFile = (file) =>
      lstatSync(path.join(root, entry.name, file), { throwIfNoEntry: false })?.isFile();
    if (
      !entry.isDirectory() ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-v\d+$/.test(entry.name) ||
      !files.every(isFile)
    )
      throw new Error(`src/plugins/${entry.name} is not a <name>-v<major> folder with ${files}.`);
    return entry.name;
  })
  .sort();
// A folder name has no underscore, so two folders never get the same identifier.
const local = (folder) => folder.replaceAll("-", "_");
const header = "/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */\n";
const manifest = (f) => `import ${local(f)} from "./plugins/${f}/manifest.js";\n`;
const list = (name, type, items) =>
  `\nexport const ${name}: readonly ${type}[] = [\n${items.map((item) => `  ${item},\n`).join("")}];\n`;
const generated = {
  "discovered-manifests.generated.ts":
    header +
    'import type { ComponentDefinition } from "./manifest.js";\n' +
    folders.map(manifest).join("") +
    list("manifests", "ComponentDefinition", folders.map(local)),
  "discovered-components.generated.ts":
    header +
    'import { componentPlugin, type ComponentPlugin } from "./factory.js";\n' +
    folders
      .map((f) => manifest(f) + `import ${local(f)}Component from "./plugins/${f}/component.js";\n`)
      .join("") +
    list(
      "plugins",
      "ComponentPlugin",
      folders.map((f) => `componentPlugin(${local(f)}, ${local(f)}Component)`),
    ),
};
for (const [name, content] of Object.entries(generated)) {
  const file = path.join(source, name);
  if (existsSync(file) && readFileSync(file, "utf8") === content) continue;
  // `build` and `typecheck` can run at the same time, and neither may read half a file.
  const part = `${file}.${process.pid}`;
  writeFileSync(part, content);
  renameSync(part, file);
  process.stdout.write(`components: wrote ${name} with ${folders.join(", ")}\n`);
}
