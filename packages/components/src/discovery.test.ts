import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { builtinComponents } from "./index.js";

const root = path.resolve(__dirname, ".."),
  GENERATED = ["discovered-manifests.generated.ts", "discovered-components.generated.ts"];
/** Runs discovery on a copy of this package that `change` edits. */
function discover(t: TestContext, change: (plugins: string) => void = () => undefined) {
  const copy = mkdtempSync(path.join(tmpdir(), "components-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(path.join(root, "discover.mjs"), path.join(copy, "discover.mjs"));
  cpSync(path.join(root, "src/plugins"), path.join(copy, "src/plugins"), { recursive: true });
  change(path.join(copy, "src/plugins"));
  const { status, stderr } = spawnSync(process.execPath, [path.join(copy, "discover.mjs")], {
    encoding: "utf8",
  });
  return {
    status,
    stderr,
    files: () => GENERATED.map((name) => readFileSync(path.join(copy, "src", name), "utf8")),
  };
}

test("the committed lists are the ones that discovery writes", (t) => {
  const committed = GENERATED.map((name) => readFileSync(path.join(root, "src", name), "utf8"));
  assert.deepEqual(discover(t).files(), committed);
});

test("a folder has the name and the major version of its component", () => {
  assert.deepEqual(
    readdirSync(path.join(root, "src/plugins")).sort(),
    builtinComponents
      .list()
      .map(({ name, version }) => `${name}-v${version.split(".")[0]}`)
      .sort(),
  );
});

test("a new folder joins both lists", (t) => {
  const { status, files } = discover(t, (plugins) =>
    cpSync(path.join(plugins, "solid-v1"), path.join(plugins, "lower-third-v2"), {
      recursive: true,
    }),
  );
  assert.equal(status, 0);
  const [manifests, components] = files();
  assert.match(
    manifests!,
    /import lower_third_v2 from "\.\/plugins\/lower-third-v2\/manifest\.js";/,
  );
  assert.match(components!, /componentPlugin\(lower_third_v2, lower_third_v2Component\)/);
});

test("folders with similar names get different identifiers", (t) => {
  const similar = ["marker-2d-v1", "marker2d-v1", "marker-2-d-v1", "marker2-d-v1"];
  const { status, files } = discover(t, (plugins) => {
    for (const name of similar)
      cpSync(path.join(plugins, "solid-v1"), path.join(plugins, name), { recursive: true });
  });
  assert.equal(status, 0);
  for (const [i, file] of files().entries()) {
    const names = [...file.matchAll(/^import (\w+) from "\.\/plugins\//gm)].map(([, name]) => name);
    // The second list imports the React code too.
    assert.equal(names.length, (similar.length + builtinComponents.list().length) * (i + 1));
    assert.equal(new Set(names).size, names.length, names.join());
  }
});

test("a folder that is no component package stops the build", (t) => {
  for (const change of [
    (plugins: string) => rmSync(path.join(plugins, "solid-v1/component.tsx")),
    (plugins: string) => rmSync(path.join(plugins, "solid-v1/manifest.ts")),
    (plugins: string) =>
      cpSync(path.join(plugins, "solid-v1"), path.join(plugins, "Solid"), { recursive: true }),
    // Code outside the folder of the packages never joins.
    (plugins: string) => symlinkSync(path.join(plugins, "solid-v1"), path.join(plugins, "far-v1")),
    (plugins: string) => {
      rmSync(path.join(plugins, "solid-v1/component.tsx"));
      symlinkSync(
        path.join(plugins, "title-v1/component.tsx"),
        path.join(plugins, "solid-v1/component.tsx"),
      );
    },
  ]) {
    const { status, stderr } = discover(t, change);
    assert.equal(status, 1);
    assert.match(stderr, /is not a <name>-v<major> folder/);
  }
});
