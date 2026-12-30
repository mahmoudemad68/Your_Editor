import { IDBFactory } from "fake-indexeddb";
import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DemoPanelEditorApi } from "../contracts/demo-panels-port";
import type { EditorTimeline } from "../editor-contract";
import { demoFixture, demoScenarioSummaries } from "../infrastructure/demo/scenarios";
import { createDemoWorkspace } from "../infrastructure/demo/workspace";
import { DemoEditor } from "../presentation/editor/demo-editor";
import { EditorWorkspace } from "../presentation/editor/editor-workspace";
import { AssetsPanel } from "../presentation/editor/panels/assets-panel";
import { captionGuide, serializeSidecar } from "../presentation/editor/panels/caption-model";
import { CaptionSidecar } from "../presentation/editor/panels/caption-sidecar";
import { initialCaptionStyle } from "../presentation/editor/panels/caption-style";
import { ResourcePanel } from "../presentation/editor/resource-panel";
import { DEFAULT_RATE } from "../presentation/editor/time";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";

afterEach(cleanup);

const SCENARIO = "mixed-language";
const timeline = () => screen.findByRole("region", { name: "Timeline" });
const sha = () =>
  screen.getByRole("region", { name: "Timeline" }).getAttribute("data-timeline-sha256");
const tool = (name: string) =>
  within(screen.getByRole("toolbar", { name: "Editing tools" })).getByRole("button", { name });
const panel = (name: string) => within(screen.getByRole("region", { name: `${name} panel` }));

const properties = (name: string) => {
  const region = screen.queryByRole("region", { name: "Tool properties" });
  return region ? within(region) : panel(name);
};

async function demo(
  script?: Record<string, "failure">,
  language: "en" | "ar" = "en",
  scenarioId = SCENARIO,
) {
  const workspace = createDemoWorkspace(scenarioId, {
    stepMs: 10,
    mediaIndexedDB: new IDBFactory(),
    ...(script ? { script } : {}),
  });
  const scenario = demoScenarioSummaries().find((entry) => entry.scenarioId === scenarioId);
  assert.ok(workspace && scenario);
  render(
    <PreferencesProvider language={language}>
      <div dir="rtl">
        <WorkspaceProvider capabilities={workspace}>
          <DemoEditor scenario={scenario} />
        </WorkspaceProvider>
      </div>
    </PreferencesProvider>,
  );
  await screen.findByRole("region", { name: language === "ar" ? "الخط الزمني" : "Timeline" });
  return { workspace, scenario };
}

