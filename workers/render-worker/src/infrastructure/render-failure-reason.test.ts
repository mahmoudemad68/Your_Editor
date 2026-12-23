import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { isRenderOutputFailure, RENDER_OUTPUT_FAILURES } from "@editagent/domain";
import { PermanentJobError } from "@editagent/job-queue";
import { RenderOutputError } from "../application/render-output-error.js";
import type { FixtureInput, TimelineInput, VerifiedAsset } from "../application/ports.js";
import { runRenderChild } from "./process-tree.js";
import { fileSha, type RenderObjects } from "./storage.js";
import { RemotionRenderStrategy } from "./strategy.js";
import { timelineFixture } from "./timeline-mapping.test.js";

// A refused output must reach the job as a permanent failure whose message is the code. The
// executor server itself is not started here: it needs the image's fixed paths.
const PROJECT = "018fe277-6ec0-7000-8000-000000000001";
const JOB = "018fe277-6ec0-7000-8000-000000000002";
/** The real module objects: an import's copy of them cannot be mocked. */
const load = createRequire(__filename);
const storage = load("./storage.js") as typeof import("./storage.js");
const verification = load("./probe-output.js") as typeof import("./probe-output.js");
const signal = new AbortController().signal;
let root: string, work: string, renderVersion: string;
let executor: http.Server;
/** The executor's last record for the next render. */
let answer: object;

before(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "render-reason-")));
  renderVersion = (
    JSON.parse(await readFile(path.join(__dirname, "../bundle/catalog.json"), "utf8")) as {
      renderVersion: string;
    }
  ).renderVersion;
  executor = http.createServer((req, res) => {
    req.resume();
    res.end(req.url === "/ready" ? "idle" : JSON.stringify(answer) + "\n");
  });
  const socketPath = path.join(root, "control.sock");
  await new Promise<void>((resolve) => executor.listen(socketPath, resolve));
  // Only the two absolute paths of the image are replaced.
  const { request } = http;
  mock.method(http, "request", ((
    options: http.RequestOptions,
    done?: (res: http.IncomingMessage) => void,
  ) => request({ ...options, socketPath }, done)) as typeof http.request);
  mock.method(storage, "workspace", async () => {
    await mkdir(work);
    return {
      token: path.basename(work),
      work,
      close: () => rm(work, { recursive: true, force: true }),
    };
  });
});
beforeEach(() => {
  // The name is the job token, and cleanup kills every process on the host that carries it.
  work = path.join(root, randomUUID().replaceAll("-", ""));
});
after(async () => {
  mock.restoreAll();
  await new Promise((resolve) => executor.close(resolve));
  await rm(root, { recursive: true, force: true });
});

const permanent = (code: string) => (error: unknown) => {
  assert.ok(error instanceof PermanentJobError, `not a PermanentJobError: ${String(error)}`);
  assert.equal(error.message, code);
  return true;
};
const retried = (error: unknown) => {
  assert.ok(error instanceof Error && !(error instanceof PermanentJobError), String(error));
  assert.ok(!isRenderOutputFailure(error.message), error.message);
  return true;
};

/** Runs the coordinator's strategy; `stored` is what storage already holds for this job. */
function render(stored?: string, jobSignal = signal) {
  const input: FixtureInput = {
    schemaVersion: 1,
    renderVersion,
    compositionId: "FixtureV1",
    correlationId: "failure-reason",
    width: 64,
    height: 64,
    frameRate: { numerator: 30, denominator: 1 },
    durationInFrames: 30,
    props: { title: "test", background: "#000000" },
  };
  const objects = {
    find: async () => (stored === undefined ? null : { sha256: "a".repeat(64), byteSize: 1 }),
    stage: async (_key: string, file: string) => writeFile(file, stored!),
    put: async () => assert.fail("a refused output was stored"),
    remove: async () => undefined,
  };
  return new RemotionRenderStrategy(objects as unknown as RenderObjects, 5000).render(
    input,
    PROJECT,
    JOB,
    jobSignal,
    () => undefined,
  );
}

