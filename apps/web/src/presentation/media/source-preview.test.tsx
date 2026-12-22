import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { MediaLibraryApi, MediaPreview } from "../../media-library-contract";
import type { WorkspaceCapabilities } from "../../contracts/capabilities";
import { WorkspaceProvider } from "../workspace/workspace-provider";
import { SourcePreview } from "./source-preview";

afterEach(cleanup);

const preview = (url: string | null, poster: string | null = null) =>
  ({
    proxy: { available: Boolean(url), url },
    poster: { available: Boolean(poster), url: poster },
  }) as MediaPreview;

function setup(
  getMediaPreview: MediaLibraryApi["getMediaPreview"],
  enabled = true,
  transcript?: Parameters<typeof SourcePreview>[0]["transcript"],
) {
  const capabilities = { media: { getMediaPreview } } as unknown as WorkspaceCapabilities;
  return render(
    <WorkspaceProvider capabilities={capabilities}>
      <SourcePreview
        projectId="project"
        mediaId="media"
        enabled={enabled}
        transcript={transcript}
      />
    </WorkspaceProvider>,
  );
}

test("the source preview shows loading, then the player", async () => {
  let answer!: (value: { ok: true; data: MediaPreview }) => void;
  const { container } = setup(() => new Promise((resolve) => (answer = resolve)));
  assert.equal(screen.getByRole("status").textContent, "Loading source preview…");
  answer({ ok: true, data: preview("https://private.test/1.mp4") });
  await waitFor(() => assert.ok(container.querySelector("video")));
  assert.equal(container.querySelector("video")!.hasAttribute("controls"), false);
  assert.ok(screen.getByRole("button", { name: "Next frame" }));
});

test("a source without previews says so and does not request one", () => {
  setup(async () => assert.fail("no request expected"), false);
  assert.equal(screen.getByRole("status").textContent, "Source preview unavailable.");
  assert.equal(screen.queryByRole("button"), null);
});

test("a source with only a poster shows the image", async () => {
  setup(async () => ({ ok: true, data: preview(null, "https://private.test/poster.jpg") }));
  assert.ok(await screen.findByRole("img", { name: "Source thumbnail" }));
  assert.equal(screen.queryByRole("slider"), null);
});

test("a failed link moves focus to refresh, and the old link is not reused while refreshing", async () => {
  let calls = 0;
  let answer!: () => void;
  const { container } = setup(async () => {
    calls++;
    if (calls > 1) await new Promise<void>((resolve) => (answer = resolve));
    return { ok: true, data: preview(`https://private.test/${calls}.mp4`) };
  });
  await waitFor(() => assert.ok(container.querySelector("video")));
  (container.querySelector("section section") as HTMLElement).focus();
  fireEvent.error(container.querySelector("video")!);
  assert.match(screen.getByRole("alert").textContent ?? "", /expired or failed/);
  const refresh = screen.getByRole("button", { name: "Refresh source preview" });
  assert.ok(document.activeElement === refresh);
  fireEvent.click(refresh);
  assert.equal(screen.queryByRole("alert"), null);
  assert.equal(container.querySelector("video"), null);
  await waitFor(() => assert.ok(answer));
  answer();
  await waitFor(() =>
    assert.equal(
      container.querySelector("video")?.getAttribute("src"),
      "https://private.test/2.mp4",
    ),
  );
});

test("recovering a failed link returns focus to refresh and keeps captions on", async () => {
  let calls = 0;
  let answer!: () => void;
  const { container } = setup(
    async () => {
      calls++;
      if (calls > 1) await new Promise<void>((resolve) => (answer = resolve));
      return { ok: true, data: preview(`https://private.test/${calls}.mp4`) };
    },
    true,
    {
      language: "en",
      segments: [{ text: "Hello", startUs: "0", endUs: "1000000" }],
    } as unknown as Parameters<typeof SourcePreview>[0]["transcript"],
  );
  const captions = () => screen.findByRole("button", { name: "Source captions" });
  assert.equal((await captions()).getAttribute("aria-pressed"), "false");
  fireEvent.click(await captions());
  assert.equal((await captions()).getAttribute("aria-pressed"), "true");
  (container.querySelector("section section") as HTMLElement).focus();
  fireEvent.error(container.querySelector("video")!);
  const refresh = screen.getByRole("button", { name: "Refresh source preview" });
  assert.ok(document.activeElement === refresh);
  fireEvent.click(refresh);
  // Browsers drop the focus of a button that becomes disabled; the test DOM does not.
  assert.equal(refresh.hasAttribute("disabled"), true);
  refresh.blur();
  await waitFor(() => assert.ok(answer));
  answer();
  assert.equal((await captions()).getAttribute("aria-pressed"), "true");
  await waitFor(() => assert.ok(document.activeElement === refresh));
});

test("the first load does not take focus", async () => {
  const { container } = setup(async () => ({ ok: true, data: preview("https://private.test/1") }));
  await waitFor(() => assert.ok(container.querySelector("video")));
  await waitFor(() =>
    assert.equal(
      screen.getByRole("button", { name: "Refresh source preview" }).hasAttribute("disabled"),
      false,
    ),
  );
  assert.ok(document.activeElement === document.body);
});

test("a refused preview request is reported", async () => {
  setup(async () => ({ ok: false, status: 503, message: "private detail" }));
  assert.match((await screen.findByRole("alert")).textContent ?? "", /expired or failed/);
});
