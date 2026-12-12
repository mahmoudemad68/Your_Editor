import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { composeSansStack } from "./font-stack";

/** apps/web: dist-test/presentation/ui → ../../.. */
const web = path.resolve(__dirname, "../../..");
const source = (file: string) => readFileSync(path.join(web, file), "utf8");
const globalsPath = "src/app/globals.css";
const primitivesPath = "src/presentation/ui/primitives.css";
/** Both design-system stylesheets with comments removed and whitespace collapsed. */
const css = [globalsPath, primitivesPath]
  .map(source)
  .join("\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ");

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[{};] )${escaped} \\{([^}]*)\\}`).exec(css);
  assert.ok(match, `expected a rule for ${selector}`);
  return match[1]!;
}

function themeNames(): string[] {
  const blocks = [...source(globalsPath).matchAll(/@theme[^{]*\{([^}]*)\}/g)].map(
    (match) => match[1]!,
  );
  assert.ok(blocks.length > 0, "expected @theme blocks in globals.css");
  return blocks.flatMap((block) =>
    [...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]!),
  );
}

// Each design token must sit in a Tailwind v4 theme namespace on purpose. Tailwind resolves some
// utilities from several namespaces (the space-y utilities read --space-* before --spacing), so a
// token in an unlisted namespace can silently change an existing utility.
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
  const names = themeNames();
  assert.ok(names.length > 100, `expected the full token set, found ${names.length}`);
  const unintended = names.filter(
    (name) => !intendedThemePrefixes.some((prefix) => name.startsWith(prefix)),
  );
  assert.deepEqual(unintended, []);
  for (const name of names.filter((name) => name.startsWith("--radius-"))) {
    assert.match(name, /^--radius-\d+$/, `${name} would rename a Tailwind radius`);
  }
});

test("Tailwind's space and spacing utilities keep the default 4 px scale", () => {
  // Any --space-* variable, in @theme or not, would be picked up by the space-x/space-y utilities;
  // overriding --spacing itself would rescale every p-N, m-N, gap-N and w-N utility.
  assert.doesNotMatch(css, /--space-[\w-]*\s*:/);
  assert.doesNotMatch(css, /var\(--space-/);
  assert.equal(
    themeNames().some((name) =>
      /^--(space|spacing|size|inset|gap|margin|padding)(-\d|$)/.test(name),
    ),
    false,
  );
  for (const step of [2, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64]) {
    assert.match(css, new RegExp(`--spacing-ui-${step}: ${step}px;`), `--spacing-ui-${step}`);
  }
});

test("direction-dependent styles follow the nearest dir attribute, not :dir() or lang", () => {
  // The production CSS pipeline rewrites :dir(rtl) into a :lang() list, which follows the
  // language instead of the direction (a dir="ltr" scrub slider inside lang="ar" would flip).
  assert.doesNotMatch(css, /:dir\(/);
  assert.match(rule(':root, [dir="ltr"]'), /--ui-inline-direction: 1;/);
  assert.match(rule('[dir="rtl"]'), /--ui-inline-direction: -1;/);
  assert.match(
    rule(".ui-slider"),
    /--range-angle: calc\(90deg \* var\(--ui-inline-direction, 1\)\);/,
  );
  for (const track of [
    ".ui-slider::-webkit-slider-runnable-track",
    ".ui-slider::-moz-range-track",
  ]) {
    assert.match(rule(track), /linear-gradient\( var\(--range-angle\),/, track);
  }
  assert.match(rule(".ui-mirror-rtl"), /scale: var\(--ui-inline-direction, 1\) 1;/);
  // Tooltip centring is symmetric and needs no direction.
  const tooltip = rule(".ui-tooltip");
  assert.match(tooltip, /left: 50%;/);
  assert.match(tooltip, /translate: -50% 0;/);
  assert.doesNotMatch(tooltip, /inset-inline/);

  // Tailwind's rtl:/ltr: variants compile to :dir() too, so the library and gallery avoid them.
  const files = [
    ...readdirSync(path.join(web, "src/presentation/ui")).map(
      (name) => `src/presentation/ui/${name}`,
    ),
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "src/app/[locale]/(demo)/demo/design-system/gallery.module.css",
  ].filter((file) => /\.(tsx|css)$/.test(file) && !file.endsWith(".test.tsx"));
  for (const file of files) {
    assert.doesNotMatch(source(file), /(?:^|["'`\s])(?:rtl|ltr):\S|:dir\(/m, file);
  }
});

test("elevation shadows use the absolute tokens.json opacities", () => {
  for (const [name, geometry, opacity] of [
    ["sm", "0 1px 4px 0", 32],
    ["md", "0 4px 12px 0", 36],
    ["lg", "0 8px 24px 0", 40],
    ["overlay", "0 16px 48px 0", 48],
  ] as const) {
    assert.match(
      css,
      new RegExp(
        `--shadow-ui-${name}: ${geometry} color-mix\\(in srgb, var\\(--ui-effect-shadow-base\\) ${opacity}%, transparent\\);`,
      ),
    );
  }
  // The base is the opaque part of --color-effect-shadow, so the token's own alpha is not applied twice.
  assert.match(css, /--color-effect-shadow: #05080ca8;/);
  assert.match(rule(':root, html[data-theme="dark"]'), /--ui-effect-shadow-base: #05080c;/);
  assert.match(
    rule('html[data-theme="light"]'),
    /--color-effect-shadow: #25344a42; --ui-effect-shadow-base: #25344a;/,
  );
  assert.doesNotMatch(css, /var\(--color-effect-shadow\) \d+%/);
});

test("the default sans stack reaches Noto Sans Arabic before any local metric fallback", () => {
  assert.equal(
    composeSansStack(
      "'Inter', 'Inter Fallback'",
      "'Noto Sans Arabic', 'Noto Sans Arabic Fallback'",
    ),
    "'Inter', 'Noto Sans Arabic', 'Inter Fallback'",
  );
  assert.equal(composeSansStack("'Inter'", "'Noto Sans Arabic'"), "'Inter', 'Noto Sans Arabic'");
  assert.match(
    css,
    /--font-sans: var\(--font-ui-sans, var\(--font-inter, Inter\), var\(--font-noto-arabic, "Noto Sans Arabic"\)\), ui-sans-serif, system-ui, sans-serif;/,
  );
  assert.match(source("src/app/[locale]/layout.tsx"), /"--font-ui-sans": composeSansStack\(/);
});
