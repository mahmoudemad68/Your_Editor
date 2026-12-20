import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/** apps/web: dist-test/presentation → ../.. */
const web = path.resolve(__dirname, "../..");

/** UI-B4 workspace, auth and settings sources (QA-UIB4-4). */
const B4_SOURCES = [
  "src/app/[locale]/layout.tsx",
  "src/app/[locale]/(auth)/recovery/page.tsx",
  "src/app/[locale]/(public)/welcome/page.tsx",
  "src/app/[locale]/(workspace)/onboarding/onboarding-route.tsx",
  "src/app/[locale]/(workspace)/projects/[projectId]/project-route.tsx",
  "src/presentation/auth-screen.tsx",
  "src/presentation/dashboard.tsx",
  "src/presentation/new-project.tsx",
  "src/presentation/onboarding.tsx",
  "src/presentation/project-screen.tsx",
  "src/presentation/session-view.tsx",
  "src/presentation/settings-screens.tsx",
  "src/presentation/shell.tsx",
  "src/presentation/welcome.tsx",
  "src/presentation/workspace/demo-entry.tsx",
  "src/presentation/workspace/demo-workspace.tsx",
  "src/presentation/workspace/planned-route.tsx",
];

test("B4 sources use --ui-inline-direction (ui-mirror-rtl), never Tailwind rtl:/ltr: variants", () => {
  // The production CSS pipeline rewrites :dir() (what rtl:/ltr: compile to) into a :lang() list,
  // which follows the language rather than the direction. See docs/ui/design-system.md.
  for (const file of B4_SOURCES) {
    const text = readFileSync(path.join(web, file), "utf8");
    assert.doesNotMatch(text, /(?<![\w-])(?:rtl|ltr):[\w[-]/, `${file} uses an rtl:/ltr: variant`);
  }
  const mirrored = [
    "src/presentation/project-screen.tsx",
    "src/presentation/workspace/demo-workspace.tsx",
  ]
    .map((file) => readFileSync(path.join(web, file), "utf8"))
    .join("\n");
  assert.equal(mirrored.match(/className="ui-mirror-rtl"/g)?.length, 3);
});
