import { routeMetadataCopy } from "./route-metadata-copy";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { unavailableCapability } from "../contracts/capability-outcome";
import { localizeWorkspaceMessage, messagesFor, workspaceFailures } from "./i18n";
import { editorArabicCopy, editorCopyFor } from "./editor/copy";
import {
  capabilityArabic,
  capabilityEnglish,
  localizeCapabilityMessage,
} from "./editor/capability-copy";
import { mediaArabicCopy } from "./media/copy";
import { exportCopy } from "./export/export-copy";
import { fontCopy } from "./fonts/copy";
import { componentGalleryCopy } from "./motion-graphics/copy";
import { globalCopy } from "./global/copy";
import { switchCopy } from "./language-switcher";
import { readinessLabels } from "./media/readiness";
import { proxyError } from "../contracts/proxy-errors";
import { localizeProxyError, proxyErrorCopy } from "./proxy-error-copy";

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
  "content",
  "text",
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
  "localizeEditorError",
  "localizeMediaError",
  "localizeAnalysisError",
  "localizeProxyError",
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
    "src/presentation/fonts/font-preview.tsx",
    "JSX child",
    ["The quick brown fox jumps over the lazy dog", "الخط الجميل يجعل الفيديو أوضح"],
    "Font specimens, each in the language of its own script in both interface languages",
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
    ["Enter", "S", "fps"],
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
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "label",
    [
      "Actions",
      "Archived",
      "Audio source",
      "Caption language",
      "City walk",
      "Clip actions",
      "Clip context menu",
      "Default",
      "Delete project",
      "Destructive",
      "Disabled",
      "Edit",
      "Editing brief",
      "Editing library",
      "Editor breadcrumb",
      "Error",
      "Export video",
      "First",
      "Focus",
      "Hover",
      "Icon only",
      "Include captions",
      "Library content",
      "Loading",
      "Media",
      "Notifications",
      "Original audio",
      "Position",
      "Pressed",
      "Processing",
      "Project breadcrumb",
      "Project name",
      "Projects",
      "Replacement audio",
      "Search media",
      "Second",
      "Show grid",
      "Show guides",
      "Show {} again",
      "Upload stages",
      "Uploading file",
      "Volume",
      "With destructive action",
      "above",
      "active",
      "below",
      "cancelled",
      "card",
      "complete",
      "demo",
      "error",
      "failed",
      "indeterminate",
      "info",
      "list-row",
      "media",
      "processing",
      "projects",
      "queued",
      "ready",
      "search",
      "success",
      "text-block",
      "warning",
      "إجراءات المقطع",
      "إظهار الأدلة",
      "إظهار الشبكة",
      "ابحث في الوسائط",
      "اسم المشروع",
      "الإشعارات",
      "الصوت",
      "الصوت الأصلي",
      "المشاريع",
      "المعالجة",
      "الموضع",
      "الوسائط",
      "تجريبي",
      "تحرير",
      "تصدير الفيديو",
      "تضمين الترجمة",
      "تعليمات التحرير",
      "جاهز",
      "جولة في المدينة",
      "حذف المشروع",
      "رفع الملف",
      "صوت بديل",
      "عرض «{}» مجددًا",
      "فشل",
      "في الانتظار",
      "قائمة السياق",
      "قيد المعالجة",
      "لغة الترجمة",
      "محتوى المكتبة",
      "مراحل الرفع",
      "مسار التنقل في المحرّر",
      "مسار التنقل في المشروع",
      "مصدر الصوت",
      "مكتبة التحرير",
      "ملغى",
    ],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "title",
    [
      "Avatar / Kbd",
      "Badge / StatusBadge",
      "Banner",
      "Breadcrumb",
      "Button / {}",
      "Card",
      "Checkbox / Radio / Switch",
      "City walk",
      "Delete project",
      "Demo data — simulated operations",
      "EmptyState / ErrorState",
      "Export video",
      "IconButton",
      "Menu / ContextMenu",
      "MenuItem",
      "Progress",
      "Skeleton",
      "Slider",
      "Tabs / SegmentedControl",
      "TextField / Textarea / Select / SearchField",
      "Toast",
      "Tooltip / Dialog",
      "danger",
      "ghost",
      "icon",
      "primary",
      "secondary",
      "بيانات تجريبية — عمليات محاكاة",
      "تصدير الفيديو",
      "جولة في المدينة",
      "حذف المشروع",
    ],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "aria-label",
    ["Split", "danger", "ghost", "icon", "primary", "secondary", "تقسيم"],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "JSX child",
    [
      "3 clips",
      "Choose a language",
      "Delete clip",
      "Delete project",
      "Duplicate clip",
      "English · Left to right",
      "Export video",
      "Project",
      "Rename clip",
      "Show toast — {}",
      "Try again",
      "danger",
      "ghost",
      "icon",
      "primary",
      "secondary",
      "إعادة تسمية المقطع",
      "اختر لغة",
      "العربية · من اليمين إلى اليسار",
      "تصدير الفيديو",
      "تكرار المقطع",
      "حاول مجددًا",
      "حذف المشروع",
      "حذف المقطع",
      "عرض الإشعار — {}",
      "مشروع",
      "٣ مقاطع",
    ],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "JSX text",
    ["Ctrl+D", "English", "English · LTR", "Esc", "العربية", "العربية · RTL"],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "placeholder",
    ["Search names or types", "البحث بالاسم أو النوع"],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "description",
    [
      "Changes apply only to this demo workspace.",
      "Review the settings before starting your export.",
      "This permanently removes the project and its timeline.",
      "Try again to reload this view.",
      "تطبق التغييرات على مساحة العمل التجريبية وحدها.",
      "حاول إعادة تحميل هذه الصفحة.",
      "راجع الإعدادات قبل التصدير.",
      "سيُحذف المشروع ومخططه الزمني نهائيًا.",
    ],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "heading",
    ["Clip actions", "إجراءات المقطع"],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  [
    "src/app/[locale]/(demo)/demo/design-system/gallery.tsx",
    "content",
    ["Split at playhead", "قسّم عند رأس التشغيل"],
    "Design-system reference specimens shown in dedicated EN and AR panels, including component names and states",
  ],
  ["src/app/[locale]/layout.tsx", "title", ["EditAgent"], "Product brand"],
  [
    "src/composition/auth-proxy.ts",
    "message",
    [
      "This authentication request was refused.",
      "The authentication service could not be reached.",
    ],
    "HTTP diagnostics. SessionClient selects catalogue copy from response status and ignores the body",
  ],
  [
    "src/composition/job-proxy.ts",
    "message",
    [
      "Identifiers must be UUIDv7.",
      "The inspection request was not completed.",
      "The inspection service is unavailable.",
    ],
    "HTTP diagnostics. The browser inspection client uses status and does not read the error body",
  ],
  [
    "src/composition/project-actions.ts",
    "message",
    ["The project was not found."],
    "Fixed identity refusal handled by localizeWorkspaceMessage",
  ],
  [
    "src/presentation/media-library-api.ts",
    "message",
    ["The request was not completed."],
    "Transport failure handled by localizeWorkspaceMessage",
  ],
  ["src/presentation/editor/panels/caption-model.ts", "content", ["WEBVTT"], "Caption file header"],
  [
    "src/presentation/editor/panels/effects-panel.tsx",
    "text",
    ["Cairo at First Light"],
    "Authored sample title",
  ],
  [
    "src/presentation/editor/shortcuts.tsx",
    "JSX child",
    ["Space", "Home", "End", "S", "Shift+F10", "Ctrl+Z", "Ctrl+Shift+Z", "Esc"],
    "Physical shortcuts displayed on keycaps",
  ],
  [
    "src/presentation/editor/timeline.tsx",
    "text",
    ["bg-track-text-surface text-track-text-text border-track-text-text/40"],
    "CSS classes for text tracks",
  ],
  [
    "src/presentation/export/export-dialog.tsx",
    "JSX child",
    ["missingTimeline"],
    "Typed export blocker lookup key",
  ],
  [
    "src/presentation/manual-editor.test.tsx",
    "text",
    ["Hello"],
    "Authored caption in a test fixture",
  ],
  [
    "src/presentation/media/readiness.ts",
    "missing catalogue key",
    ["queued", "probing", "processing", "ready"],
    "Internal readiness states with copy in readinessLabels or media catalogue",
  ],
  [
    "src/presentation/ui-copy-coverage.test.ts",
    "title",
    ["Mix controls"],
    "Synthetic catalogue fixture",
  ],
  [
    "src/presentation/ui-copy-coverage.test.ts",
    "text",
    ["MP4"],
    "Synthetic scoped-exception fixture",
  ],
  [
    "src/presentation/ui/overlays.test.tsx",
    "content",
    ["Split at playhead"],
    "Tooltip test fixture",
  ],
  [
    "src/presentation/welcome.tsx",
    "JSX child",
    ["A1", "CC", "V1"],
    "Track identifiers in sample editor illustration",
  ],
  [
    "src/presentation/workspace/scenario-title.test.tsx",
    "text",
    ["درس قصير"],
    "Authored title in a test fixture",
  ],
  [
    "src/presentation/ui/banner.tsx",
    "aria-label",
    ["Dismiss notification"],
    "Default for standalone use. The production gallery supplies a localized dismissal label.",
  ],
  [
    "src/presentation/ui/toast.tsx",
    "aria-label",
    ["Notifications"],
    "Default for standalone use. The production gallery supplies a localized region label.",
  ],
  [
    "src/presentation/ui/dialog.tsx",
    "JSX child",
    ["Cancel"],
    "Existing shared dialog fallback, pending localization outside the editor error scope.",
  ],
  [
    "src/presentation/ui/dialog.tsx",
    "aria-label",
    ["Close"],
    "Existing shared dialog fallback, pending localization outside the editor error scope.",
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
  "src/presentation/proxy-error-copy.ts": ["proxyErrorCopy"],
  "src/presentation/route-metadata-copy.ts": ["en", "ar"],
  "src/presentation/media/readiness.ts": ["readinessLabels"],
  "src/presentation/export/export-copy.ts": ["en", "ar"],
  "src/presentation/fonts/copy.ts": ["en", "ar"],
  "src/presentation/motion-graphics/copy.ts": ["en", "ar"],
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
  const symbols = new Map<ts.Node, ts.Symbol | undefined>();

  function symbolOf(node: ts.Node): ts.Symbol | undefined {
    if (!symbols.has(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      symbols.set(
        node,
        symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol,
      );
    }
    return symbols.get(node);
  }

  function stateHook(binding: ts.BindingElement, index: number) {
    if (!ts.isArrayBindingPattern(binding.parent) || binding.parent.elements[index] !== binding)
      return;
    const variable = binding.parent.parent;
    if (!ts.isVariableDeclaration(variable) || !variable.initializer) return;
    const call = variable.initializer;
    if (!ts.isCallExpression(call)) return;
    const hook = nameOf(call.expression);
    return hook === "useState" || hook === "useReducer" ? { call, hook } : undefined;
  }

  // A setter or dispatch is a text sink only when its paired state reaches a text sink.
  const updates = new Map<ts.Symbol, ts.Expression[]>();
  for (const file of files) {
    const source = program.getSourceFile(file)!;
    function collect(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments[0]) {
        const symbol = symbolOf(node.expression);
        const binding = symbol?.valueDeclaration;
        if (symbol && binding && ts.isBindingElement(binding) && stateHook(binding, 1)) {
          const values = updates.get(symbol) ?? [];
          values.push(node.arguments[0]);
          updates.set(symbol, values);
        }
      }
      ts.forEachChild(node, collect);
    }
    collect(source);
  }
  const missingEditor = "missing editor catalogue key";
  const missingMedia = "missing media catalogue key";
  function candidate(node: ts.Node, value: string, context: string) {
    const text = value.replace(/\s+/gu, " ").trim();
    // Blank values, numbers, punctuation and interpolation-only values carry no words.
    if (!/\p{L}/u.test(text.replace(/\{\}/g, ""))) return;
    if (
      context === "message" &&
      path.relative(packageRoot, node.getSourceFile().fileName) ===
        "src/presentation/sha256.worker.ts"
    )
      context = missingMedia;
    if (context === missingEditor || context === missingMedia) {
      if (Object.hasOwn(context === missingEditor ? editorArabicCopy : mediaArabicCopy, value))
        return;
      context = "missing catalogue key";
    }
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

  // Resolve aliases once per callee, before tracing its signature or its first argument.
  const copyTargets = new Map<ts.Expression, string | undefined>();
  function copyTarget(callee: ts.Expression): string | undefined {
    if (copyTargets.has(callee)) return copyTargets.get(callee);
    copyTargets.set(callee, undefined);
    const target = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    const name = nameOf(target);
    const symbol = symbolOf(target);
    const declaration = symbol?.valueDeclaration;
    const initializer =
      declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    const hook =
      initializer && ts.isCallExpression(initializer) ? nameOf(initializer.expression) : undefined;
    const owner =
      declaration && ts.isBindingElement(declaration) ? declaration.parent.parent : undefined;
    const propertyName =
      declaration && ts.isBindingElement(declaration)
        ? nameOf(declaration.propertyName ?? declaration.name)
        : undefined;
    const member =
      owner && ts.isParameter(owner) && propertyName
        ? checker.getTypeAtLocation(owner).getProperty(propertyName)
        : undefined;
    const typedDeclaration = declaration ?? symbol?.declarations?.find(ts.isPropertySignature);
    const type =
      typedDeclaration &&
      (ts.isParameter(typedDeclaration) || ts.isPropertySignature(typedDeclaration))
        ? typedDeclaration.type?.getText()
        : member?.declarations?.find(ts.isPropertySignature)?.type?.getText();
    const invoked = ts.isCallExpression(callee) ? nameOf(callee.expression) : undefined;
    let kind: string | undefined;
    if (
      hook === "useEditorCopy" ||
      hook === "editorCopyFor" ||
      invoked === "editorCopyFor" ||
      type === "EditorCopy" ||
      type === "ReturnType<typeof useEditorCopy>" ||
      type === 'ReturnType<typeof import("../copy").useEditorCopy>' ||
      (name === "copyText" &&
        declaration &&
        ts.isParameter(declaration) &&
        declaration.type &&
        ts.isFunctionTypeNode(declaration.type))
    ) {
      kind = missingEditor;
    } else if (
      hook === "useMediaCopy" ||
      hook === "mediaCopyFor" ||
      invoked === "mediaCopyFor" ||
      type === "MediaCopy" ||
      type === "ReturnType<typeof useMediaCopy>"
    ) {
      kind = missingMedia;
    } else if (
      initializer &&
      (ts.isIdentifier(initializer) || ts.isPropertyAccessExpression(initializer))
    ) {
      kind = copyTarget(initializer);
    }
    const originalName = symbol?.getName() ?? name;
    if (!kind && originalName === "formatCopy") kind = "formatCopy";
    if (!kind && originalName && copyCalls.has(originalName)) kind = "localized";
    copyTargets.set(callee, kind);
    return kind;
  }

  const caughtValues = new Map<ts.Expression, boolean>();
  function isCaughtValue(node: ts.Expression): boolean {
    if (caughtValues.has(node)) return caughtValues.get(node)!;
    caughtValues.set(node, false);
    let caught = false;
    if (ts.isIdentifier(node)) {
      const declaration = symbolOf(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration)) {
        caught =
          ts.isCatchClause(declaration.parent) ||
          (declaration.initializer !== undefined && isCaughtValue(declaration.initializer));
      }
    } else if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      caught = isCaughtValue(node.expression);
    }
    caughtValues.set(node, caught);
    return caught;
  }

  const traces = new Map<string, Set<ts.Node>>();

  function trace(node: ts.Node | undefined, context: string, field?: string): void {
    if (!node || !scope.has(path.resolve(node.getSourceFile().fileName))) return;
    // The result depends on the sink and field. Reuse completed visits across all sinks
    // of the same kind, and mark a node before following a potentially cyclic value flow.
    const key = JSON.stringify([context, field]);
    let seen = traces.get(key);
    if (!seen) traces.set(key, (seen = new Set()));
    if (seen.has(node)) return;
    seen.add(node);
    const follow = (child: ts.Node | undefined, property = field) =>
      trace(child, context, property);
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) {
      if (field === undefined) candidate(node, node.text, context);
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
      ts.isNonNullExpression(node) ||
      ts.isSpreadElement(node)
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
      node.elements.forEach((element) => follow(element));
    } else if (ts.isObjectLiteralExpression(node) && field) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property) && nameOf(property.name) === field)
          trace(property.initializer, context);
      }
    } else if (ts.isArrowFunction(node)) {
      follow(node.body);
    } else if (ts.isBlock(node)) {
      function returns(child: ts.Node) {
        if (ts.isReturnStatement(child)) follow(child.expression);
        else if (!ts.isFunctionLike(child)) ts.forEachChild(child, returns);
      }
      ts.forEachChild(node, returns);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const name = nameOf(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
      const localized = copyTarget(expression);
      if (localized === "formatCopy") {
        follow(node.arguments?.[0]);
        return;
      }
      if (localized) return;
      if (ts.isPropertyAccessExpression(expression) && name === "join") {
        follow(expression.expression);
        follow(node.arguments?.[0]);
        return;
      }
      if (
        name &&
        ["displayText", "displayTextOr", "isolateText", "String", "Error"].includes(name)
      ) {
        node.arguments?.forEach((argument) => follow(argument));
        return;
      }
      const declaration = checker.getResolvedSignature(node)?.declaration;
      if (
        declaration &&
        "body" in declaration &&
        declaration.body &&
        scope.has(path.resolve(declaration.getSourceFile().fileName))
      ) {
        follow(declaration.body as ts.ConciseBody);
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
      const symbol = symbolOf(target);
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const property = nameOf(target);
        if (property === "message" && isCaughtValue(node.expression)) {
          candidate(node, node.getText(), "unlocalized caught error message");
          return;
        }
        const object = symbolOf(node.expression)?.valueDeclaration;
        if (property && object && (ts.isParameter(object) || ts.isBindingElement(object)))
          follow(node.expression, property);
      }
      for (const declaration of symbol?.declarations ?? []) {
        if (ts.isParameter(declaration)) {
          const callback = declaration.parent;
          const call = callback.parent;
          if (
            ts.isArrowFunction(callback) &&
            callback.parameters[0] === declaration &&
            ts.isCallExpression(call) &&
            call.arguments[0] === callback &&
            ts.isPropertyAccessExpression(call.expression) &&
            call.expression.name.text === "map"
          ) {
            follow(call.expression.expression);
          }
        }
        if (ts.isBindingElement(declaration)) {
          const state = stateHook(declaration, 0);
          if (state && ts.isArrayBindingPattern(declaration.parent)) {
            const { call, hook } = state;
            const update = declaration.parent.elements[1];
            const symbol =
              update && ts.isBindingElement(update) ? symbolOf(update.name) : undefined;
            if (hook === "useReducer") {
              follow(call.arguments[1]);
              follow(call.arguments[0]);
              follow(call.arguments[2]);
            } else {
              follow(call.arguments[0]);
            }
            if (symbol) updates.get(symbol)?.forEach((value) => follow(value));
          }
          if (
            ts.isObjectBindingPattern(declaration.parent) &&
            ts.isVariableDeclaration(declaration.parent.parent) &&
            nameOf(declaration.propertyName ?? declaration.name) === "message" &&
            declaration.parent.parent.initializer &&
            isCaughtValue(declaration.parent.parent.initializer)
          ) {
            candidate(declaration, declaration.getText(), "unlocalized caught error message");
          }
        }
        if (
          ts.isVariableDeclaration(declaration) ||
          ts.isPropertyAssignment(declaration) ||
          ts.isParameter(declaration) ||
          ts.isBindingElement(declaration)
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
        const localized = copyTarget(node.expression);
        if (localized === missingEditor || localized === missingMedia)
          trace(node.arguments[0], localized);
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

function fixture(source: string, filename = "fixture.tsx"): Finding[] {
  const file = path.resolve(filename);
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

test("copy guard traces typed callbacks, component props, map items and rendered state", () => {
  const examples = [
    [
      "E5c",
      'function label(copyText: (key: string) => string) { return copyText("Unlisted guide"); }',
      "Unlisted guide",
    ],
    [
      "E5d",
      'function Hint({ copy }: { copy: ReturnType<typeof useEditorCopy> }) { return <p>{copy("Removed guide")}</p>; }',
      "Removed guide",
    ],
    [
      "E5e",
      'const copy = useMediaCopy(); function Widget() { const [message] = useState("Removed hash failure"); return <p>{copy(message)}</p>; }',
      "Removed hash failure",
    ],
    ["E6", 'const data = ["Voice over"]; <>{data.map((item) => <p>{item}</p>)}</>', "Voice over"],
    ["E7 initial", 'const [hint] = useState("Adjust levels"); <p>{hint}</p>', "Adjust levels"],
    [
      "E7 update",
      'const [hint, setHint] = useState(""); setHint("Levels look good"); <p>{hint}</p>',
      "Levels look good",
    ],
    ["E8", '<Tooltip content="Reset levels"><span /></Tooltip>', "Reset levels"],
    [
      "E9",
      'const levels = [{ id: "a", name: "Loud speech" }]; <>{levels.map((level) => <span key={level.id}>{level.name}</span>)}</>',
      "Loud speech",
    ],
    ["E11", '<Hint text="Check levels" />', "Check levels"],
    ["E13", 'export const metadata = { title: "New page" };', "New page"],
  ] as const;
  for (const [id, source, expected] of examples) {
    const file = id === "E13" ? "src/app/fixture.tsx" : "fixture.tsx";
    assert.ok(
      fixture(source, file).some(({ text }) => text === expected),
      id,
    );
  }
  assert.ok(
    fixture(
      'const failure = { message: "Unmapped proxy error" };',
      "src/composition/fixture-proxy.ts",
    ).some(({ text }) => text === "Unmapped proxy error"),
  );
});

test("UI copy guard rejects raw caught messages, defaults, formatting, reducer state and joined strings", () => {
  for (const [source, expected, context] of [
    [
      `const [hint, setHint] = useState("");
      try { throw new Error("Check gain"); } catch (failure) { setHint(failure.message); }
      <p>{hint}</p>`,
      "failure.message",
      "unlocalized caught error message",
    ],
    [
      'function Badge({ caption = "Unity gain" }) { return <small>{caption}</small>; } <Badge />',
      "Unity gain",
      "JSX child",
    ],
    [
      '<span>{formatCopy("{count} tracks muted", { count: 2 })}</span>',
      "{count} tracks muted",
      "JSX child",
    ],
    [
      'const [note, dispatch] = useReducer((_, next) => next, ""); dispatch("Mix saved locally"); <p>{note}</p>',
      "Mix saved locally",
      "JSX child",
    ],
    ['<span>{["Music", "level"].join(" ")}</span>', "Music", "JSX child"],
  ] as const) {
    assert.ok(
      fixture(source).some((finding) => finding.text === expected && finding.context === context),
      expected,
    );
  }
  assert.deepEqual(
    fixture(`const [hint, setHint] = useState("");
      try { throw new Error("Check gain"); } catch (failure) { setHint(localizeEditorError(failure.message, language)); }
      <p>{hint}</p>`),
    [],
  );
});

test("an aliased area copy helper reports only the missing key at its use", () => {
  const findings = fixture(`function useEditorCopy() { return () => "ثانيتان"; }
    const copyText = useEditorCopy();
    const t = copyText;
    <p>{t("Reset all mix levels")}</p>`);
  assert.deepEqual(
    findings.map(({ line, context, text }) => [line, context, text]),
    [[4, "missing catalogue key", "Reset all mix levels"]],
  );
});

test("Arabic catalogue values reject untranslated Latin runs and repeated English labels", () => {
  assert.deepEqual(parity("Mix controls", "إعدادات مزج الصوت Reset all levels"), [
    'copy: untranslated Latin words in "إعدادات مزج الصوت Reset all levels"',
  ]);
  assert.deepEqual(parity("Mix controls", "إعدادات مزج الصوت Mix controls"), [
    'copy: untranslated Latin words in "إعدادات مزج الصوت Mix controls"',
  ]);
  assert.deepEqual(parity("Open {one} {two} {three}", "افتح {one} {two} {three}"), []);
});

test("Arabic catalogue values need Arabic letters even when keys and parameters match", () => {
  assert.deepEqual(parity({ title: "Mix controls" }, { title: "Mix controls" }), [
    'copy.title: expected Arabic letters in "Mix controls"',
  ]);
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
  const files = [
    ...sources("src/presentation"),
    ...sources("src/app"),
    ...sources("src/composition").filter((file) => !/\.test\.tsx?$/.test(file)),
  ].map((file) => path.resolve(file));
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

// Exact catalogue path and value, with a reason for preserving non-Arabic text.
const arabicExceptions: readonly { key: string; value: string; reason: string }[] = [
  { key: "workspace.locale", value: "ar", reason: "BCP 47 language identifier" },
  {
    key: "workspace.settings.english",
    value: "English — left to right",
    reason: "English autonym with direction, for locating the English setting",
  },
  { key: "export.codec", value: "MP4 · H.264", reason: "Container and video codec names" },
  {
    key: "export.sampleCodec",
    value: "MP4 · H.264 / AAC",
    reason: "Container, video and audio codec names",
  },
];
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
    const findings: string[] = [];
    if (placeholders(en) !== placeholders(ar)) findings.push(`${key}: mismatched placeholders`);
    if (arabicExceptions.some((entry) => entry.key === key && entry.value === ar)) return findings;
    if (!/(?=\p{Script=Arabic})\p{L}/u.test(ar))
      findings.push(`${key}: expected Arabic letters in ${JSON.stringify(ar)}`);
    const outsidePlaceholders = ar.replace(/\{\w+\}/gu, " ");
    const latinRun =
      /\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*(?:\s+\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*){2}/gu;
    // A complete English label appended verbatim is also a leak, even if it has two words.
    const repeatedLabel =
      /^\p{Script=Latin}+(?:\s+\p{Script=Latin}+)+$/u.test(en) &&
      outsidePlaceholders.trimEnd().endsWith(` ${en}`);
    if (latinRun.test(outsidePlaceholders) || repeatedLabel)
      findings.push(`${key}: untranslated Latin words in ${JSON.stringify(ar)}`);
    return findings;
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
    parity(routeMetadataCopy.en, routeMetadataCopy.ar, "route metadata"),
    parity(globalCopy.en, globalCopy.ar, "global"),
    parity(switchCopy.en, switchCopy.ar, "language switch"),
    parity(exportCopy("en"), exportCopy("ar"), "export"),
    parity(fontCopy("en"), fontCopy("ar"), "fonts"),
    parity(componentGalleryCopy("en"), componentGalleryCopy("ar"), "motion graphics"),
    parity(capabilityEnglish, capabilityArabic, "capabilities"),
    parity(englishKeys(editorArabicCopy), editorArabicCopy, "editor"),
    parity(englishKeys(mediaArabicCopy), mediaArabicCopy, "media"),
    parity(englishKeys(workspaceFailures), workspaceFailures, "project API"),
    ...Object.entries(proxyErrorCopy).map(([key, [en, ar]]) => parity(en, ar, `proxy.${key}`)),
    ...Object.entries(readinessLabels).map(([key, [en, ar]]) => parity(en, ar, `readiness.${key}`)),
  ].flat();
  assert.deepEqual(reports, []);
});

test("editor durations use English singular and Arabic dual and few forms", () => {
  const en = editorCopyFor("en");
  const ar = editorCopyFor("ar");
  assert.equal(en("{count} seconds", { count: "1" }), "1 second");
  assert.equal(en("{count} seconds", { count: "2" }), "2 seconds");
  assert.equal(ar("{count} seconds", { count: "1" }), "1 ثانية");
  assert.equal(ar("{count} seconds", { count: "2" }), "ثانيتان");
  assert.equal(ar("{count} seconds", { count: "3" }), "3 ثوانٍ");
  assert.equal(ar("{count} seconds", { count: "10" }), "10 ثوانٍ");
  assert.equal(ar("{count} seconds", { count: "11" }), "11 ثانية");
  assert.equal(ar("{count} seconds", { count: "100" }), "100 ثانية");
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

test("generic request failures keep the caller's fallback copy (QA-FUQF73-1)", () => {
  for (const generic of ["PROJECT_REQUEST_FAILED", "The request was not completed."]) {
    assert.equal(
      localizeWorkspaceMessage(generic, "en", "The upload failed."),
      "The upload failed.",
    );
    assert.equal(localizeWorkspaceMessage(generic, "ar", "فشل الرفع."), "فشل الرفع.");
    assert.equal(localizeWorkspaceMessage(generic, "en"), "The request was not completed.");
    assert.equal(localizeWorkspaceMessage(generic, "ar"), "لم يكتمل الطلب.");
  }
  assert.equal(
    localizeWorkspaceMessage("raw upstream detail", "en", "The upload failed."),
    "The upload failed.",
  );
  assert.equal(
    localizeWorkspaceMessage("PROJECT_NOT_FOUND", "en", "The upload failed."),
    localizeWorkspaceMessage("The project was not found.", "en"),
  );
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

test("every mapped BFF code resolves in both languages and unknown text uses the consumer fallback", () => {
  assert.deepEqual(Object.keys(proxyErrorCopy).sort(), Object.values(proxyError).sort());
  for (const [code, [en, ar]] of Object.entries(proxyErrorCopy)) {
    assert.equal(localizeProxyError(code, "en"), en);
    assert.equal(localizeProxyError(code, "ar"), ar);
    assert.notEqual(en, code);
    assert.match(ar, /(?=\p{Script=Arabic})\p{L}/u);
  }
  for (const language of ["en", "ar"] as const) {
    assert.equal(localizeProxyError("FUTURE_PROXY_CODE", language), undefined);
    assert.equal(localizeProxyError("Private upstream sentence", language), undefined);
  }
});