for (const language of ["en", "ar"] as const) {
  const arabic = language === "ar";
  test(`asset review shows safe failed-port copy in ${language}`, async () => {
    const marker = "asset port diagnostic marker";
    render(
      <PreferencesProvider language={language}>
        <AssetsPanel
          demo
          projectId="demo_project_mixed_language"
          assets={{
            availability: { list: { available: true } },
            list: async () => ({ kind: "error", message: marker, retryable: true }),
          }}
        />
      </PreferencesProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: arabic ? "المراجعة" : "Review" }));
    assert.equal(
      (await screen.findByRole("alert")).textContent,
      arabic
        ? "تعذّر تحميل مراجعة الأصول التجريبية."
        : "The sample asset review could not be loaded.",
    );
    assert.doesNotMatch(document.body.textContent ?? "", new RegExp(marker));
  });

  test(`demo caption validation shows the seconds error in ${language}`, async () => {
    const { workspace } = await demo(undefined, language);
    try {
      fireEvent.click(screen.getByRole("button", { name: arabic ? "الترجمة" : "Captions" }));
      fireEvent.click(
        screen.getByRole("button", {
          name: arabic ? "تصحيح الإشارة المحدّدة · تجريبي" : "Correct selected cue · Demo",
        }),
      );
      const form = within(
        screen.getByRole("form", {
          name: arabic ? "تصحيح الترجمة التجريبية" : "Demo caption correction",
        }),
      );
      const english = "Enter non-negative seconds with at most six decimal places.";
      for (const value of ["abc", "1.1234567"]) {
        fireEvent.change(
          form.getByLabelText(arabic ? "البداية (بالثواني في المصدر)" : "Start (source seconds)"),
          { target: { value } },
        );
        fireEvent.click(
          form.getByRole("button", {
            name: arabic ? "حفظ التصحيح التجريبي" : "Save demo correction",
          }),
        );
        assert.equal(
          form.getByRole("alert").textContent,
          arabic ? "أدخل عدد ثوانٍ غير سالب، بست منازل عشرية على الأكثر." : english,
        );
        if (arabic) assert.equal(form.queryByText(english), null);
      }
    } finally {
      workspace.dispose();
    }
  });

  test(`demo timeline conflict gives precise recovery guidance in ${language}`, async () => {
    const { workspace } = await demo(undefined, language, "failures");
    try {
      fireEvent.change(
        screen.getByLabelText(
          arabic ? "نهاية القص (بالثواني على الخط الزمني)" : "Trim end (timeline seconds)",
        ),
        { target: { value: "9" } },
      );
      fireEvent.click(screen.getByRole("button", { name: arabic ? "تطبيق القصّ" : "Apply trim" }));
      const detail = arabic
        ? "تعارض محاكى: تغيّر الخط الزمني التجريبي. أعد تحميله لمراجعته."
        : "Simulated conflict: the sample timeline changed. Reload to review it.";
      const alert = (await screen.findByText(detail)).closest('[role="alert"]');
      assert.ok(alert);
      assert.doesNotMatch(alert.textContent ?? "", /try again|حاول مجددًا/iu);
    } finally {
      workspace.dispose();
    }
  });

  test(`demo sidecar without retained captions shows the precise error in ${language}`, async () => {
    const sample = demoFixture(SCENARIO);
    assert.ok(sample);
    const timeline = {
      ...sample.timeline,
      timeline: { ...sample.timeline.timeline, captionsV1: [] },
    };
    render(
      <PreferencesProvider language={language}>
        <CaptionSidecar ready prepare={async () => ({ ok: true, data: timeline })} />
      </PreferencesProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: arabic ? "إعداد ملف ترجمة تجريبي" : "Prepare demo caption file",
      }),
    );
    assert.equal(
      (await screen.findByRole("alert")).textContent,
      arabic
        ? "لا توجد ترجمات متبقية في العيّنة لتصديرها."
        : "There are no retained sample captions to export.",
    );
  });
}

for (const { language, copy, action } of [
  {
    language: "en",
    copy: "No media in this project yet. Open the media library to add a sample video.",
    action: "Open media library",
  },
  {
    language: "ar",
    copy: "لا توجد وسائط في هذا المشروع بعد. افتح مكتبة الوسائط لإضافة فيديو تجريبي.",
    action: "فتح مكتبة الوسائط",
  },
] as const) {
  for (const mode of ["demo", "live"] as const) {
    test(`empty ${mode} editor media shows the appropriate action in ${language}`, () => {
      const projectId = "demo_project_mixed_language";
      render(
        <PreferencesProvider language={language}>
          <ResourcePanel
            kind="media"
            mode={mode}
            projectId={projectId}
            clip={undefined}
            rate={DEFAULT_RATE}
            media={{
              listMedia: async () => ({ ok: true, data: [] }),
              getMediaPreview: async () => ({ ok: false, status: 404, message: "Unavailable" }),
              getSpeechSlice: async () => ({ ok: false, status: 404, message: "Unavailable" }),
            }}
            analysis={null}
            body={null}
            mediaItems={[]}
            setMediaItems={() => {}}
            onClose={() => {}}
            onSeekSource={() => {}}
            onUseForTimeline={null}
            canCreate={false}
          />
        </PreferencesProvider>,
      );
      if (mode === "demo") {
        assert.ok(screen.getByText(copy));
        assert.equal(
          screen.getByRole("link", { name: action }).getAttribute("href"),
          `/demo/projects/${projectId}/media`,
        );
        assert.equal(screen.queryByRole("button", { name: "Upload" }), null);
      } else {
        assert.ok(
          screen.getByText(
            language === "ar"
              ? "لا توجد وسائط في هذا المشروع بعد."
              : "No media in this project yet.",
          ),
        );
        assert.equal(
          screen
            .getByRole("link", { name: language === "ar" ? "رفع" : "Upload" })
            .getAttribute("href"),
          `/projects/${projectId}`,
        );
        assert.equal(screen.queryByRole("link", { name: action }), null);
      }
      assert.equal(document.querySelector('input[type="file"]'), null);
    });
  }
}

