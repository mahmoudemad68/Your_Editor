"use client";

import { localizeCapabilityMessage, localizeEditorError } from "./capability-copy";
import { editorCopyFor, useEditorCopy, type EditorCopyKey } from "./copy";

import { PanelRightClose, PanelRightOpen, Upload } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  DemoPanelEdit,
  DemoPanelEditorApi,
  DemoPanelTimeline,
} from "../../contracts/demo-panels-port";
import type { CapabilityMessageParameters } from "../../contracts/capability-outcome";
import { isDemoId } from "../../contracts/identifiers";
import type { WorkspaceCapabilities } from "../../contracts/capabilities";
import type { Language } from "../../contracts/locale";
import type { TargetPlatform } from "../../contracts/platform-presets";
import type { EditorApi } from "../../editor-contract";
import type { LibraryItem } from "../../media-library-contract";
import type { ProjectRecord } from "../../project-contract";
import { CaptionControlsForm, useCaptionControls } from "../caption-controls";
import { cn } from "../cn";
import type { ExportBlocker } from "../export/export-model";
import { GlobalControls } from "../global/global-controls";
import { OfflineBanner } from "../global/offline-banner";
import { useMessages } from "../i18n";
import { LanguageToggle } from "../language-switcher";
import { usePreferenceStore } from "../preferences-provider";
import { contentLanguage } from "../text/content-language";
import { displayTextOr } from "../text/display-text";
import { Button, IconButton } from "../ui/button";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { Tabs } from "../ui/tabs";
import { ActivityDrawer } from "./activity-drawer";
import { AiAssistant } from "./ai-assistant";
import type { ClipMenuAction } from "./clip-menu";
import { Inspector } from "./inspector";
import { PanelDraftContext } from "./panel-draft";
import { createPreviewClock } from "./preview-clock";
import { PreviewStage, type PlaybackHandle, type PlaybackRange } from "./preview-stage";
import { ProjectBar } from "./project-bar";
import { ResourcePanel, ToolRail, type ResourceKind } from "./resource-panel";
import { AssetsPanel } from "./panels/assets-panel";
import { AudioPanel } from "./panels/audio-panel";
import { CaptionsPanel } from "./panels/captions-panel";
import { EffectsPanel } from "./panels/effects-panel";
import { SilencePanel } from "./panels/silence-panel";
import { demoCaptionView } from "./panels/caption-model";
import { demoToolLanes } from "./panels/demo-preview";
import { PanelPortal } from "./panels/panel-ui";
import { ShortcutsDialog } from "./shortcuts";
import { DEFAULT_RATE, clampUs, seconds, snapToFrame } from "./time";
import { Timeline, type ClipHandlers, type LaneFlags } from "./timeline";
import {
  captionItems,
  TRACK_NAMES,
  clipLabel,
  lanesFor,
  type TimelineItem,
  type TrackKind,
} from "./track-model";
import { useEditorController } from "./use-editor-controller";
import { useSilenceReview } from "./use-silence-review";

export type EditorLayout = "wide" | "desktop" | "compact" | "mobile";

const QUERIES: readonly [EditorLayout, string][] = [
  ["wide", "(min-width: 90rem)"],
  ["desktop", "(min-width: 80rem)"],
  ["compact", "(min-width: 48rem)"],
];
const PANEL_TOOLS = [
  { kind: "silences", label: "Silences" },
  { kind: "captions", label: "Captions" },
  { kind: "effects", label: "Effects" },
  { kind: "audio", label: "Audio" },
  { kind: "graphics", label: "Assets" },
] as const;
const panelTool = (value: string) => PANEL_TOOLS.find(({ kind }) => value === kind)?.kind;

/** Layout from the viewport width; "wide" when media queries are unavailable. */
function useEditorLayout(
  change: (next: EditorLayout, previous: EditorLayout) => void,
): EditorLayout {
  const [layout, setLayout] = useState<EditorLayout>("wide");
  const onChange = useRef(change);
  onChange.current = change;
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const lists = QUERIES.map(([, query]) => window.matchMedia(query));
    let previous: EditorLayout = "wide";
    const update = () => {
      const index = lists.findIndex((list) => list.matches);
      const next = index >= 0 ? QUERIES[index]![0] : "mobile";
      if (previous === next) return;
      onChange.current(next, previous);
      previous = next;
      setLayout(next);
    };
    update();
    lists.forEach((list) => list.addEventListener("change", update));
    return () => lists.forEach((list) => list.removeEventListener("change", update));
  }, []);
  return layout;
}

/**
 * Keeps the editor exactly one viewport tall below whatever sits above it (the demo banner),
 * by publishing that offset as `--editor-top` on the root element.
 */
function useViewportOffset(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || typeof window === "undefined") return;
    const update = () => {
      const top = Math.max(0, node.getBoundingClientRect().top + window.scrollY);
      node.style.setProperty("--editor-top", `${Math.round(top)}px`);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [ref]);
}

function isTyping(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="menu"]',
    ),
  );
}

const DEMO_NO_RESULT = "This sample has no prepared result for that edit.";
const LIVE_NO_COMMAND = "The live editor has no command for this yet.";

type OwnUndoKey =
  | "Caption edits have their own undo in Captions or the Inspector."
  | "Silence edits have their own undo in Silences.";

type WorkspaceMessage =
  | { kind: "copy"; key: EditorCopyKey }
  | { kind: "blocked"; reason: string }
  | {
      kind: "clip";
      key:
        | "That line is outside the part of the source {clip} keeps."
        | "Move the playhead inside {clip} to split it.";
      number: number;
    }
  | { kind: "trim"; edge: "start" | "end"; at: string }
  | { kind: "delete"; reason: typeof DEMO_NO_RESULT | typeof LIVE_NO_COMMAND }
  | {
      kind: "history";
      fallback: "Undo is not available here." | "Redo is not available here.";
      reason: string;
      parameters: CapabilityMessageParameters | undefined;
      /** Edits that have their own undo, which this control does not reach. */
      ownUndo?: readonly OwnUndoKey[];
    };

