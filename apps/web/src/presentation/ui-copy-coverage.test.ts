import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { unavailableCapability } from "../contracts/capability-outcome";
import { localizeWorkspaceMessage, messagesFor, workspaceFailures } from "./i18n";
import { editorArabicCopy } from "./editor/copy";
import {
  capabilityArabic,
  capabilityEnglish,
  localizeCapabilityMessage,
} from "./editor/capability-copy";
import { mediaArabicCopy } from "./media/copy";
import { exportCopy } from "./export/export-copy";
import { globalCopy } from "./global/copy";
import { switchCopy } from "./language-switcher";
import { readinessLabels } from "./media/readiness";

const textFields = new Set([
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-valuetext",
  "title",
  "subtitle",
  "placeholder",
  "alt",
  "label",
  "heading",
  "menuFooter",
  "description",
  "message",
  "hint",
  "tooltip",
  "caption",
  "emptyLabel",
  "loadingLabel",
  "errorMessage",
  "accessibleName",
  "disabledReason",
  "actionLabel",
  "srLabel",
  "announcement",
]);
const messageCalls = new Map([
  ["alert", 0],
  ["confirm", 0],
  ["toast", 0],
  ["notify", 0],
  ["announce", 0],
  ["setError", 0],
  ["setMessage", 0],
  ["setNotice", 0],
  ["setSourceMessage", 0],
  ["setAnnouncement", 0],
  ["setCreateError", 0],
  ["unavailable", 1],
  ["unavailableCapability", 1],
]);
const copyCalls = new Set([
  "copyText",
  "localizeWorkspaceMessage",
  "localizeAuthMessage",
  "localizeCapabilityMessage",
  "localizeEditorCopy",
  "localizeMediaCopy",
]);

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(directory, entry.name);
    return entry.isDirectory() ? sources(name) : /\.tsx?$/.test(name) ? [name] : [];
  });
}