test("live captions display source intervals and bidi text, with exact-hash style-only writes", async () => {
  const projectId = "018f6b6e-7c3a-7000-8000-000000000011";
  const timelineId = "018f6b6e-7c3a-7000-8000-000000000012";
  const sourceId = "018f6b6e-7c3a-7000-8000-000000000013";
  const trackId = "018f6b6e-7c3a-7000-8000-000000000014";
  const style = initialCaptionStyle(null);
  const stored: EditorTimeline = {
    stateSha256: "c".repeat(64),
    timeline: {
      id: timelineId,
      projectId,
      composition: {
        width: 1080,
        height: 1920,
        frameRate: { numerator: "30000", denominator: "1001" },
        durationUs: "4000000",
      },
      tracks: [
        {
          id: "video",
          clips: [
            {
              id: "source-clip",
              sourceId,
              inPoint: "0",
              outPoint: "4000000",
              timelineStartUs: "0",
            },
          ],
        },
      ],
      captionsV1: [
        {
          id: trackId,
          assetId: sourceId,
          sourceSha256: "d".repeat(64),
          style,
          evidence: { kind: "media-analysis", documentSha256: "e".repeat(64), version: "1" },
          blocks: [
            {
              startUs: "33367",
              endUs: "2000000",
              lines: [
                [{ text: "مرحبًا Cairo", startUs: "33367", endUs: "2000000", confidence: 1 }],
              ],
            },
          ],
        },
      ],
    },
  };
  const workspace = createDemoWorkspace(SCENARIO, { mediaIndexedDB: new IDBFactory() });
  assert.ok(workspace);
  const api = { ...workspace.editor, read: async () => ({ ok: true as const, data: stored }) };
  const original = globalThis.fetch;
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(input), body });
    const saved = structuredClone(stored);
    saved.timeline.captionsV1![0]!.style = body.style;
    saved.stateSha256 = "f".repeat(64);
    return new Response(JSON.stringify({ ok: true, data: saved }), { status: 200 });
  };
  try {
    render(
      <div dir="rtl">
        <EditorWorkspace
          projectId={projectId}
          initialTimelineId={timelineId}
          api={api}
          workspace={null}
        />
      </div>,
    );
    await timeline();
    fireEvent.click(tool("Captions"));
    const captions = panel("Captions");
    const cue = captions.getByRole("button", { name: /مرحبًا Cairo/ });
    assert.equal(cue.querySelector("bdi")?.getAttribute("dir"), "auto");
    assert.equal(cue.querySelector("bdi")?.getAttribute("lang"), "ar");
    assert.equal(cue.querySelector(".timecode")?.getAttribute("dir"), "ltr");
    assert.match(cue.textContent ?? "", /00:00:00;01/);
    assert.ok(captions.getByText(/wording and timing are read-only/));
    assert.equal(captions.queryByRole("textbox", { name: "Sample caption text" }), null);
    assert.equal(properties("Captions").queryByLabelText("Caption file format"), null);
    fireEvent.change(properties("Captions").getByLabelText("Text hex value"), {
      target: { value: "orange" },
    });
    assert.equal(
      properties("Captions")
        .getByRole("button", { name: "Update caption style" })
        .getAttribute("aria-disabled"),
      "true",
    );
    fireEvent.change(properties("Captions").getByLabelText("Text hex value"), {
      target: { value: "#ffeecc" },
    });
    fireEvent.click(properties("Captions").getByRole("button", { name: "Update caption style" }));
    await waitFor(() => assert.equal(sha(), "f".repeat(64)));
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0]?.url,
      `/api/projects/${projectId}/editor/${timelineId}/captions/${trackId}/style`,
    );
    assert.deepEqual(Object.keys(requests[0]!.body).sort(), ["requestId", "stateSha256", "style"]);
    assert.equal(requests[0]!.body.stateSha256, stored.stateSha256);
    assert.deepEqual(requests[0]!.body.style, { ...style, color: "#ffeecc" });
    assert.equal(stored.timeline.captionsV1![0]!.blocks[0]!.lines[0]![0]!.text, "مرحبًا Cairo");

    for (const [name, label] of [
      ["Effects", "Effects"],
      ["Audio", "Audio"],
      ["Assets", "Assets and brand kits"],
    ]) {
      fireEvent.click(tool(name!));
      assert.ok(panel(name!).getByRole("heading", { name: `${label} unavailable in Live` }));
      assert.equal(panel(name!).queryByRole("button", { name: /apply|record|upload/i }), null);
    }
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = original;
    workspace.dispose();
  }
});