function workspaceMessageText(message: WorkspaceMessage, language: Language) {
  const copyText = editorCopyFor(language);
  switch (message.kind) {
    case "copy":
      return copyText(message.key);
    case "blocked":
      return localizeEditorError(message.reason, language);
    case "clip":
      return copyText(message.key, { clip: `${copyText("Clip")} ${message.number}` });
    case "trim":
      return copyText("Trim {edge} draft set to {at} s. Apply trim to save it.", {
        edge: copyText(message.edge),
        at: message.at,
      });
    case "delete":
      return copyText("Delete is not available: {reason}", { reason: copyText(message.reason) });
    case "history": {
      const reason = localizeCapabilityMessage(
        message.reason,
        language,
        copyText(message.fallback),
        message.parameters,
      );
      return [reason, ...(message.ownUndo ?? []).map((key) => copyText(key))].join(" ");
    }
  }
}

export function EditorWorkspace({
  projectId,
  mediaId,
  initialTimelineId,
  api,
  workspace,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api: EditorApi;
  workspace: WorkspaceCapabilities | null;
}) {
  const copyText = useEditorCopy();
  const { language, liveRuns } = useMessages();
  const mode = workspace?.mode.kind ?? "live";
  const history = workspace?.history ?? null;
  const [chosenMedia, setChosenMedia] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: WorkspaceMessage; announcedIn: Language } | null>(
    null,
  );
  const preferences = usePreferenceStore();
  function showNotice(message: WorkspaceMessage) {
    const announcedIn = preferences.getSnapshot().language;
    // Repeating an identical message while it is visible leaves its dismissal timer in place.
    setNotice((previous) =>
      previous && JSON.stringify(previous.message) === JSON.stringify(message)
        ? previous
        : { message, announcedIn },
    );
  }
  const editorBody = useRef<HTMLDivElement>(null);
  const timelineRegion = useRef<HTMLDivElement>(null);
  const activityRegion = useRef<HTMLElement>(null);
  const [reservedLayout, setReservedLayout] = useState<{
    projectId: string;
    initialTimelineId: string | undefined;
    mobile: { body: number; timeline: number } | null;
    activityHeight: number | undefined;
  } | null>(null);
  const reserveClearedLayout = useCallback(() => {
    const timeline = timelineRegion.current;
    if (!timeline) return;
    const body = editorBody.current;
    // Mobile panels size to their contents. On desktop, the activity footer
    // shares the viewport height with the preview and timeline.
    setReservedLayout({
      projectId,
      initialTimelineId,
      mobile: body
        ? {
            body: body.getBoundingClientRect().height,
            timeline: timeline.getBoundingClientRect().height,
          }
        : null,
      activityHeight: activityRegion.current?.getBoundingClientRect().height,
    });
    setNotice(null);
  }, [projectId, initialTimelineId]);
  const controller = useEditorController({
    projectId,
    ...((chosenMedia ?? mediaId) ? { mediaId: (chosenMedia ?? mediaId)! } : {}),
    ...(initialTimelineId ? { initialTimelineId } : {}),
    api,
    history,
    // Read at call time, after this render has computed the role and the lane flags.
    access: () => ({
      readOnly: readOnlyReason,
      trackLocked: videoLocked,
      audioTrackLocked: audioLocked,
    }),
    onBlocked: (reason) => showNotice({ kind: "blocked", reason }),
    onClearProtected: reserveClearedLayout,
    ...(mode === "live"
      ? {
          onNewVersion: () =>
            showNotice({
              kind: "copy",
              key: "The saved timeline changed. This is the latest version.",
            }),
        }
      : {}),
  });
  const { stored, clip, saveState, conflict, review, error } = controller;
  const clearedLayout =
    !stored &&
    reservedLayout?.projectId === projectId &&
    reservedLayout.initialTimelineId === initialTimelineId
      ? reservedLayout
      : null;
  const guard = (intent: Parameters<typeof controller.blockReason>[0]) => {
    const reason = controller.blockReason(intent);
    return reason ? copyText(reason) : null;
  };
  const rootRef = useRef<HTMLElement>(null);
  const resourceAside = useRef<HTMLElement>(null);
  useViewportOffset(rootRef);
  const clock = useMemo(() => createPreviewClock(), []);
  const playback = useRef<PlaybackHandle>(null);
  const [previewRange, setPreviewRange] = useState<PlaybackRange | null>(null);
  const renderButton = useRef<HTMLButtonElement>(null);
  const previewRegion = useRef<HTMLDivElement>(null);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [resource, setResource] = useState<ResourceKind>("media");
  const [rightTab, setRightTab] = useState("inspector");
  const [toolBody, setToolBody] = useState<HTMLDivElement | null>(null);
  const [toolInspector, setToolInspector] = useState<HTMLDivElement | null>(null);
  const [captionPlatform, setCaptionPlatform] = useState<TargetPlatform>("reels");
  const [captionHighlight, setCaptionHighlight] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [flags, setFlags] = useState<Record<string, LaneFlags>>({});
  const [projectLookup, setProjectLookup] = useState<{
    projects: WorkspaceCapabilities["projects"];
    projectId: string;
    project: ProjectRecord | null;
  } | null>(null);
  const [mediaItems, setMediaItems] = useState<readonly LibraryItem[] | null>(null);
  const projects = workspace?.projects;
  const currentProjectLookup =
    projectLookup?.projects === projects && projectLookup?.projectId === projectId
      ? projectLookup
      : null;
  const project = currentProjectLookup?.project ?? null;

  const layout = useEditorLayout((next, previous) => {
    const active = previous === "mobile" ? panelTool(rightTab) : leftOpen && panelTool(resource);
    setLeftOpen(next === "wide" || (next !== "mobile" && Boolean(active)));
    setRightOpen(next !== "desktop" || !active);
    if (!active) return;
    setResource(active);
    setRightTab(next === "mobile" ? active : "inspector");
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest("[data-panel-portal]")) {
      // A responsive slot can unmount before its replacement mounts. Restore the same DOM node.
      requestAnimationFrame(() => {
        if (focused.isConnected && document.activeElement === document.body) focused.focus();
      });
    }
  });

  useEffect(() => {
    if (!projects) return;
    let alive = true;
    const settle = (project: ProjectRecord | null) => {
      if (alive) setProjectLookup({ projects, projectId, project });
    };
    void projects.listProjects().then(
      (result) =>
        settle(result.ok ? (result.data.find((item) => item.id === projectId) ?? null) : null),
      () => settle(null),
    );
    return () => {
      alive = false;
    };
  }, [projects, projectId]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const rate = stored?.timeline.composition.frameRate ?? DEFAULT_RATE;
  // A kept draft stays on `stored`, while the preview already shows the newer saved version. The
  // playhead, the scrubber and the transport follow the version in the preview.
  const previewed = review ?? stored;
  const previewRate = previewed?.timeline.composition.frameRate ?? DEFAULT_RATE;
  const duration = previewed ? BigInt(previewed.timeline.composition.durationUs) : 0n;
  const draftDuration = stored ? BigInt(stored.timeline.composition.durationUs) : 0n;
  const demoApi =
    mode === "demo" && isDemoId(projectId) && "editDemoPanel" in api && "prepareDemoSidecar" in api
      ? (api as DemoPanelEditorApi)
      : null;
  const demoTimeline =
    demoApi && stored && isDemoId(stored.timeline.id) ? (stored as DemoPanelTimeline) : null;
  const captionView = useMemo(
    () => (demoTimeline ? demoCaptionView(demoTimeline) : stored),
    [demoTimeline, stored],
  );
  const lanes = useMemo(() => {
    const base = lanesFor(captionView);
    return demoTimeline ? demoToolLanes(base, demoTimeline, copyText) : base;
  }, [captionView, copyText, demoTimeline]);
  const captions = useMemo(() => (captionView ? captionItems(captionView) : []), [captionView]);
  const captionStyles = useMemo(
    () => new Map(captionView?.timeline.captionsV1?.map((track) => [track.id, track.style])),
    [captionView],
  );
  const sourceTrack = captionView?.timeline.captionsV1?.find(
    (track) => track.assetId === clip?.sourceId,
  );
  const activeTool = layout === "mobile" ? panelTool(rightTab) : leftOpen && panelTool(resource);
  const captionVisible = activeTool === "captions";
  const readOnly = project?.role === "viewer";
  const readOnlyReason = readOnly ? "You have view access only. Editing is disabled." : null;
  const projectName = displayTextOr(
    project?.name ?? "",
    mode === "demo" ? copyText("Sample project") : copyText("Project"),
  );
  const aiChanged =
    controller.changed?.source === "ai" ? controller.changed.ids : new Set<string>();
  const captionLane = lanes.find((lane) => lane.kind === "caption");
  const videoLane = lanes.find((lane) => lane.kind === "video");
  const audioLane = lanes.find((lane) => lane.kind === "audio");
  const soloed = lanes.some((lane) => flags[lane.id]?.solo);
  const videoLocked = Boolean(videoLane && flags[videoLane.id]?.locked);
  const audioLocked = Boolean(audioLane && flags[audioLane.id]?.locked);
  const videoMuted = Boolean(
    videoLane && (flags[videoLane.id]?.muted || (soloed && !flags[videoLane.id]?.solo)),
  );

  const showToolInspector =
    layout === "wide" &&
    rightOpen &&
    rightTab === "inspector" &&
    leftOpen &&
    (resource === "captions" || (demoApi && (resource === "effects" || resource === "audio")));
  const inspectorTarget = showToolInspector ? toolInspector : null;
  const captionBlocked = guard("caption");
  const noDemoTimeline = !demoTimeline ? copyText("Open a sample timeline to make changes.") : null;
  const panelBlocked = guard("panel") ?? noDemoTimeline;
  const audioBlocked = guard("audio") ?? noDemoTimeline;
  const liveCaptions = useCaptionControls({
    projectId,
    stored: mode === "live" ? stored : null,
    assetId: clip?.sourceId ?? null,
    disabled: mode !== "live" || Boolean(captionBlocked),
    onSaved: controller.onSaved,
    onUnavailable: controller.clearProtected,
    onFailure: controller.onCaptionFailure,
    run: (action) => controller.runPanelAction("caption", action),
  });

  const silences = useSilenceReview({
    api: workspace?.silence ?? null,
    projectId,
    stored,
    clipId: clip?.sourceId ? clip.id : null,
    open: activeTool === "silences",
    run: (action) => controller.runPanelAction("silence", action),
    reload: async () => {
      if (stored && !controller.blockReason("reload")) await controller.load(stored.timeline.id);
    },
    onSaved: controller.onSaved,
    onDenied: (message) => {
      controller.setError({ code: message });
      controller.clearProtected();
    },
  });

  async function saveDemoEdit(edit: DemoPanelEdit) {
    if (!demoApi || !demoTimeline) return false;
    const intent = edit.kind === "effect" ? "panel" : edit.kind === "mix" ? "audio" : "caption";
    return Boolean(
      await controller.runPanelAction(intent, async (signal) => {
        try {
          const result = await demoApi.editDemoPanel(
            projectId,
            demoTimeline.timeline.id,
            demoTimeline.stateSha256,
            edit,
            signal,
          );
          if (signal.aborted) return false;
          if (!result.ok) {
            controller.onCaptionFailure(result.status);
            controller.setError({ code: result.message });
            return false;
          }
          controller.setError(null);
          controller.onDemoPanelSaved(result.data);
          showNotice({
            kind: "copy",
            key:
              edit.kind === "caption-style"
                ? "Sample caption style saved."
                : edit.kind === "caption-correction"
                  ? "Sample caption correction saved."
                  : edit.kind === "mix"
                    ? "Sample mix saved."
                    : "Sample effect updated.",
          });
          return true;
        } catch {
          if (!signal.aborted)
            controller.setError({ key: "The sample timeline edit could not be completed." });
          return false;
        }
      }),
    );
  }

  useEffect(() => {
    if (clock.get() > duration) clock.seek(duration);
  }, [clock, duration]);

  const sourceName = useCallback(
    (id: string | null) => mediaItems?.find((item) => item.id === id)?.displayFilename ?? null,
    [mediaItems],
  );

  function chooseResource(kind: ResourceKind) {
    if (leftOpen && resource === kind) {
      setLeftOpen(false);
      return;
    }
    setResource(kind);
    setLeftOpen(true);
    if (layout === "desktop") setRightOpen(false);
    if (layout === "wide" && (kind === "captions" || kind === "effects" || kind === "audio"))
      setRightTab("inspector");
  }

  /** Closes the resource panel; as a compact overlay, focus returns to its tool-rail trigger. */
  function closeResources() {
    setLeftOpen(false);
    if (layout !== "compact") return;
    rootRef.current
      ?.querySelector<HTMLButtonElement>('[data-editor-tools] button[tabindex="0"]')
      ?.focus();
  }

  function toggleRight() {
    const next = !rightOpen;
    setRightOpen(next);
    if (next && layout === "desktop") setLeftOpen(false);
  }

  function seekTimeline(at: bigint) {
    clock.seek(clampUs(snapToFrame(at, previewRate), duration));
  }

  function seekSource(sourceUs: bigint) {
    if (!clip) return;
    const sourceIn = BigInt(clip.inPoint),
      sourceOut = BigInt(clip.outPoint);
    if (sourceUs < sourceIn || sourceUs >= sourceOut) {
      showNotice({
        kind: "clip",
        key: "That line is outside the part of the source {clip} keeps.",
        number: controller.clips.findIndex((item) => item.id === clip.id) + 1,
      });
      return;
    }
    seekTimeline(BigInt(clip.timelineStartUs) + sourceUs - sourceIn);
  }

  function splitAtPlayhead(target = clip) {
    if (!target || !stored) return;
    const blocked = controller.blockReason("split");
    if (blocked) {
      showNotice({ kind: "blocked", reason: blocked });
      return;
    }
    const at = snapToFrame(clock.get(), rate);
    const from = BigInt(target.timelineStartUs);
    const to = from + BigInt(target.outPoint) - BigInt(target.inPoint);
    if (at <= from || at >= to) {
      showNotice({
        kind: "clip",
        key: "Move the playhead inside {clip} to split it.",
        number: controller.clips.findIndex((item) => item.id === target.id) + 1,
      });
      return;
    }
    controller.setSplit(seconds(String(at)));
    void controller.mutate("split", { clip: target, atUs: String(at) });
  }

  function trimEdgeToPlayhead(edge: "start" | "end", target = clip) {
    if (!target) return;
    const blocked = controller.blockReason("draft");
    if (blocked) {
      showNotice({ kind: "blocked", reason: blocked });
      return;
    }
    if (target.id !== clip?.id) controller.setSelected(target.id);
    const at = seconds(String(snapToFrame(clock.get(), rate)));
    if (edge === "start") controller.setStart(at);
    else controller.setEnd(at);
    showNotice({ kind: "trim", edge, at });
  }

  const unavailableEdit = mode === "demo" ? DEMO_NO_RESULT : LIVE_NO_COMMAND;
  const handlers: ClipHandlers = {
    select(item: TimelineItem) {
      if (item.clip) controller.setSelected(item.id);
      else seekTimeline(item.from);
    },
    actions(item: TimelineItem): ClipMenuAction[] {
      const target = item.clip;
      const draftBlocked = guard("draft");
      return [
        {
          label: copyText("Split at playhead"),
          shortcut: "S",
          unavailable: guard("split"),
          onSelect: () => splitAtPlayhead(target),
        },
        {
          label: copyText("Set trim start to playhead"),
          shortcut: "[",
          unavailable: draftBlocked,
          onSelect: () => trimEdgeToPlayhead("start", target),
        },
        {
          label: copyText("Set trim end to playhead"),
          shortcut: "]",
          unavailable: draftBlocked,
          onSelect: () => trimEdgeToPlayhead("end", target),
        },
        {
          label: copyText("Duplicate clip"),
          shortcut: "Ctrl+D",
          unavailable: copyText(unavailableEdit),
          onSelect: () => {},
        },
        {
          label: copyText("Delete clip"),
          shortcut: "Delete",
          tone: "destructive",
          unavailable: copyText(unavailableEdit),
          onSelect: () => {},
        },
      ];
    },
    shortcut(item, event) {
      if (!item.clip || event.ctrlKey || event.metaKey || event.altKey) return false;
      if (event.key === "s" || event.key === "S") {
        splitAtPlayhead(item.clip);
        return true;
      }
      if (event.code === "BracketLeft" || event.code === "BracketRight") {
        trimEdgeToPlayhead(event.code === "BracketLeft" ? "start" : "end", item.clip);
        return true;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        showNotice({ kind: "delete", reason: unavailableEdit });
        return true;
      }
      return false;
    },
    dragTrim(item, edge, at) {
      if (!item.clip || guard("draft")) return;
      if (item.id !== clip?.id) controller.setSelected(item.id);
      if (edge === "start") controller.setStart(seconds(String(at)));
      else controller.setEnd(seconds(String(at)));
    },
  };

  const undoAvailability = history?.availability.undoTimeline;
  const redoAvailability = history?.availability.redoTimeline;
  const blockedHistory = stored ? controller.blockReason("history") : null;
  const historyBlock: WorkspaceMessage | null = blockedHistory
    ? { kind: "blocked", reason: blockedHistory }
    : null;
  const undoMessage: WorkspaceMessage | null = !undoAvailability?.available
    ? {
        kind: "history",
        fallback: "Undo is not available here.",
        reason: undoAvailability?.message ?? "",
        parameters: undoAvailability?.parameters,
        ownUndo:
          mode === "live"
            ? [
                "Caption edits have their own undo in Captions or the Inspector.",
                ...(workspace?.silence
                  ? (["Silence edits have their own undo in Silences."] as const)
                  : []),
              ]
            : [],
      }
    : controller.undoDepth === 0
      ? { kind: "copy", key: "Nothing to undo." }
      : historyBlock;
  const redoMessage: WorkspaceMessage | null = !redoAvailability?.available
    ? {
        kind: "history",
        fallback: "Redo is not available here.",
        reason: redoAvailability?.message ?? "",
        parameters: redoAvailability?.parameters,
      }
    : controller.redoDepth === 0
      ? { kind: "copy", key: "Nothing to redo." }
      : historyBlock;
  const undoReason = undoMessage ? workspaceMessageText(undoMessage, language) : null;
  const redoReason = redoMessage ? workspaceMessageText(redoMessage, language) : null;

  // Workspace shortcuts. They never fire while typing, or inside a dialog or menu.
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isTyping(event.target)) return;
    const target = event.target as HTMLElement | null;
    const inside =
      !target || target === document.body || Boolean(target.closest("[data-editor-root]"));
    if (!inside) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && (event.key === "z" || event.key === "Z" || event.key === "y")) {
      event.preventDefault();
      const redo = event.key === "y" || event.shiftKey;
      const message = redo ? redoMessage : undoMessage;
      if (message) showNotice(message);
      else void controller.step(redo ? "redo" : "undo");
      return;
    }
    if (mod || event.altKey) return;
    if (event.key === "?") {
      // In a workspace the global shortcut owns "?" and its on/off preference (UI-B9a).
      if (workspace) return;
      event.preventDefault();
      setShortcutsOpen(true);
    } else if (event.key === " " && !target?.closest("button, a, [role='tab'], [role='radio']")) {
      event.preventDefault();
      playback.current?.toggle();
    } else if (event.code === "Comma" || event.code === "Period") {
      event.preventDefault();
      playback.current?.stepFrames((event.code === "Comma" ? -1 : 1) * (event.shiftKey ? 10 : 1));
    } else if ((event.key === "s" || event.key === "S") && stored) {
      event.preventDefault();
      splitAtPlayhead();
    } else if ((event.code === "BracketLeft" || event.code === "BracketRight") && stored) {
      event.preventDefault();
      trimEdgeToPlayhead(event.code === "BracketLeft" ? "start" : "end");
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const backHref = mode === "demo" ? "/demo" : `/projects/${encodeURIComponent(projectId)}`;
  const createReason = guard("create");
  const createReasonId = useId();
  // What the export dialog must refuse in addition to the reasons it derives itself.
  const unsaved = Boolean(
    controller.draft || liveCaptions.dirty || controller.saveState === "saving",
  );
  const [panelDrafts, setPanelDrafts] = useState<ReadonlySet<string>>(() => new Set());
  const updatePanelDraft = useCallback((id: string, dirty: boolean) => {
    setPanelDrafts((previous) => {
      const next = new Set(previous);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const languageSwitchBlocked = unsaved || panelDrafts.size > 0;
  useEffect(() => {
    if (!languageSwitchBlocked) return;
    const confirmDiscard = (event: BeforeUnloadEvent) => {
      if (!preferences.needsDocumentNavigation()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", confirmDiscard);
    return () => window.removeEventListener("beforeunload", confirmDiscard);
  }, [preferences, languageSwitchBlocked]);
  const exportBlockers: ExportBlocker[] = [
    ...(unsaved ? (["unsaved"] as const) : []),
    ...(conflict ? (["conflict"] as const) : []),
  ];
  const home =
    workspace?.mode.kind === "demo"
      ? `/demo/workspaces/${encodeURIComponent(workspace.mode.scenarioId)}`
      : "/";
  const creatingMedia = chosenMedia ?? mediaId;
  const reloadId = stored?.timeline.id ?? initialTimelineId;
  const timelineLoading = !stored && (controller.loading || controller.pending === "reload");
  const loadFailed =
    !stored && !timelineLoading && Boolean(error) && Boolean(initialTimelineId || clearedLayout);
  const reloadTimeline =
    reloadId && !controller.loading && !(conflict && stored)
      ? () => void controller.load(reloadId)
      : null;

  const statusArea = (
    <>
      {conflict && stored ? (
        <div
          role="alert"
          className="grid gap-ui-8 border-b border-status-danger-text/50 bg-status-danger-surface px-ui-12 py-ui-8 text-status-danger-text"
        >
          <p className="ui-label">
            {copyText(
              "The saved timeline changed since you loaded it. Your draft values are kept and nothing was overwritten.",
            )}
          </p>
          {error && error !== copyText("The editing request could not be completed. Try again.") ? (
            <p className="ui-caption" dir="auto" lang={contentLanguage(error)}>
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-ui-8">
            <Button
              variant="secondary"
              size="sm"
              disabled={Boolean(guard("reload"))}
              onClick={() => void controller.load(stored.timeline.id, "review")}
            >
              {copyText("Review saved version")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={Boolean(guard("reload"))}
              onClick={() => void controller.load(stored.timeline.id)}
            >
              {copyText("Reload saved timeline")}
            </Button>
          </div>
          {review ? (
            <dl className="ui-caption grid grid-cols-[auto_1fr] gap-x-ui-12 gap-y-ui-4 text-text-primary">
              <dt>{copyText("Your draft is based on")}</dt>
              <dd className="timecode">
                {copyText("state {hash} · {count} clips · {duration} s", {
                  hash: stored.stateSha256.slice(-8),
                  count: controller.clips.length,
                  duration: seconds(stored.timeline.composition.durationUs),
                })}
              </dd>
              <dt>{copyText("Saved version now")}</dt>
              <dd className="timecode">
                {copyText("state {hash} · {count} clips · {duration} s", {
                  hash: review.stateSha256.slice(-8),
                  count: review.timeline.tracks.flatMap((track) => track.clips).length,
                  duration: seconds(review.timeline.composition.durationUs),
                })}
              </dd>
            </dl>
          ) : null}
        </div>
      ) : error && !loadFailed && !(stored === null && !controller.loading) ? (
        <p
          dir="auto"
          lang={contentLanguage(error ?? "")}
          role="alert"
          className="border-b border-border-default bg-status-danger-surface px-ui-12 py-ui-8 text-status-danger-text"
        >
          {error}
        </p>
      ) : null}
      {/* The global offline state (UI-05 J/07). Edits stay blocked by the guard while offline. */}
      <OfflineBanner />
      {/* A language change updates the visible notice without changing the announcement. */}
      <p role="status" className="sr-only" lang={notice?.announcedIn}>
        {notice ? workspaceMessageText(notice.message, notice.announcedIn) : ""}
      </p>
      {notice ? (
        <p
          aria-hidden="true"
          className="border-b border-border-default bg-status-info-surface px-ui-12 py-ui-4 text-sm text-status-info-text"
        >
          {workspaceMessageText(notice.message, language)}
        </p>
      ) : null}
    </>
  );

  const inspectorPanel = showToolInspector ? (
    <div
      ref={setToolInspector}
      aria-label={copyText("Tool properties")}
      role="region"
      className="min-w-0 p-ui-8"
    />
  ) : stored ? (
    <Inspector
      mode={mode}
      controller={controller}
      captionTools={
        mode === "live" && !captionVisible ? (
          <CaptionControlsForm controls={liveCaptions} reason={captionBlocked} />
        ) : undefined
      }
      rate={rate}
      guard={guard}
      sourceName={sourceName}
      onSplitAtPlayhead={() => splitAtPlayhead()}
    />
  ) : (
    <div className="grid gap-ui-8 p-ui-12">
      {timelineLoading ? (
        <>
          <Skeleton kind="text-block" />
          <Skeleton kind="text-block" />
        </>
      ) : (
        <p className="ui-caption text-text-secondary">
          {copyText("Select a timeline clip to inspect its properties.")}
        </p>
      )}
    </div>
  );

  const targetLabel =
    clip && stored
      ? copyText("{clip} and the whole timeline", { clip: clipLabel(stored, clip.id, copyText) })
      : copyText("the whole timeline");
  function renderTool(kind: ResourceKind) {
    switch (kind) {
      case "silences":
        return (
          <SilencePanel
            review={silences}
            mode={mode}
            rate={rate}
            clipLabel={clip && stored ? clipLabel(stored, clip.id, copyText) : null}
            canEdit={!readOnly && !(projects && !currentProjectLookup)}
            blocked={guard("silence")}
            reloadBlocked={guard("reload")}
            onPreview={async (startUs, endUs) =>
              (await playback.current?.playRange(startUs, endUs)) ?? false
            }
            previewing={previewRange}
            onStopPreview={() => playback.current?.stopRange()}
            onSelectClip={controller.setSelected}
          />
        );
      case "captions":
        return (
          <CaptionsPanel
            key={`${stored?.timeline.id ?? ""}:${sourceTrack?.id ?? ""}`}
            mode={mode}
            projectId={projectId}
            stored={stored}
            track={sourceTrack}
            rate={rate}
            onSeekSource={seekSource}
            live={liveCaptions}
            demo={demoApi}
            onSave={saveDemoEdit}
            blocked={captionBlocked}
            platform={captionPlatform}
            setPlatform={setCaptionPlatform}
            highlight={captionHighlight}
            setHighlight={setCaptionHighlight}
            captionsAvailable={captions.length > 0}
            inspectorTarget={inspectorTarget}
          />
        );
      case "effects":
        return (
          <EffectsPanel
            demo={Boolean(demoApi)}
            clip={clip}
            effects={demoTimeline?.demoPanels?.effects}
            blocked={panelBlocked}
            onSave={saveDemoEdit}
            inspectorTarget={inspectorTarget}
          />
        );
      case "audio":
        return (
          <AudioPanel
            demo={Boolean(demoApi)}
            mix={demoTimeline?.demoPanels?.mix}
            blocked={audioBlocked}
            onSave={saveDemoEdit}
            inspectorTarget={inspectorTarget}
          />
        );
      case "graphics":
        return (
          <AssetsPanel
            demo={mode === "demo"}
            assets={workspace?.assets ?? null}
            projectId={projectId}
          />
        );
      default:
        return null;
    }
  }

  const rightTabs = [
    { value: "inspector", label: copyText("Inspector"), panel: inspectorPanel },
    {
      value: "ai",
      label: copyText("AI assistant"),
      panel: (
        <AiAssistant
          mode={mode}
          agent={workspace?.agent ?? null}
          projectId={projectId}
          controller={controller}
          targetLabel={targetLabel}
          runBlocked={
            guard("run") ?? (liveCaptions.dirty ? liveRuns.assistant.unsavedCaptions : null)
          }
        />
      ),
    },
    ...(layout === "mobile"
      ? PANEL_TOOLS.map(({ kind, label }) => ({
          value: kind,
          label: copyText(label),
          panel:
            rightTab === kind ? (
              <section
                aria-label={copyText("{tool} panel", { tool: copyText(label) })}
                className="p-ui-12"
              >
                <h2 className="sr-only">{copyText(label)}</h2>
                <div ref={setToolBody} />
              </section>
            ) : null,
        }))
      : []),
  ];

  const resourcePanel = (
    <ResourcePanel
      kind={resource}
      mode={mode}
      projectId={projectId}
      clip={clip}
      rate={rate}
      media={workspace?.media ?? null}
      analysis={workspace?.analysis ?? null}
      body={activeTool && layout !== "mobile" ? <div ref={setToolBody} /> : null}
      mediaItems={mediaItems}
      setMediaItems={setMediaItems}
      onClose={closeResources}
      onSeekSource={seekSource}
      onUseForTimeline={stored ? null : (id) => setChosenMedia(id)}
      canCreate={!guard("create")}
    />
  );

  const center = previewed ? (
    <PreviewStage
      mode={mode}
      clock={clock}
      rate={previewRate}
      duration={duration}
      width={previewed.timeline.composition.width}
      height={previewed.timeline.composition.height}
      clip={clip}
      captions={captions}
      captionStyles={captionStyles}
      captionPlatform={captionVisible ? captionPlatform : undefined}
      highlightCaptions={captionHighlight}
      effects={clip ? demoTimeline?.demoPanels?.effects?.[clip.id] : undefined}
      captionsHidden={Boolean(captionLane && flags[captionLane.id]?.hidden)}
      muted={videoMuted}
      projectId={projectId}
      media={workspace?.media ?? null}
      saved={previewed}
      handle={playback}
      onRangeChange={setPreviewRange}
    />
  ) : timelineLoading ? (
    <div aria-hidden="true" className="grid h-full place-items-center p-ui-16">
      <Skeleton kind="card" className="h-full w-full max-w-md" />
    </div>
  ) : loadFailed ? (
    <div className="grid h-full place-items-center p-ui-16">
      <ErrorState
        context="media"
        title={copyText("The timeline could not be loaded")}
        description={
          <span role="alert" dir="auto" lang={contentLanguage(error ?? "")}>
            {error}
          </span>
        }
        action={
          reloadTimeline ? (
            <Button
              variant="secondary"
              disabled={Boolean(guard("reload"))}
              onClick={reloadTimeline}
            >
              {copyText("Retry")}
            </Button>
          ) : null
        }
      />
    </div>
  ) : (
    <div className="grid h-full place-items-center p-ui-16">
      <EmptyState
        context="media"
        title={copyText("No timeline yet")}
        description={
          <span className="grid gap-ui-8">
            <span>
              {creatingMedia
                ? copyText("Create a single-video timeline from the selected source.")
                : copyText("Choose a validated video in Media, or upload one first.")}
            </span>
            {error ? (
              <span
                role="alert"
                dir="auto"
                lang={contentLanguage(error ?? "")}
                className="text-status-danger-text"
              >
                {error}
              </span>
            ) : null}
          </span>
        }
        action={
          <span className="flex flex-wrap justify-center gap-ui-8">
            <Button
              disabled={Boolean(createReason) || !creatingMedia}
              aria-describedby={createReason ? createReasonId : undefined}
              onClick={() => void controller.mutate("create")}
            >
              {copyText("Create timeline from video")}
            </Button>
            {mode === "live" ? (
              <Button asChild variant="secondary">
                <a href={`/projects/${encodeURIComponent(projectId)}`}>
                  <Upload size={16} aria-hidden="true" />
                  {" " + copyText("Upload media") + " "}
                </a>
              </Button>
            ) : null}
            {createReason ? (
              <span id={createReasonId} className="ui-caption basis-full text-text-secondary">
                {createReason}
              </span>
            ) : null}
          </span>
        }
      />
    </div>
  );

  const timeline = stored ? (
    <Timeline
      variant={layout === "mobile" ? "scrubber" : "full"}
      timelineId={stored.timeline.id}
      stateSha256={stored.stateSha256}
      lanes={lanes}
      duration={duration}
      lanesDuration={draftDuration}
      rate={previewRate}
      clock={clock}
      selectedId={controller.selected}
      aiChanged={aiChanged}
      flags={flags}
      onFlag={(laneId, key) =>
        setFlags((current) => ({
          ...current,
          [laneId]: { ...current[laneId], [key]: !current[laneId]?.[key] },
        }))
      }
      handlers={handlers}
      editable={!guard("draft") && !conflict}
      emptyLaneText={(kind: TrackKind) =>
        kind === "caption"
          ? copyText("No captions on this timeline")
          : mode === "demo"
            ? copyText("No {kind} items in this sample", {
                kind: language === "ar" ? copyText(TRACK_NAMES[kind]) : kind,
              })
            : copyText("Separate {kind} tracks are not available yet", {
                kind: language === "ar" ? copyText(TRACK_NAMES[kind]) : kind,
              })
      }
      onTrimSplit={() => {
        setRightOpen(true);
        setRightTab("inspector");
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLInputElement>("#editor-trim-split input")
            ?.focus({ preventScroll: false }),
        );
      }}
      onShortcuts={() => setShortcutsOpen(true)}
      menuFooter={copyText("Edits keep clip placement; ripple is off.")}
    />
  ) : clearedLayout ? (
    <div aria-hidden="true" className="flex-1 border-t border-border-default bg-bg" />
  ) : (
    <section
      aria-busy={timelineLoading || undefined}
      className="grid content-start gap-ui-8 border-t border-border-default bg-bg p-ui-12"
    >
      <h2 className="text-base font-semibold">{copyText("Timeline")}</h2>
      {timelineLoading ? (
        <>
          <Skeleton kind="list-row" />
          <Skeleton kind="list-row" />
        </>
      ) : (
        <p className="ui-caption text-text-secondary">
          {copyText("The timeline appears here once it exists.")}
        </p>
      )}
    </section>
  );

  const mobile = layout === "mobile";
  const overlayLeft = layout === "compact";

  return (
    <main
      ref={rootRef}
      id="main-content"
      tabIndex={-1}
      aria-label={copyText("Video editor")}
      data-editor-root
      data-layout={layout}
      aria-busy={controller.loading || undefined}
      onKeyDown={(event) => {
        if (
          !overlayLeft ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !(event.target instanceof Node) ||
          !resourceAside.current?.contains(event.target)
        )
          return;
        event.preventDefault();
        closeResources();
      }}
      className={cn(
        "flex min-w-0 flex-col bg-bg text-text-primary",
        mobile ? "min-h-dvh" : "h-[calc(100dvh-var(--editor-top,0px))] min-h-[40rem]",
      )}
    >
      <h1 className="sr-only">
        <bdi dir="auto" lang={contentLanguage(projectName)}>
          {projectName}
        </bdi>
      </h1>
      <ProjectBar
        mode={mode}
        projectName={projectName}
        backHref={backHref}
        role={project?.role ?? null}
        projectPending={Boolean(projects && !currentProjectLookup)}
        saveState={timelineLoading ? "loading" : loadFailed ? "unloaded" : saveState}
        version={stored ? stored.stateSha256.slice(-8) : null}
        hasTimeline={Boolean(reloadId)}
        undo={{
          disabled: Boolean(undoReason),
          reason: undoReason,
          run: () => void controller.step("undo"),
        }}
        redo={{
          disabled: Boolean(redoReason),
          reason: redoReason,
          run: () => void controller.step("redo"),
        }}
        onReload={reloadTimeline}
        reloadDisabled={Boolean(guard("reload"))}
        onPreview={() =>
          previewRegion.current?.querySelector<HTMLElement>("button, [tabindex]")?.focus()
        }
        onExport={() => {
          setDrawerOpen(true);
          // Open the export dialog directly; a disabled render button shows its reason instead.
          const button = renderButton.current;
          if (button && !button.disabled) button.click();
          else requestAnimationFrame(() => renderButton.current?.focus());
        }}
        utilities={
          <>
            {workspace ? <GlobalControls home={home} /> : null}
            <LanguageToggle unsaved={languageSwitchBlocked} />
          </>
        }
      />
      {statusArea}
      <div
        ref={stored && mobile ? editorBody : null}
        className={cn("relative flex min-h-0 min-w-0 flex-1", mobile && "flex-col")}
        style={mobile ? { minBlockSize: clearedLayout?.mobile?.body } : undefined}
      >
        {!mobile ? <ToolRail active={resource} open={leftOpen} onChoose={chooseResource} /> : null}
        {leftOpen && !mobile ? (
          <aside
            ref={resourceAside}
            aria-label={copyText("Resources")}
            className={cn(
              "flex min-h-0 w-72 shrink-0 flex-col border-e border-border-default",
              overlayLeft && "absolute inset-y-0 start-ui-64 z-20 shadow-ui-lg",
            )}
          >
            {resourcePanel}
          </aside>
        ) : null}
        <div
          ref={previewRegion}
          className={cn("flex min-h-0 min-w-0 flex-1 flex-col", mobile && "h-[50vh] flex-none")}
        >
          {center}
        </div>
        {rightOpen || mobile ? (
          <aside
            aria-label={copyText("Inspector and assistant")}
            className={cn(
              "flex min-h-0 shrink-0 flex-col overflow-hidden border-s border-border-default bg-surface",
              mobile ? "w-full border-s-0 border-t" : layout === "compact" ? "w-80" : "w-[22rem]",
            )}
          >
            <div className="flex min-h-0 flex-1 items-start gap-ui-8 px-ui-8 pt-ui-8">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col self-stretch">
                <Tabs
                  className="flex min-h-0 flex-1 flex-col [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:overflow-y-auto"
                  label={copyText("Inspector and assistant")}
                  value={rightTab}
                  onValueChange={setRightTab}
                  options={rightTabs}
                />
              </div>
              {!mobile ? (
                <IconButton
                  aria-label={copyText("Collapse inspector panel")}
                  size="sm"
                  directional
                  icon={<PanelRightClose size={16} />}
                  onClick={toggleRight}
                />
              ) : null}
            </div>
          </aside>
        ) : (
          <IconButton
            aria-label={copyText("Open inspector panel")}
            className="absolute end-ui-8 top-ui-8 z-10"
            size="sm"
            directional
            icon={<PanelRightOpen size={16} />}
            onClick={toggleRight}
          />
        )}
      </div>
      {activeTool ? (
        <PanelDraftContext.Provider value={updatePanelDraft}>
          <PanelPortal key={activeTool} target={toolBody}>
            {renderTool(activeTool)}
          </PanelPortal>
        </PanelDraftContext.Provider>
      ) : null}
      <div
        ref={stored ? timelineRegion : null}
        className={cn("flex min-h-0 flex-col", mobile ? "" : "h-[clamp(13rem,34vh,22rem)]")}
        style={mobile ? { minBlockSize: clearedLayout?.mobile?.timeline } : undefined}
      >
        {timeline}
      </div>
      <ActivityDrawer
        mode={mode}
        available={Boolean(workspace)}
        projectId={projectId}
        projectName={project?.name ?? ""}
        stored={stored}
        canRender={!readOnly}
        blockers={exportBlockers}
        locale={language}
        history={history}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        guard={guard}
        renderState={controller.renderState}
        onRenderStateChange={controller.onRenderStateChange}
        onConflict={controller.markConflict}
        overlay={!mobile}
        sectionRef={stored && !mobile ? activityRegion : null}
        minBlockSize={mobile ? undefined : clearedLayout?.activityHeight}
        renderButtonRef={renderButton}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </main>
  );
}