test("every code from the executor becomes the job's permanent failure reason", async () => {
  for (const code of RENDER_OUTPUT_FAILURES) {
    answer = { type: "failed", code };
    await assert.rejects(render(), permanent(code), code);
  }
});

test("any other executor failure stays retryable and exposes no reason", async () => {
  for (const code of [undefined, "invalid_input", "render_output_unknown"]) {
    answer = { type: "failed", code };
    await assert.rejects(render(), retried, code);
  }
});

test("the coordinator's own refusal of a new or stored output is permanent", async () => {
  // The executor says that it finished, but the coordinator checks the file again.
  answer = { type: "completed" };
  const { workspace } = storage;
  const broken = mock.method(storage, "workspace", async () => {
    const stage = await workspace();
    await writeFile(path.join(stage.work, "output.mp4"), "not a movie");
    return stage;
  });
  try {
    await assert.rejects(render(), permanent("render_output_container_invalid"));
  } finally {
    broken.mock.restore();
  }
  work = path.join(root, "stored");
  await assert.rejects(render("not a movie"), permanent("render_output_container_invalid"));
  work = path.join(root, "stored-empty");
  await assert.rejects(render(""), permanent("render_output_size_invalid"));
});

test("a refusal that arrives after cancellation is not a permanent failure", async () => {
  const controller = new AbortController();
  const refusal = mock.method(verification, "validateOutput", async () => {
    controller.abort();
    throw new RenderOutputError("render_output_streams_invalid");
  });
  try {
    await assert.rejects(
      render("stored", controller.signal),
      (error: unknown) => error instanceof RenderOutputError,
    );
  } finally {
    refusal.mock.restore();
  }
});

test(
  "the render process reports the code of the output that it refused",
  { timeout: 60000 },
  async () => {
    // A real cut render in the real child process. Only ffprobe's view of its output is replaced.
    const bin = path.join(root, "bin"),
      temp = path.join(root, "temp");
    await mkdir(work);
    await mkdir(bin);
    await mkdir(temp);
    execFileSync(
      "ffmpeg",
      [
        ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=3"],
        ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
        path.join(work, "source.mp4"),
      ],
      { timeout: 15000 },
    );
    const sha256 = await fileSha(path.join(work, "source.mp4"), signal);
    const input: TimelineInput = { ...timelineFixture(), renderVersion };
    const asset: VerifiedAsset = {
      sourceId: input.props.timeline.sources[0]!.id,
      kind: "video",
      durationUs: "3000000",
      sha256,
      byteSize: (await readFile(path.join(work, "source.mp4"))).length,
      name: `${sha256}.mp4`,
    };
    await rename(path.join(work, "source.mp4"), path.join(work, asset.name));

    const { env } = process;
    const run = async (onOutput: string) => {
      await rm(path.join(work, "output.mp4"), { force: true });
      await rm(path.join(work, "output.json"), { force: true });
      await writeFile(
        path.join(bin, "ffprobe"),
        `#!/bin/sh\nPATH='${env["PATH"]}'\ncase "$*" in *output.mp4) ${onOutput};; esac\nexec ffprobe "$@"\n`,
        { mode: 0o755 },
      );
      // The renderer refuses to start next to the credentials that a CI job may have.
      process.env = { PATH: `${bin}:${env["PATH"]}` };
      try {
        return await runRenderChild(input, work, temp, signal, () => undefined, [asset], "ffmpeg");
      } finally {
        process.env = env;
      }
    };
    await run(":");
    for (const [onOutput, code] of [
      ["exit 1", "render_output_container_invalid"],
      [
        `ffprobe "$@" | sed 's/"width": 320/"width": 322/'; exit`,
        "render_output_resolution_invalid",
      ],
    ] as const)
      await assert.rejects(run(onOutput), (error: unknown) => {
        assert.ok(error instanceof RenderOutputError, String(error));
        assert.equal(error.code, code);
        return true;
      });
    // A killed ffprobe is not a verdict on the output.
    await assert.rejects(run("kill -9 $$"), retried);
  },
);
