import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { proxyMediaAnalysis } from "./analysis-proxy";
import { proxyEditor } from "./editor-proxy";
import { proxyDerivationJob, proxyInspectionJob, proxyJobEvents } from "./job-proxy";
import { proxyMultipart } from "./multipart-proxy";
import {
  beginUpload,
  completeUpload,
  deleteProject,
  getMediaDetails,
  getMediaPreview,
  listMedia,
  renameProject,
} from "./project-actions";

const LIVE = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const DEMO_IDS = ["demo_project_podcast_en", "demo_media_podcast_en_1", "Demo_x", "DEMO_X"];
const declaration = {
  filename: "demo_clip.mp4",
  mimeType: "video/mp4",
  byteSize: 1,
  sha256: "ab".repeat(32),
};

function apiSpy(t: TestContext) {
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    requested.push(input instanceof Request ? input.url : String(input));
    return Response.json({ projects: [], media: [] });
  });
  return requested;
}

test("project routes never forward a demo identifier to the production API", async (t) => {
  const previous = process.env.API_BASE_URL;
  process.env.API_BASE_URL = "http://api.test";
  t.after(() => {
    if (previous === undefined) delete process.env.API_BASE_URL;
    else process.env.API_BASE_URL = previous;
  });
  const requested = apiSpy(t);
  const request = () => new Request("http://web.test/api/projects", { method: "POST" });
  for (const demo of DEMO_IDS) {
    const results = [
      await renameProject(demo, "Name", request()),
      await deleteProject(demo, request()),
      await beginUpload(demo, declaration, request()),
      await completeUpload(demo, declaration, request()),
      await getMediaDetails(demo, LIVE, request()),
      await getMediaDetails(LIVE, demo, request()),
      await listMedia(demo, request()),
      await getMediaPreview(demo, LIVE, request()),
      await getMediaPreview(LIVE, demo, request()),
    ];
    for (const result of results)
      assert.deepEqual(result, {
        ok: false,
        status: 404,
        message: "The project was not found.",
      });
  }
  assert.equal(requested.length, 0);
  // Production identities (and a filename that starts with demo_) still reach the API.
  await listMedia(LIVE, request());
  await beginUpload(LIVE, declaration, request());
  assert.equal(requested.length, 2);
  // Of the browser's query, only the known speech flag reaches the API.
  const preview = (query: string) =>
    getMediaPreview(LIVE, LIVE, new Request(`http://web.test/preview${query}`));
  await preview("?speechAudio=true&key=projects/other/asr.wav");
  await preview("?speechAudio=1");
  assert.deepEqual(requested.splice(2), [
    `http://api.test/projects/${LIVE}/media/${LIVE}/preview?speechAudio=true`,
    `http://api.test/projects/${LIVE}/media/${LIVE}/preview`,
  ]);
  assert.ok(
    requested.every((url) => url.startsWith(`http://api.test/projects/${LIVE}/`)),
    String(requested),
  );
});

test("editor, analysis, job and multipart proxies reject demo identifiers before any request", async () => {
  const requested: string[] = [];
  const fetchSpy = (async (input: unknown) => {
    requested.push(String(input));
    return Response.json({});
  }) as typeof fetch;
  const get = new Request("http://web.test/x");
  for (const demo of DEMO_IDS) {
    assert.equal((await proxyEditor(get, demo, [LIVE], fetchSpy)).status, 400);
    assert.ok((await proxyEditor(get, LIVE, [demo], fetchSpy)).status >= 400);
    assert.equal((await proxyMediaAnalysis(get, demo, LIVE, fetchSpy)).status, 400);
    assert.equal((await proxyMediaAnalysis(get, LIVE, demo, fetchSpy)).status, 400);
    assert.equal((await proxyInspectionJob(get, demo, LIVE, false, fetchSpy)).status, 400);
    assert.equal((await proxyInspectionJob(get, LIVE, demo, true, fetchSpy)).status, 400);
    assert.equal((await proxyDerivationJob(get, demo, LIVE, false, fetchSpy)).status, 400);
    assert.equal((await proxyDerivationJob(get, LIVE, demo, true, fetchSpy)).status, 400);
    assert.equal((await proxyJobEvents(get, demo, fetchSpy)).status, 400);
    assert.deepEqual(await proxyMultipart(get, demo, [LIVE]), {
      ok: false,
      status: 400,
      message: "UPLOAD_INVALID_ROUTE",
    });
  }
  assert.deepEqual(requested, []);
});