type Exception = { file: string; context: string; text: string; reason: string };
const exceptionGroups: readonly (readonly [
  file: string,
  context: string,
  texts: readonly string[],
  reason: string,
])[] = [
  [
    "src/presentation/ui-copy-coverage.test.ts",
    "unavailableCapability",
    ["PARAMETER_FIXTURE"],
    "Synthetic key for the capability formatter test",
  ],
  [
    "src/presentation/auth-screen.test.tsx",
    "message",
    ["secret detail"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/auth-states.test.tsx",
    "message",
    ["detail", "server detail"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/dashboard-views.test.tsx",
    "message",
    ["The Project service could not be reached.", "not used"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/dashboard.test.tsx",
    "message",
    [
      "Only an Owner can delete a Project.",
      "Sign in is required.",
      "The Project changed since it was loaded.",
      "The Project service could not be reached.",
      "not used",
    ],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/dashboard.test.tsx",
    "JSX text",
    ["Workspace"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/export/export.test.tsx",
    "label",
    ["Demo data — simulated operations"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/export/export.test.tsx",
    "message",
    ["Upstream failed.", "conflicting snapshot"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/global/global-states.test.tsx",
    "message",
    ["secret"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/manual-editor-ordering.test.ts",
    "message",
    ["Access denied."],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/manual-editor.test.tsx",
    "message",
    ["Access revoked.", "Reload the timeline."],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/media-analysis.test.tsx",
    "message",
    ["You do not have access to this analysis.", "private resource", "private transcript"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/media-library.test.tsx",
    "message",
    ["The media service is unavailable."],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/media-upload.test.tsx",
    "message",
    ["Sign in is required.", "The uploaded object does not match the declared upload.", "not used"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/project-settings.test.tsx",
    "message",
    ["Busy.", "Forbidden detail", "Missing detail", "You cannot rename this.", "not used"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/session-client.test.ts",
    "message",
    ["private server details"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/shell.test.tsx",
    "label",
    ["Fonts", "Projects", "Workspace"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/shell.test.tsx",
    "JSX text",
    ["Page", "Sign out", "Top action"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui-copy-coverage.test.ts",
    "title",
    ["Media"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/overlays.test.tsx",
    "label",
    ["Clip actions", "Delete project", "Selection actions"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/overlays.test.tsx",
    "JSX text",
    [
      "Copy",
      "Delete",
      "Duplicate",
      "Notify",
      "Notify error",
      "Open confirmation",
      "Outside",
      "Rename",
      "Split",
    ],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/overlays.test.tsx",
    "title",
    ["Delete project?", "Export failed", "Export ready"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/overlays.test.tsx",
    "description",
    ["Split at playhead", "This permanently removes the project."],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/primitives.test.tsx",
    "JSX text",
    ["English", "Export", "Projects"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/primitives.test.tsx",
    "aria-label",
    ["Large", "Medium", "Play preview", "Small"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/primitives.test.tsx",
    "label",
    [
      "All tracks",
      "Audio source",
      "Captions",
      "Clips",
      "Exports",
      "Find clips",
      "Guides",
      "Language",
      "Media",
      "Notes",
      "Original",
      "Position",
      "Processing",
      "Project name",
      "Projects",
      "Show grid",
      "Stages",
      "Unlicensed",
      "Uploading",
      "View",
      "Voiceover",
      "Workspace",
    ],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/ui/primitives.test.tsx",
    "description",
    ["Shown in the list Enter a name"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/workspace-bidi.test.tsx",
    "message",
    ["not used"],
    "Test fixture or simulated transport response",
  ],
  [
    "src/presentation/workspace/scenario-title.test.tsx",
    "description",
    ["Sample."],
    "Test fixture or simulated transport response",
  ],
  [
    "src/composition/live-capabilities.ts",
    "message",
    ["ANALYSIS_NOT_AVAILABLE", "DEMO_ID_REFUSAL"],
    "Stable locale-independent outcome keys",
  ],
  [
    "src/presentation/editor/ai-assistant.tsx",
    "JSX child",
    ["PLANNER_NOT_CONFIGURED"],
    "Diagnostic reason code; visible explanation uses capability copy",
  ],
  [
    "src/presentation/editor/inspector.tsx",
    "JSX text",
    ["Enter", "S", "fps", "s"],
    "Physical keyboard names and technical media units",
  ],
  [
    "src/presentation/editor/panels/assets-panel.tsx",
    "JSX text",
    ["Cairo at First Light", "Inter", "Noto Sans Arabic", "القاهرة عند الفجر"],
    "Font names and authored demo type specimens",
  ],
  [
    "src/presentation/editor/panels/audio-panel.tsx",
    "aria-valuetext",
    ["{} dBTP"],
    "Audio level unit",
  ],
  ["src/presentation/editor/panels/audio-panel.tsx", "JSX child", ["{} dBTP"], "Audio level unit"],
  [
    "src/presentation/editor/panels/audio-panel.tsx",
    "JSX text",
    ["This is a sample voiceover.", "“This is a sample voiceover.”", "≤ −1.5 dBTP"],
    "Technical limit and authored demo recording and transcript",
  ],
  [
    "src/presentation/editor/panels/caption-sidecar.tsx",
    "JSX text",
    ["SubRip (SRT)", "WebVTT"],
    "Subtitle file format names",
  ],
  [
    "src/presentation/editor/panels/caption-sidecar.tsx",
    "JSX child",
    ["SRT", "WebVTT"],
    "Subtitle file format names",
  ],
  [
    "src/presentation/editor/panels/caption-style.tsx",
    "JSX text",
    ["DejaVu Sans"],
    "Font family name",
  ],
  ["src/presentation/editor/preview-stage.tsx", "JSX child", ["{} fps"], "Frame rate unit"],
  ["src/presentation/editor/timeline.tsx", "JSX text", ["S"], "Physical keyboard key"],
  [
    "src/presentation/editor/timeline.tsx",
    "caption",
    ["bg-track-caption-surface text-track-caption-text border-track-caption-text/40"],
    "CSS class list for the caption lane",
  ],
  [
    "src/presentation/export/export-receipt.tsx",
    "JSX text",
    ["AAC", "H.264", "MP4"],
    "Video container and codec names",
  ],
  [
    "src/presentation/global/command-palette.tsx",
    "JSX text",
    ["Enter", "Esc"],
    "Physical keyboard names",
  ],
  ["src/presentation/media-analysis.tsx", "JSX text", ["s:"], "Technical elapsed-time unit"],
  [
    "src/presentation/media-details.tsx",
    "JSX child",
    ["{} Hz", "{} ch", "{}x{}"],
    "Resolution, channel and frequency notation",
  ],
  [
    "src/presentation/media-library.tsx",
    "label",
    ["Failed", "Processing", "Ready"],
    "Durable status discriminants mapped through media copy",
  ],
  [
    "src/presentation/media/readiness.ts",
    "label",
    ["failed", "probing", "processing", "queued", "ready"],
    "Stable readiness discriminants mapped through readiness labels",
  ],
  ["src/presentation/media-upload.tsx", "JSX text", ["/s ·"], "Technical transfer-rate unit"],
  ["src/presentation/product-label.ts", "JSX child", ["EditAgent"], "Product name"],
  [
    "src/presentation/project-screen.tsx",
    "JSX text",
    ["English", "Reels 9:16", "Shorts 9:16", "العربية"],
    "Platform name with aspect ratio and language endonyms",
  ],
  [
    "src/presentation/upload-policy.ts",
    "JSX child",
    ["{} B", "{} GB", "{} KB", "{} MB"],
    "Technical file-size units",
  ],
  [
    "src/presentation/welcome.tsx",
    "label",
    ["A1", "CC", "V1"],
    "Track identifiers in the sample editor illustration",
  ],
  [
    "src/presentation/welcome.tsx",
    "JSX text",
    ["Good morning from Cairo"],
    "Authored sample illustration content",
  ],
  [
    "src/presentation/browser-project-api.ts",
    "message",
    ["The Project service could not be reached.", "The request was not completed."],
    "Transport result text matched by the shared workspace error catalogue",
  ],
  [
    "src/presentation/session-client.ts",
    "message",
    ["Your session could not be checked. Try again."],
    "Transport result retained for callers; session chrome uses the workspace session catalogue",
  ],
  [
    "src/presentation/sha256.worker.ts",
    "message",
    ["Hashing failed."],
    "Worker diagnostic consumed as a media copy key",
  ],
  [
    "src/presentation/media-upload.tsx",
    "message",
    [
      "The small-file upload was interrupted. Choose the file to retry.",
      "The upload checksum was rejected.",
      "The upload signature was rejected.",
      "The upload was not accepted by object storage.",
    ],
    "Upload error keys consumed by the media catalogue",
  ],
  [
    "src/presentation/global/global-controls.tsx",
    "JSX child",
    [
      '.ui-dialog:has([data-global-pane="palette"]) { inline-size: min(41.5rem, calc(100% - 2rem)); inset-block-start: clamp(1rem, 10dvb, 6rem); margin-block-start: 0; max-block-size: min(calc(100dvb - 2rem), 85dvb); } .ui-dialog:has([data-global-pane="shortcuts"]) { inline-size: min(40rem, calc(100% - 2rem)); } .ui-dialog:has([data-global-pane="activity"], [data-global-pane="notifications"]) { inline-size: min(30rem, calc(100% - 2rem)); }',
    ],
    "Inline dialog layout stylesheet",
  ],
];
const exceptions: readonly Exception[] = exceptionGroups.flatMap(([file, context, texts, reason]) =>
  texts.map((text) => ({ file, context, text, reason })),
);

const catalogueDefinitions = {
  "src/presentation/i18n.ts": ["en", "ar", "workspaceFailures", "refusedItem"],
  "src/presentation/editor/copy.ts": ["editorArabicCopy"],
  "src/presentation/editor/capability-copy.ts": ["capabilityEnglish", "capabilityArabic"],
  "src/presentation/media/copy.ts": ["mediaArabicCopy"],
  "src/presentation/media/readiness.ts": ["readinessLabels"],
  "src/presentation/export/export-copy.ts": ["en", "ar"],
  "src/presentation/global/copy.ts": ["en", "ar"],
  "src/presentation/language-switcher.tsx": ["switchCopy"],
} satisfies Record<string, readonly string[]>;

// These model tables carry checked catalogue keys for state and option selection.
const modelKeys: Record<string, Record<string, "editor" | "media">> = {
  "src/presentation/editor/ai-assistant.tsx": { STAGE: "editor" },
  "src/presentation/editor/edit-guard.ts": { GUARD_REASON: "editor" },
  "src/presentation/editor/editor-workspace.tsx": { PANEL_TOOLS: "editor" },
  "src/presentation/editor/panels/caption-style.tsx": { PRESETS: "editor" },
  "src/presentation/editor/panels/effects-panel.tsx": { EFFECTS: "editor" },
  "src/presentation/editor/panels/sample-music.ts": { SAMPLE_MUSIC: "editor" },
  "src/presentation/editor/project-bar.tsx": { SAVE: "editor" },
  "src/presentation/editor/resource-panel.tsx": { RESOURCES: "editor" },
  "src/presentation/editor/track-model.ts": { TRACK_NAMES: "editor" },
  "src/presentation/job-progress.tsx": { STAGES: "media", STATUSES: "media" },
};

type Finding = Omit<Exception, "reason"> & {
  line: number;
  column: number;
  offset: number;
  length: number;
};

function nameOf(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteral(node))) return node.text;
  return undefined;
}

function inspect(program: ts.Program, files: string[]): Finding[] {
  const checker = program.getTypeChecker();
  const findings = new Map<string, Finding>();
  const scope = new Set(files.map((file) => path.resolve(file)));
  const packageRoot = process.cwd();
  function candidate(node: ts.Node, value: string, context: string) {
    const text = value.replace(/\s+/gu, " ").trim();
    // Blank values, numbers, punctuation and interpolation-only values carry no words.
    if (!/\p{L}/u.test(text.replace(/\{\}/g, ""))) return;
    const source = node.getSourceFile();
    const file = path.relative(packageRoot, path.resolve(source.fileName));
    for (let parent: ts.Node | undefined = node; parent; parent = parent.parent) {
      if (!ts.isVariableDeclaration(parent)) continue;
      const variable = nameOf(parent.name);
      if (!variable) break;
      const catalogues: Record<string, readonly string[]> = catalogueDefinitions;
      if (catalogues[file]?.includes(variable)) return;
      const model = modelKeys[file]?.[variable];
      const catalogue = model === "editor" ? editorArabicCopy : mediaArabicCopy;
      if (
        model &&
        !context.startsWith("JSX") &&
        !context.startsWith("aria-") &&
        Object.hasOwn(catalogue, text)
      )
        return;
      break;
    }
    const offset = node.getStart();
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    findings.set(`${file}:${offset}:${context}`, {
      file,
      context,
      text,
      line: line + 1,
      column: character + 1,
      offset,
      length: node.getWidth(),
    });
  }

  function trace(node: ts.Node | undefined, context: string, seen = new Set<ts.Node>()): void {
    if (!node || seen.has(node) || !scope.has(path.resolve(node.getSourceFile().fileName))) return;
    seen.add(node);
    const follow = (child: ts.Node | undefined) => trace(child, context, seen);
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) {
      candidate(node, node.text, context);
    } else if (ts.isTemplateExpression(node)) {
      candidate(
        node,
        node.head.text + node.templateSpans.map((span) => "{}" + span.literal.text).join(""),
        context,
      );
      node.templateSpans.forEach((span) => follow(span.expression));
    } else if (
      ts.isJsxExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      follow(node.expression);
    } else if (ts.isConditionalExpression(node)) {
      follow(node.whenTrue);
      follow(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) follow(node.right);
      else if (
        operator === ts.SyntaxKind.PlusToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        follow(node.left);
        follow(node.right);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach(follow);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const name = nameOf(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
      if (name && copyCalls.has(name)) return;
      if (
        name &&
        ["displayText", "displayTextOr", "isolateText", "String", "Error"].includes(name)
      ) {
        node.arguments?.forEach(follow);
        return;
      }
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (
        declaration &&
        "body" in declaration &&
        declaration.body &&
        scope.has(path.resolve(declaration.getSourceFile().fileName))
      ) {
        const body = declaration.body as ts.ConciseBody;
        if (!ts.isBlock(body)) follow(body);
        else {
          function returns(child: ts.Node) {
            if (ts.isReturnStatement(child)) follow(child.expression);
            else if (!ts.isFunctionLike(child)) ts.forEachChild(child, returns);
          }
          ts.forEachChild(body, returns);
        }
      }
    } else if (
      ts.isIdentifier(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const target = ts.isPropertyAccessExpression(node)
        ? node.name
        : ts.isElementAccessExpression(node)
          ? node.argumentExpression
          : node;
      let symbol = checker.getSymbolAtLocation(target);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      for (const declaration of symbol?.declarations ?? []) {
        if (
          ts.isVariableDeclaration(declaration) ||
          ts.isPropertyAssignment(declaration) ||
          ts.isParameter(declaration)
        )
          follow(declaration.initializer);
        if (ts.isShorthandPropertyAssignment(declaration)) {
          for (const value of checker.getShorthandAssignmentValueSymbol(declaration)
            ?.declarations ?? []) {
            if (ts.isVariableDeclaration(value)) follow(value.initializer);
          }
        }
      }
      if (ts.isElementAccessExpression(node)) {
        // A dynamic key can select any value in a local object table.
        const object = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
        if (object && ts.isVariableDeclaration(object)) {
          let table = object.initializer;
          while (table && (ts.isAsExpression(table) || ts.isSatisfiesExpression(table)))
            table = table.expression;
          if (table && ts.isObjectLiteralExpression(table)) {
            const key = ts.isStringLiteralLike(node.argumentExpression)
              ? node.argumentExpression.text
              : undefined;
            for (const property of table.properties) {
              if (ts.isPropertyAssignment(property) && (!key || nameOf(property.name) === key))
                follow(property.initializer);
            }
          }
        }
      }
    }
  }

  for (const file of files) {
    const source = program.getSourceFile(file);
    assert.ok(source, file);
    function visit(node: ts.Node) {
      if (ts.isJsxText(node)) trace(node, "JSX text");
      if (
        ts.isJsxExpression(node) &&
        (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
      ) {
        trace(node.expression, "JSX child");
      }
      if (
        ts.isJsxAttribute(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)
      ) {
        const name = nameOf(node.name);
        if (name && textFields.has(name)) {
          trace(ts.isShorthandPropertyAssignment(node) ? node.name : node.initializer, name);
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name
          : node.expression;
        const name = nameOf(callee);
        if (ts.isIdentifier(callee)) {
          const declaration = checker.getSymbolAtLocation(callee)?.valueDeclaration;
          if (
            declaration &&
            ts.isVariableDeclaration(declaration) &&
            declaration.initializer &&
            ts.isCallExpression(declaration.initializer)
          ) {
            const hook = nameOf(declaration.initializer.expression);
            const catalogue =
              hook === "useEditorCopy"
                ? editorArabicCopy
                : hook === "useMediaCopy"
                  ? mediaArabicCopy
                  : null;
            const key = node.arguments[0];
            if (
              catalogue &&
              key &&
              ts.isStringLiteralLike(key) &&
              !Object.hasOwn(catalogue, key.text)
            ) {
              candidate(key, key.text, "missing catalogue key");
            }
          }
        }
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          nameOf(node.expression.expression) === "toast"
        ) {
          trace(node.arguments[0], "toast");
        }
        const index = name === undefined ? undefined : messageCalls.get(name);
        if (index !== undefined) trace(node.arguments[index], name!);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return [...findings.values()].sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset);
}

function violations(findings: Finding[], allowlist: readonly Exception[]) {
  return findings.filter(
    ({ file, context, text }) =>
      !allowlist.some(
        (entry) => entry.file === file && entry.context === context && entry.text === text,
      ),
  );
}

function fixture(source: string): Finding[] {
  const file = path.resolve("fixture.tsx");
  const options = { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = () => ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true);
  return inspect(ts.createProgram([file], options, host), [file]);
}

test("the UI copy guard follows hidden menus, indirect messages, templates and accessible names", () => {
  const findings = fixture(`
    const capability = "Capability is disabled";
    const reasons = { editor: capability };
    const ui = <>
      {false && <Menu heading="Hidden actions" />}
      <Panel message={reasons.editor} />
      <span>{\`Waiting for \${total} files\`}</span>
      <button aria-label="Close inspector" />
    </>;
  `);
  for (const text of [
    "Capability is disabled",
    "Hidden actions",
    "Waiting for {} files",
    "Close inspector",
  ]) {
    assert.ok(
      findings.some((finding) => finding.text === text),
      text,
    );
  }
});

test("an untranslated key passed to an area copy helper still fails", () => {
  const findings = fixture(
    'const copy = useEditorCopy(); <button>{copy("Untranslated action")}</button>',
  );
  assert.ok(
    findings.some(
      ({ text, context }) => text === "Untranslated action" && context === "missing catalogue key",
    ),
  );
});

test("a content exception only permits the specified file, text and use", () => {
  const findings = fixture('<><code>MP4</code><button aria-label="MP4" /><code>Other</code></>');
  const allowed = {
    file: "fixture.tsx",
    context: "JSX text",
    text: "MP4",
    reason: "Container format",
  };
  assert.deepEqual(
    violations(findings, [allowed]).map((finding) => finding.text),
    ["MP4", "Other"],
  );
  assert.equal(violations(findings, [{ ...allowed, file: "different.tsx" }]).length, 3);
});

test("production UI copy goes through catalogues or scoped content exceptions", () => {
  const files = [...sources("src/presentation"), "src/composition/live-capabilities.ts"].map(
    (file) => path.resolve(file),
  );
  const program = ts.createProgram(files, {
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
  });
  const findings = inspect(program, files);
  if (process.env["UI_COPY_INVENTORY"]) {
    writeFileSync(process.env["UI_COPY_INVENTORY"], JSON.stringify(findings, null, 2) + "\n");
  }
  const outstanding = violations(findings, exceptions);
  assert.equal(
    outstanding.length,
    0,
    outstanding
      .map(
        ({ file, line, column, context, text }) => `${file}:${line}:${column} [${context}] ${text}`,
      )
      .join("\n"),
  );
});

function parity(en: unknown, ar: unknown, key = "copy"): string[] {
  if (typeof en === "function" && typeof ar === "function") {
    if (key === "workspace.sampleRuns.count") {
      const sample = 9785;
      const marker = "{argument0}";
      const arabicNumber = new Intl.NumberFormat("ar").format(sample);
      return parity(
        en(sample).replace(String(sample), marker),
        ar(sample).replace(arabicNumber, marker),
        key,
      );
    }
    const placeholder = (index: number) => `{argument${index}}`;
    const args = Array.from({ length: Math.max(en.length, ar.length) }, (_, index) =>
      placeholder(index),
    );
    return parity(en(...args), ar(...args), key);
  }
  if (typeof en === "string" && typeof ar === "string") {
    if (!en.trim() || !ar.trim()) return [`${key}: empty value`];
    const placeholders = (text: string) =>
      [...text.matchAll(/\{(\w+)\}/gu)]
        .map((match) => match[1])
        .sort()
        .join(",");
    return placeholders(en) === placeholders(ar) ? [] : [`${key}: mismatched placeholders`];
  }
  if (en && ar && typeof en === "object" && typeof ar === "object") {
    const left = en as Record<string, unknown>;
    const right = ar as Record<string, unknown>;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((name) =>
      !Object.hasOwn(left, name) || !Object.hasOwn(right, name)
        ? [`${key}.${name}: missing locale key`]
        : parity(left[name], right[name], `${key}.${name}`),
    );
  }
  return [`${key}: mismatched value types`];
}

function englishKeys(copy: Record<string, string>) {
  return Object.fromEntries(Object.keys(copy).map((key) => [key, key]));
}

test("Arabic and English catalogues have matching keys, nonempty values and parameters", () => {
  const reports = [
    parity(messagesFor("en"), messagesFor("ar"), "workspace"),
    parity(globalCopy.en, globalCopy.ar, "global"),
    parity(switchCopy.en, switchCopy.ar, "language switch"),
    parity(exportCopy("en"), exportCopy("ar"), "export"),
    parity(capabilityEnglish, capabilityArabic, "capabilities"),
    parity(englishKeys(editorArabicCopy), editorArabicCopy, "editor"),
    parity(englishKeys(mediaArabicCopy), mediaArabicCopy, "media"),
    parity(englishKeys(workspaceFailures), workspaceFailures, "project API"),
    ...Object.entries(readinessLabels).map(([key, [en, ar]]) => parity(en, ar, `readiness.${key}`)),
  ].flat();
  assert.deepEqual(reports, []);
});

test("catalogue parity detects a missing Arabic key and a mismatched placeholder", () => {
  assert.deepEqual(
    parity({ title: "Media", progress: "{done} files" }, { progress: "{count} ملف" }),
    ["copy.title: missing locale key", "copy.progress: mismatched placeholders"],
  );
  assert.deepEqual(parity({ title: "Media" }, { title: " " }), ["copy.title: empty value"]);
});

test("shared project failures and unknown failures render safe copy in either locale", () => {
  const cases = {
    "The Project service is unavailable.": "خدمة المشاريع غير متاحة.",
    "The Project service could not be reached.": "تعذّر الاتصال بخدمة المشاريع.",
    "The project could not be loaded.": "تعذّر تحميل المشروع.",
    "The request was not completed.": "لم يكتمل الطلب.",
    "Object storage is unavailable.": "خدمة تخزين الملفات غير متاحة.",
    "Sign in is required.": "يجب تسجيل الدخول.",
    "The media service is unavailable.": "خدمة الوسائط غير متاحة.",
    "You cannot rename this.": "لا يمكنك إعادة تسمية هذا المشروع.",
    "Busy.": "الخدمة مشغولة. حاول مجددًا.",
    "The Project changed since it was loaded.": "تغيّر المشروع منذ تحميله.",
    "Only an Owner can delete a Project.": "يمكن للمالك وحده حذف المشروع.",
  };
  for (const [en, ar] of Object.entries(cases)) {
    assert.equal(localizeWorkspaceMessage(en, "en"), en);
    assert.equal(localizeWorkspaceMessage(en, "ar"), ar);
  }
  assert.equal(
    localizeWorkspaceMessage("unknown upstream response", "en"),
    "The request was not completed.",
  );
  assert.equal(localizeWorkspaceMessage("unknown upstream response", "ar"), "لم يكتمل الطلب.");
});

test("capability keys resolve in both locales, including the demo identifier refusal", () => {
  const reasons = Object.keys(capabilityEnglish) as Array<keyof typeof capabilityEnglish>;
  assert.equal(reasons.length, 5);
  for (const reason of reasons) {
    assert.equal(localizeCapabilityMessage(reason, "en"), capabilityEnglish[reason]);
    assert.equal(localizeCapabilityMessage(reason, "ar"), capabilityArabic[reason]);
    assert.match(capabilityArabic[reason], /\p{Script=Arabic}/u);
  }
  assert.equal(localizeCapabilityMessage("DEMO_ID_REFUSAL", "en"), "This item is not available.");
  assert.equal(localizeCapabilityMessage("DEMO_ID_REFUSAL", "ar"), "هذا العنصر غير متاح.");
});

test("capability message parameters reach the localized formatter", () => {
  const availability = unavailableCapability("NO_WEB_ROUTE", "PARAMETER_FIXTURE", { count: 3 });
  assert.equal(availability.available, false);
  if (availability.available) return;
  assert.equal(
    localizeCapabilityMessage(availability.message, "en", "{count} steps", availability.parameters),
    "3 steps",
  );
  assert.equal(
    localizeCapabilityMessage(availability.message, "ar", "{count} خطوات", availability.parameters),
    "3 خطوات",
  );
});