test("demo captions save a reversible correction and download both formats while source evidence stays immutable", async () => {
  const { workspace, scenario } = await demo();
  const original = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    throw new Error("Demo must use its own ports.");
  };
  try {
    const before = sha();
    fireEvent.click(tool("Captions"));
    const captions = panel("Captions");
    fireEvent.click(
      properties("Captions").getByRole("button", { name: "Word-highlight preview · Demo" }),
    );
    assert.ok(properties("Captions").getByText(/Simulated word highlight/));
    fireEvent.change(properties("Captions").getByLabelText("Platform guide"), {
      target: { value: "shorts" },
    });
    assert.deepEqual(captionGuide("shorts"), { left: 6, right: 12, top: 12, bottom: 20 });
    assert.match(
      properties("Captions").getByText(/YouTube Short safe-zone guide/).textContent ?? "",
      /R 12% · T 12% · B 20%/,
    );
    fireEvent.click(captions.getByRole("button", { name: /Correct selected cue/ }));
    fireEvent.change(captions.getByLabelText("Sample caption text"), {
      target: { value: "مرحبا Cairo\n\nfrom demo & <sample> --> 00:00:03,000" },
    });
    fireEvent.change(captions.getByLabelText("End (source seconds)"), {
      target: { value: "4.500001" },
    });
    fireEvent.click(captions.getByRole("button", { name: "Save demo correction" }));
    await waitFor(() => assert.notEqual(sha(), before));
    assert.ok(captions.getByRole("button", { name: /مرحبا Cairo/ }));
    const tracks = await workspace.captions.readTracks(scenario.projectId, scenario.timelineId);
    assert.equal(tracks.kind, "success");
    if (tracks.kind === "success") assert.equal(tracks.data[0]!.blocks[0]!.endUs, "6000000");
    const corrected = sha();
    const preset = properties("Captions").getByLabelText("Style preset") as HTMLSelectElement;
    assert.equal(
      (
        properties("Captions").getByRole("slider", {
          name: "Bottom-center inset",
        }) as HTMLInputElement
      ).value,
      "100",
    );
    fireEvent.change(preset, { target: { value: "quiet" } });
    assert.equal(preset.value, "quiet");
    fireEvent.click(
      properties("Captions").getByRole("button", { name: "Save demo caption style" }),
    );
    await waitFor(() => assert.notEqual(sha(), corrected));
    for (const [format, label, stamp] of [
      ["srt", "SRT", "00:00:04,501"],
      ["vtt", "WebVTT", "00:00:04.501"],
    ]) {
      fireEvent.change(properties("Captions").getByLabelText("Caption file format"), {
        target: { value: format },
      });
      fireEvent.click(
        properties("Captions").getByRole("button", { name: "Prepare demo caption file" }),
      );
      assert.ok(properties("Captions").getByText("Preparing sample caption file…"));
      const download = await properties("Captions").findByRole("link", {
        name: `Download demo ${label}`,
      });
      const href = decodeURIComponent(download.getAttribute("href") ?? "");
      assert.match(href, /مرحبا Cairo from demo/);
      assert.ok(
        href.includes(
          format === "srt"
            ? "مرحبا Cairo from demo & <sample> → 00:00:03,000"
            : "مرحبا Cairo from demo &amp; &lt;sample&gt; --&gt; 00:00:03,000",
        ),
      );
      assert.ok(href.includes(stamp!));
    }
    assert.equal(upstreamCalls, 0);
  } finally {
    globalThis.fetch = original;
    workspace.dispose();
  }
});

