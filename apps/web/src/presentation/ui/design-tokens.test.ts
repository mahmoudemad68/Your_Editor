import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { composeSansStack } from "./font-stack";

/** apps/web: dist-test/presentation/ui → ../../.. */
const web = path.resolve(__dirname, "../../..");
const source = (file: string) => readFileSync(path.join(web, file), "utf8");
const globalsPath = "src/app/globals.css";

async function compileDesignSystem() {
  // tailwindcss ships ESM types, so load it through a dynamic import from this CommonJS test.
  const { compile } = await import("tailwindcss");
  const compiler = await compile(source(globalsPath), {
    base: path.join(web, "src/app"),
    async loadStylesheet(id: string, base: string) {
      const file =
        id === "tailwindcss"
          ? require.resolve("tailwindcss/index.css", { paths: [web] })
          : path.resolve(base, id);
      return { path: file, base: path.dirname(file), content: readFileSync(file, "utf8") };
    },
  });
  return (candidates: string[]) => compiler.build(candidates);
}

/** The body of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}\\s;])${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `expected a rule for ${selector}`);
  return match[1]!;
}

// Each design token must sit in a Tailwind v4 theme namespace on purpose. Tailwind resolves
// utilities from several namespaces (`space-y-4` reads --space-* before --spacing), so a token in
// an unlisted namespace can silently change an existing utility.
const intendedThemePrefixes = [
  "--color-", // colour utilities (bg-*, text-*, border-*)
  "--font-sans",
  "--font-arabic",
  "--font-mono",
  "--text-latin-",
  "--text-arabic-",
  "--spacing-ui-", // p-ui-12, gap-ui-8 …
  "--spacing-editor-",
  "--radius-", // rounded-6 …: numeric keys only, Tailwind's own names are words
  "--shadow-ui-",
  "--ease-ui-",
  "--breakpoint-ui-",
  "--border-", // not a Tailwind namespace (that is --border-width-*); read with var()
  "--duration-ui-", // not a Tailwind namespace (that is --transition-duration-*); read with var()
];

test("design tokens use only intended Tailwind theme namespaces", () => {
  const css = source(globalsPath);
  const themeBlocks = [...css.matchAll(/@theme[^{]*\{([^}]*)\}/g)].map((match) => match[1]!);
  assert.ok(themeBlocks.length > 0, "expected @theme blocks in globals.css");
  const names = themeBlocks.flatMap((block) =>
    [...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]!),
  );
  assert.ok(names.length > 100, `expected the full token set, found ${names.length}`);
  const unintended = names.filter(
    (name) => !intendedThemePrefixes.some((prefix) => name.startsWith(prefix)),
  );
  assert.deepEqual(unintended, []);
  assert.equal(
    names.some((name) => /^--(space|size|inset|gap|margin|padding|width|height)-/.test(name)),
    false,
  );
  for (const name of names.filter((name) => name.startsWith("--radius-"))) {
    assert.match(name, /^--radius-\d+$/, `${name} would rename a Tailwind radius`);
  }
});

test("Tailwind spacing utilities keep the 4 px scale next to the design tokens", async () => {
  const build = await compileDesignSystem();
  const css = build(["space-y-2", "space-y-4", "space-x-4", "gap-4", "p-ui-12", "w-ui-40"]);
  assert.doesNotMatch(css, /var\(--space-/);
  assert.match(css, /--spacing: 0\.25rem/);
  assert.match(
    rule(css, ":where(.space-y-4 > :not(:last-child))"),
    /margin-block-end: calc\(calc\(var\(--spacing\) \* 4\) \* calc\(1 - var\(--tw-space-y-reverse\)\)\)/,
  );
  assert.match(
    rule(css, ":where(.space-y-2 > :not(:last-child))"),
    /margin-block-end: calc\(calc\(var\(--spacing\) \* 2\)/,
  );
  assert.match(rule(css, ".gap-4"), /gap: calc\(var\(--spacing\) \* 4\)/);
  assert.match(rule(css, ".p-ui-12"), /padding: var\(--spacing-ui-12\)/);
  assert.match(rule(css, ".w-ui-40"), /width: var\(--spacing-ui-40\)/);
  assert.match(css, /--spacing-ui-12: 12px/);
});

test("direction-dependent styles follow the nearest dir attribute, not :dir() or lang", async () => {
  const build = await compileDesignSystem();
  const css = build(["inline-flex"]);
  // The production CSS pipeline rewrites :dir(rtl) into a :lang() list, which follows the
  // language instead of the direction (a dir="ltr" scrub slider inside lang="ar" would flip).
  assert.doesNotMatch(css, /:dir\(/);
  assert.match(rule(css, ':root, [dir="ltr"]'), /--ui-inline-direction: 1/);
  assert.match(rule(css, '[dir="rtl"]'), /--ui-inline-direction: -1/);
  const slider = rule(css, ".ui-slider");
  assert.match(slider, /--range-angle: calc\(90deg \* var\(--ui-inline-direction, 1\)\)/);
  assert.match(
    rule(css, ".ui-slider::-webkit-slider-runnable-track"),
    /linear-gradient\(\s*var\(--range-angle\)/,
  );
  assert.match(
    rule(css, ".ui-slider::-moz-range-track"),
    /linear-gradient\(\s*var\(--range-angle\)/,
  );
  assert.match(rule(css, ".ui-mirror-rtl"), /scale: var\(--ui-inline-direction, 1\) 1/);
  // Tooltip centring is symmetric and needs no direction.
  const tooltip = rule(css, ".ui-tooltip");
  assert.match(tooltip, /left: 50%/);
  assert.match(tooltip, /translate: -50% 0/);

  // Tailwind's rtl:/ltr: variants compile to :dir() too, so the library and gallery avoid them.
  const files = [
    ...readdirSync(path.join(web, "src/presentation/ui")).map(
      (name) => `src/presentation/ui/${name}`,
    ),
    "src/app/(demo)/demo/design-system/gallery.tsx",
  ].filter((file) => /\.(tsx|css)$/.test(file) && !file.endsWith(".test.tsx"));
  for (const file of files) {
    assert.doesNotMatch(source(file), /(?:^|["'`\s])(?:rtl|ltr):\S|:dir\(/m, file);
  }
});

test("elevation shadows use the absolute tokens.json opacities", async () => {
  const build = await compileDesignSystem();
  const css = build(["shadow-ui-sm"]);
  for (const [name, opacity] of [
    ["sm", 32],
    ["md", 36],
    ["lg", 40],
    ["overlay", 48],
  ] as const) {
    assert.match(
      css,
      new RegExp(
        `--shadow-ui-${name}: [^;]*color-mix\\(in srgb, var\\(--ui-effect-shadow-base\\) ${opacity}%, transparent\\)`,
      ),
    );
  }
  assert.match(source(globalsPath), /--ui-effect-shadow-base: #05080c;/);
  assert.match(source(globalsPath), /--ui-effect-shadow-base: #25344a;/);
  assert.match(source(globalsPath), /--color-effect-shadow: #05080ca8;/);
  assert.match(source(globalsPath), /--color-effect-shadow: #25344a42;/);
});

test("the default sans stack reaches Noto Sans Arabic before any local metric fallback", async () => {
  assert.equal(
    composeSansStack(
      "'Inter', 'Inter Fallback'",
      "'Noto Sans Arabic', 'Noto Sans Arabic Fallback'",
    ),
    "'Inter', 'Noto Sans Arabic', 'Inter Fallback'",
  );
  assert.equal(composeSansStack("'Inter'", "'Noto Sans Arabic'"), "'Inter', 'Noto Sans Arabic'");
  const build = await compileDesignSystem();
  assert.match(
    build(["font-sans"]),
    /--font-sans: var\(--font-ui-sans, var\(--font-inter, Inter\), var\(--font-noto-arabic, "Noto Sans Arabic"\)\)/,
  );
});
