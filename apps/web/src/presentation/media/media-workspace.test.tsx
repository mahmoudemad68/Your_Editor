import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDemoWorkspace } from "../../infrastructure/demo/workspace";
import { MediaLibrary } from "../media-library";
import { validateMediaFile, MAX_MEDIA_BYTES } from "../upload-policy";
import { RunPage } from "../runs/run-pages";
import { WorkspaceProvider } from "../workspace/workspace-provider";
import { waveformColumns } from "./waveform";

afterEach(cleanup);

const PROJECT = "demo_project_mixed_language";
const SOURCE = "demo_media_mixed_language_1";
const demo = (storage?: Storage) =>
  createDemoWorkspace("mixed-language", { stepMs: 0, storage: storage ?? null })!;

test("the dedicated library supports keyboard view changes, search and authored stage filters", async () => {
  const workspace = demo();
  try {
    render(
      <MediaLibrary
        projectId={PROJECT}
        api={workspace.media}
        stream={workspace.jobEvents}
        dedicated
        demo
      />,
    );
    await screen.findByText("sample-bilingual-talk.mp4");
    const grid = screen.getByRole("radio", { name: "Grid" });
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    assert.equal(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked"), "true");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "transcribing" } });
    assert.ok(screen.getByText("sample-market-ambience.webm"));
    assert.equal(screen.queryByText("sample-bilingual-talk.mp4"), null);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search media" }), {
      target: { value: "missing" },
    });
    assert.ok(screen.getByText("No matching media"));
  } finally {
    workspace.dispose();
  }
});

test("demo run history renders authored items and exposes independent per-change undo", async () => {
  const workspace = demo();
  try {
    const app = (runId?: string) => (
      <WorkspaceProvider capabilities={workspace}>
        <RunPage projectId={PROJECT} {...(runId ? { runId } : {})} />
      </WorkspaceProvider>
    );
    const view = render(app());
    const link = await screen.findByRole("link", { name: "45-second Reel edit" });
    const runId = link.getAttribute("href")!.split("/").at(-1)!;
    view.rerender(app(runId));
    await screen.findByRole("heading", { name: "Applied changes" });
    fireEvent.click(screen.getByRole("button", { name: "Undo Opening clip" }));
    await screen.findByText("Opening pause included");
    assert.ok(screen.getByRole("button", { name: "Undo Timeline length" }));
    const reverted = await workspace.history.revertRun!(PROJECT, runId);
    assert.equal(reverted.kind, "success");
    if (reverted.kind === "success") assert.equal(reverted.data.appliedChanges.length, 0);
    assert.equal(
      (await workspace.history.revertRun!("demo_project_podcast_en", runId)).kind,
      "not-found",
    );
    const prompts = await workspace.history.listPromptSummaries!(PROJECT);
    assert.ok(prompts.kind === "success" && prompts.data.length === 3);
  } finally {
    workspace.dispose();
  }
});

test("demo media removal is scenario-scoped and removes details and analysis", async () => {
  const storage = window.localStorage;
  const first = demo(storage);
  try {
    assert.equal(
      (await first.demoMedia!.removeSample("demo_project_podcast_en", SOURCE)).kind,
      "not-found",
    );
    assert.equal((await first.demoMedia!.removeSample(PROJECT, SOURCE)).kind, "success");
    assert.equal((await first.projects.getMediaDetails(PROJECT, SOURCE)).ok, false);
    assert.equal((await first.analysis.readOverview(PROJECT, SOURCE)).kind, "not-found");
    const resumed = demo(storage);
    try {
      const library = await resumed.media.listMedia(PROJECT);
      assert.ok(library.ok && !library.data.some((item) => item.id === SOURCE));
      assert.equal((await resumed.demoMedia!.addSample(PROJECT)).kind, "success");
    } finally {
      resumed.dispose();
    }
  } finally {
    first.dispose();
    storage.clear();
  }
});

test("upload limits and waveform use supported inputs and source positions", () => {
  for (const extension of ["mp4", "mov", "mkv", "webm"]) {
    const file = new File(["video"], `sample.${extension}`);
    assert.ok("mimeType" in validateMediaFile(file));
  }
  assert.ok("error" in validateMediaFile(new File(["video"], "sample.avi")));
  assert.ok("error" in validateMediaFile(new File([], "sample.mp4")));
  const oversized = new File(["video"], "sample.mp4");
  Object.defineProperty(oversized, "size", { value: MAX_MEDIA_BYTES + 1 });
  assert.ok("error" in validateMediaFile(oversized));
  assert.deepEqual(
    waveformColumns(
      [
        { atUs: "500000", minimum: -0.3, maximum: 0.5 },
        { atUs: "500500", minimum: -0.5, maximum: 0.3 },
        { atUs: "1000000", minimum: 0, maximum: 0 },
      ],
      "1000000",
    ),
    [
      [240, { minimum: -0.5, maximum: 0.5 }],
      [479, { minimum: 0, maximum: 0 }],
    ],
  );
});