test("demo sidecar failure stays visible, offers retry, and never exposes a download", async () => {
  const { workspace } = await demo({ "captions.sidecar": "failure" });
  try {
    fireEvent.click(tool("Captions"));
    fireEvent.click(
      properties("Captions").getByRole("button", { name: "Prepare demo caption file" }),
    );
    assert.ok(properties("Captions").getByText("Preparing sample caption file…"));
    assert.match(
      (await properties("Captions").findByRole("alert")).textContent ?? "",
      /Simulated failure/,
    );
    assert.ok(properties("Captions").getByRole("button", { name: "Retry demo caption file" }));
    assert.equal(properties("Captions").queryByRole("link", { name: /Download demo/ }), null);
  } finally {
    workspace.dispose();
  }
});

test("demo effects observe the edit guard, change the timeline, and undo through editor history", async () => {
  const { workspace } = await demo();
  try {
    const original = sha();
    fireEvent.click(tool("Effects"));
    const effects = panel("Effects");
    fireEvent.click(effects.getByRole("button", { name: /Warm grade/ }));
    fireEvent.click(screen.getByRole("button", { name: "Lock Video track" }));
    assert.match(
      properties("Effects").getByText("The video track is locked.").textContent ?? "",
      /locked/,
    );
    const apply = properties("Effects").getByRole("button", {
      name: "Apply demo effect",
    }) as HTMLButtonElement;
    assert.equal(apply.closest("fieldset")?.disabled, true);
    fireEvent.click(apply);
    assert.equal(sha(), original);
    fireEvent.click(screen.getByRole("button", { name: "Lock Video track" }));
    fireEvent.change(properties("Effects").getByRole("slider", { name: "Filter intensity" }), {
      target: { value: "72" },
    });
    fireEvent.click(properties("Effects").getByRole("button", { name: "Apply demo effect" }));
    await waitFor(() => assert.notEqual(sha(), original));
    assert.ok(
      screen.getByRole("region", { name: "Timeline" }).textContent?.includes("Warm grade · Demo"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => assert.equal(sha(), original));
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await properties("Effects").findByRole("button", { name: "Remove demo effect" });
    fireEvent.click(properties("Effects").getByRole("button", { name: "Remove demo effect" }));
    await properties("Effects").findByRole("button", { name: "Apply demo effect" });
    assert.equal(
      screen.getByRole("region", { name: "Timeline" }).textContent?.includes("Warm grade · Demo"),
      false,
    );
  } finally {
    workspace.dispose();
  }
});

test("a demo save notice follows the interface language until its timeout", async (t) => {
  const { workspace } = await demo(undefined, "ar");
  const save = t.mock.method(workspace.editor as DemoPanelEditorApi, "editDemoPanel");
  const english = "Sample mix saved.";
  const arabic = "حُفظ مزيج الصوت التجريبي.";
  const visibleNotice = (text: string) =>
    screen.queryByText(text, { selector: '[aria-hidden="true"]' });
  const switchToEnglish = () =>
    fireEvent.click(screen.getByRole("button", { name: "English — change interface language" }));
  try {
    const timelineRegion = screen.getByRole("region", { name: "الخط الزمني" });
    const before = timelineRegion.getAttribute("data-timeline-sha256");
    const tools = within(screen.getByRole("toolbar", { name: "أدوات التحرير" }));
    fireEvent.click(tools.getByRole("button", { name: "الصوت" }));
    fireEvent.click(screen.getAllByRole("button", { name: "إضافة موسيقى تجريبية" })[0]!);
    await waitFor(() => assert.ok(visibleNotice(arabic)));
    const saved = timelineRegion.getAttribute("data-timeline-sha256");
    assert.notEqual(saved, before);
    const announcement = screen.getAllByRole("status").find((node) => node.textContent === arabic);
    assert.ok(announcement);

    switchToEnglish();
    assert.equal(document.documentElement.lang, "en");
    assert.ok(visibleNotice(english));
    assert.ok(!visibleNotice(arabic));

    fireEvent.click(screen.getByRole("button", { name: "العربية — تغيير لغة الواجهة" }));
    assert.equal(document.documentElement.lang, "ar");
    assert.ok(visibleNotice(arabic));
    assert.ok(!visibleNotice(english));
    assert.ok(announcement.isConnected);
    assert.equal(announcement.textContent, arabic);

    switchToEnglish();
    assert.equal(document.documentElement.lang, "en");
    assert.ok(visibleNotice(english));
    assert.ok(!visibleNotice(arabic));
    assert.equal(sha(), saved);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(announcement.textContent, arabic);
    await waitFor(() => assert.ok(!visibleNotice(english)), { timeout: 6500 });
    assert.equal(announcement.textContent, "");
  } finally {
    const englishSwitch = screen.queryByRole("button", {
      name: "English — change interface language",
    });
    if (englishSwitch) fireEvent.click(englishSwitch);
    workspace.dispose();
  }
});

test("demo audio mix and prepared voiceover persist in sample state, and assets show planned labels", async () => {
  const { workspace, scenario } = await demo();
  try {
    const api = workspace.editor as DemoPanelEditorApi;
    fireEvent.click(tool("Audio"));
    const audio = panel("Audio");
    assert.ok(properties("Audio").getByText(/≤ −1.5 dBTP/));
    assert.match(
      properties("Audio").getByRole("meter").getAttribute("aria-valuetext") ?? "",
      /dBTP/,
    );
    fireEvent.click(audio.getAllByRole("button", { name: "Add sample music" })[0]!);
    await audio.findByRole("button", { name: "Remove sample music" });
    fireEvent.change(properties("Audio").getByRole("slider", { name: "Dialogue gain" }), {
      target: { value: "-4" },
    });
    fireEvent.click(properties("Audio").getByRole("checkbox", { name: "Noise reduction" }));
    fireEvent.click(properties("Audio").getByRole("button", { name: "Save demo mix" }));
    await waitFor(() => assert.ok(screen.getAllByText("Sample mix saved.").length > 0));
    await waitFor(() =>
      assert.equal(
        (
          properties("Audio").getByRole("button", {
            name: "Start demo recording",
          }) as HTMLButtonElement
        ).disabled,
        false,
      ),
    );
    fireEvent.click(properties("Audio").getByRole("button", { name: "Start demo recording" }));
    assert.ok(properties("Audio").getByText("Simulated recording in progress."));
    fireEvent.click(properties("Audio").getByRole("button", { name: "Finish demo recording" }));
    await properties("Audio").findByLabelText("Prepared demo voiceover");
    const saved = await api.prepareDemoSidecar(
      scenario.projectId,
      scenario.timelineId,
      sha()!,
      new AbortController().signal,
    );
    assert.ok(saved.ok);
    assert.equal(saved.data.demoPanels?.mix?.dialogueGain, -4);
    assert.equal(saved.data.demoPanels?.mix?.noiseReduction, true);
    assert.equal(saved.data.demoPanels?.mix?.voiceover, true);
    assert.match(serializeSidecar(saved.data, "vtt"), /^WEBVTT/);
    fireEvent.click(tool("Assets"));
    const assets = panel("Assets");
    assert.ok(assets.getByText("Noto Sans Arabic"));
    fireEvent.click(assets.getByRole("tab", { name: "Logos" }));
    assert.ok(assets.getByText("Logo upload and management are planned."));
    fireEvent.click(assets.getByRole("tab", { name: "Colours" }));
    assert.ok(assets.getByText("Editing and applying project palettes is planned."));
    fireEvent.click(assets.getByRole("tab", { name: "Review" }));
    assert.ok(assets.getByText(/quarantine approval and generated components are planned/));
    const foreign = await api.editDemoPanel(
      "demo_other_project",
      scenario.timelineId,
      sha()!,
      { kind: "mix", values: { voiceover: false } },
      new AbortController().signal,
    );
    assert.equal(foreign.ok ? null : foreign.status, 404);
  } finally {
    workspace.dispose();
  }
});
