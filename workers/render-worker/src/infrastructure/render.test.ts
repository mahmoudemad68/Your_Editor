import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { textRuns } from "@editagent/composition";
import type { ResolvedAsset } from "../application/ports.js";
import { parseRenderInput, outputKey, progressPercentage, canonicalJson } from "./contract.js";
import { loadRenderWorkerConfig, loadRendererProcessConfig } from "./config.js";
import { exactEncoderTiming } from "./encoder-timing.js";
import { PostgresRenderAssetResolver } from "./asset-resolver.js";
import { renderSignature, stageAssets } from "./asset-staging.js";
import { outputTiming, profileEncoder } from "../application/render-profile.js";
import { timelineFixture } from "./timeline-mapping.test.js";
const id = "018fe277-6ec0-7000-8000-000000000001";
const base = {
  schemaVersion: 1,
  renderVersion: "a".repeat(64),
  compositionId: "FixtureV1",
  width: 320,
  height: 180,
  frameRate: { numerator: 30, denominator: 1 },
  durationInFrames: 150,
  props: { title: "مرحبا 👋", background: "#16324f" },
  correlationId: "render-test",
};
test("supported SDK encoder hook retains exact rational timebase without mutable or injectable argv", () => {
  const args = [
    "-framerate",
    "2997003/100000",
    "-i",
    "remotion",
    "-video_track_timescale",
    "90000",
    "-y",
    "/tmp/output.mp4",
  ];
  const before = [...args];
  assert.deepEqual(exactEncoderTiming(args, { numerator: 30000, denominator: 1001 }), [
    "-framerate",
    "30000/1001",
    "-i",
    "remotion",
    "-video_track_timescale",
    "30000",
    "-y",
    "-movie_timescale",
    "48000",
    "/tmp/output.mp4",
  ]);
  assert.deepEqual(args, before);
  assert.deepEqual(
    exactEncoderTiming(["-i", "/tmp/input.mp4", "-c:v", "copy", "/tmp/output.mp4"], {
      numerator: 24,
      denominator: 1,
    }),
    [
      "-i",
      "/tmp/input.mp4",
      "-c:v",
      "copy",
      "-video_track_timescale",
      "24",
      "-movie_timescale",
      "48000",
      "/tmp/output.mp4",
    ],
  );
  for (const numerator of [NaN, Infinity, 0, -1, 1.2, 60001])
    assert.throws(() => exactEncoderTiming(args, { numerator, denominator: 1 }));
  assert.throws(() => exactEncoderTiming(["-r", "30"], { numerator: 30, denominator: 1 }));
});
test("strict bounded render payload preserves Unicode and rejects executable/URL/path injection", () => {
  assert.deepEqual(parseRenderInput(base), base);
  for (const p of [
    { ...base, code: "alert(1)" },
    { ...base, compositionId: "file:///etc/passwd" },
    { ...base, width: 0 },
    { ...base, height: 16384 },
    { ...base, width: 320.5 },
    { ...base, width: Infinity },
    { ...base, durationInFrames: 0 },
    { ...base, durationInFrames: 108001 },
    { ...base, frameRate: { numerator: NaN, denominator: 1 } },
    { ...base, frameRate: { numerator: 61, denominator: 1 } },
    { ...base, props: { ...base.props, url: "http://169.254.169.254" } },
    { ...base, props: { ...base.props, title: "\ud800" } },
    { ...base, props: { ...base.props, title: " " } },
    { ...base, props: { ...base.props, title: "x".repeat(201) } },
    JSON.parse(JSON.stringify(base).replace('"title":', '"__proto__":{},"title":')),
  ])
    assert.throws(() => parseRenderInput(p));
});
test("rational fps and bounded duration are admitted without accumulated frame drift", () => {
  const p = { ...base, frameRate: { numerator: 30000, denominator: 1001 }, durationInFrames: 150 };
  assert.deepEqual(parseRenderInput(p), p);
  assert.throws(() =>
    parseRenderInput({
      ...base,
      frameRate: { numerator: 1, denominator: 1 },
      durationInFrames: 1801,
    }),
  );
});
test("output identity is deterministic, namespaced, canonical and not caller controlled", () => {
  const key = outputKey(base.renderVersion, id, id);
  assert.equal(key, `renders/${base.renderVersion}/${id}/${id}.mp4`);
  for (const hostile of ["../etc", "-o", "http://evil", "\0", id.toUpperCase()])
    assert.throws(() => outputKey(base.renderVersion, hostile, id));
  assert.equal(canonicalJson({ b: 1, a: [2, 3] }), canonicalJson({ a: [2, 3], b: 1 }));
});
test("frame progress is monotonic/bounded and defers completion until validation/upload", () => {
  let previous = 0;
  for (const n of [0, 1, 30, 25, 1000]) {
    const next = progressPercentage(
      { renderedFrames: n, encodedFrames: n, totalFrames: 150 },
      previous,
    );
    assert.ok(next >= previous && next >= 0 && next <= 95);
    previous = next;
  }
  assert.throws(() =>
    progressPercentage({ renderedFrames: NaN, encodedFrames: 0, totalFrames: 1 }),
  );
  assert.throws(() => progressPercentage({ renderedFrames: 0, encodedFrames: 0, totalFrames: 0 }));
});
test("render timeout and queue configuration fail closed", () => {
  const env = {
    DATABASE_URL: "postgresql://test:test@localhost/test",
    REDIS_URL: "redis://localhost",
    S3_ENDPOINT: "http://localhost:9000",
    S3_BUCKET: "test",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test",
    S3_REGION: "us-east-1",
  };
  assert.equal(loadRenderWorkerConfig(env).renderTimeoutMs, 600000);
  for (const value of ["NaN", "Infinity", "0", "-1", "1.2", "600001"])
    assert.throws(() => loadRenderWorkerConfig({ ...env, EDITAGENT_RENDER_TIMEOUT_MS: value }));
  assert.throws(() => loadRenderWorkerConfig({ ...env, EDITAGENT_RENDER_QUEUE: "../queue" }));
});

test("renderer configuration stays in its boundary and fails closed on credentials or browser substitution", () => {
  assert.deepEqual(loadRendererProcessConfig({}), {
    concurrency: 2,
    browserExecutable: "/opt/chromium/chrome-headless-shell-linux64/chrome-headless-shell",
    path: "/usr/bin:/bin",
  });
  assert.equal(loadRendererProcessConfig({ REMOTION_CONCURRENCY: "4" }).concurrency, 4);
  for (const value of ["0", "5", "1.5", "NaN", "Infinity"])
    assert.throws(() => loadRendererProcessConfig({ REMOTION_CONCURRENCY: value }));
  for (const key of ["DATABASE_URL", "REDIS_URL", "AWS_REGION", "S3_BUCKET", "AUTH_SECRET"])
    assert.throws(() => loadRendererProcessConfig({ [key]: "forbidden" }));
  assert.throws(() => loadRendererProcessConfig({ REMOTION_BROWSER: "/tmp/other-browser" }));
  assert.throws(() => loadRendererProcessConfig({ PATH: "bad\0path" }));
});

test("emoji font fallback preserves normal text and complete Unicode graphemes", () => {
  assert.deepEqual(textRuns("مرحبا 123 😀 👩\u200d💻 👍🏽 🇪🇬 ❤\ufe0f"), [
    { text: "مرحبا 123 ", emoji: false },
    { text: "😀", emoji: true },
    { text: " ", emoji: false },
    { text: "👩\u200d💻", emoji: true },
    { text: " ", emoji: false },
    { text: "👍🏽", emoji: true },
    { text: " ", emoji: false },
    { text: "🇪🇬", emoji: true },
    { text: " ", emoji: false },
    { text: "❤\ufe0f", emoji: true },
  ]);
  assert.deepEqual(textRuns("© ® ™ ❤ → 123"), [{ text: "© ® ™ ❤ → 123", emoji: false }]);
  assert.deepEqual(textRuns("heart ❤\ufe0e 1️⃣!"), [
    { text: "heart ❤\ufe0e ", emoji: false },
    { text: "1️⃣", emoji: true },
    { text: "!", emoji: false },
  ]);
});

test("component removal keyframes preserve integer rational boundaries and do not alter stream-copy timing", () => {
  const args = ["-framerate", "30", "-c:v", "libx264", "output.mp4"];
  assert.deepEqual(
    exactEncoderTiming(args, { numerator: 30000, denominator: 1001 }, [30, 60, 30]),
    [
      "-framerate",
      "30000/1001",
      "-c:v",
      "libx264",
      "-video_track_timescale",
      "30000",
      "-movie_timescale",
      "48000",
      "-force_key_frames",
      "1.001000000000,2.002000000000",
      "output.mp4",
    ],
  );
  const copy = ["-c:v", "copy", "output.mp4"];
  assert.deepEqual(
    exactEncoderTiming(copy, { numerator: 30, denominator: 1 }, [30]),
    exactEncoderTiming(copy, { numerator: 30, denominator: 1 }),
  );
  for (const boundaries of [[NaN], [Infinity], [-1], [1.2], [108001], Array(4097).fill(30)])
    assert.throws(() => exactEncoderTiming(args, { numerator: 30, denominator: 1 }, boundaries));
});

test("a payload names a closed profile; the worker alone maps it to size and encoder settings", () => {
  const input = timelineFixture();
  input.props.timeline.composition = {
    ...input.props.timeline.composition,
    width: 2160,
    height: 3840,
  };
  assert.deepEqual(parseRenderInput(input), input);
  assert.deepEqual(profileEncoder(input), { preset: "veryfast", crf: 23 });
  assert.equal(outputTiming(input).width, 2160);
  const preview = parseRenderInput({ ...input, profile: "preview" }),
    final = parseRenderInput({ ...input, profile: "final" });
  assert.deepEqual(profileEncoder(preview), { preset: "superfast", crf: 28 });
  assert.deepEqual(profileEncoder(final), { preset: "fast", crf: 18, maxRateKbps: 12000 });
  for (const [profiled, width, height] of [
    [preview, 540, 960],
    [final, 1080, 1920],
  ] as const) {
    const { frameRate, durationInFrames, ...size } = outputTiming(profiled);
    assert.deepEqual(size, { width, height });
    // A profile never changes the clock.
    assert.deepEqual(
      { frameRate, durationInFrames },
      {
        frameRate: outputTiming(input).frameRate,
        durationInFrames: outputTiming(input).durationInFrames,
      },
    );
  }
  for (const bad of [
    { ...input, profile: "4k" },
    { ...input, profile: null },
    { ...input, profile: { crf: 0 } },
    { ...input, crf: 0 },
    { ...base, profile: "final" },
  ])
    assert.throws(() => parseRenderInput(bad), /render contract/);
});
test("the final bitrate ceiling keeps the longest export inside the output size limit", () => {
  const input = { ...timelineFixture(), profile: "final" as const },
    t = input.props.timeline;
  t.composition = { ...t.composition, durationUs: "1800000000" };
  const { maxRateKbps } = profileEncoder(input);
  assert.equal(maxRateKbps, 3974);
  assert.ok(((maxRateKbps! + 320) * 1000 * 1800) / 8 < 1073741824);
});
test("a preview uses only the proxy made from the current source bytes", async () => {
  const source = { id, kind: "video" as const, durationUs: "3000000" },
    sha = "b".repeat(64),
    proxySha = "c".repeat(64),
    signature = "d".repeat(64);
  const original = {
    id,
    kind: "video",
    duration: "3000000",
    storage_key: `projects/${id}/media/sha256/${sha}`,
    mime_type: "video/mp4",
    content_sha256: sha,
    byte_size: "1000",
    validation_source_sha256: sha,
    audio_present: true,
    source_type: "original",
    root_media_id: id,
  };
  const proxy = {
    media_asset_id: id,
    storage_key: `projects/${id}/derived/${id}/proxy/${signature}/proxy.mp4`,
    parameter_signature: signature,
    content_sha256: proxySha,
    byte_size: "100",
  };
  const resolve = async (
    profile: "preview" | "final" | undefined,
    rows: object[],
    byteSize = "1000",
  ) => {
    const calls: { text: string; values: unknown[] }[] = [];
    const pool = {
      async query(text: string, values: unknown[]) {
        calls.push({ text, values });
        return {
          rows: text.includes("d.kind='proxy'") ? rows : [{ ...original, byte_size: byteSize }],
        };
      },
    };
    const [asset] = await new PostgresRenderAssetResolver(pool as never).resolve(
      id,
      [source],
      new AbortController().signal,
      profile,
    );
    return { asset: asset!, calls };
  };
  const preview = await resolve("preview", [proxy]);
  assert.deepEqual(preview.asset.proxy, {
    sha256: proxySha,
    byteSize: 100,
    name: proxySha + ".mp4",
    objectKey: proxy.storage_key,
  });
  // Sound, caption provenance and duration stay with the original.
  assert.equal(preview.asset.sha256, sha);
  assert.deepEqual(preview.calls[1]!.values, [id, [id], [sha]]);
  for (const profile of ["final", undefined] as const) {
    const { asset, calls } = await resolve(profile, [proxy]);
    assert.equal(asset.proxy, undefined);
    assert.equal(calls.length, 1);
  }
  assert.equal((await resolve("preview", [])).asset.proxy, undefined);
  assert.equal(
    (await resolve("preview", [proxy], "536870900")).asset.proxy,
    undefined,
    "A proxy that does not fit the staging budget is skipped",
  );
  for (const bad of [
    { ...proxy, storage_key: `projects/${id}/derived/other/proxy.mp4` },
    { ...proxy, content_sha256: "../../etc/passwd" },
    { ...proxy, byte_size: "0" },
  ])
    await assert.rejects(resolve("preview", [bad]), /untrusted/);
});

test("US-414: library music needs its own storage key, and a project cannot borrow either rule", async () => {
  const project = "018fe277-6ec0-7000-8000-000000000002",
    sha = "b".repeat(64),
    source = { id, kind: "audio" as const, durationUs: "16000000" };
  const track = {
    id,
    kind: "audio",
    duration: "16000000",
    storage_key: `assets/sha256/${sha}.m4a`,
    mime_type: "audio/mp4",
    content_sha256: sha,
    byte_size: "1000",
    validation_source_sha256: sha,
    source_type: "library",
    root_media_id: id,
    audio_present: true,
  };
  const resolve = (rows: object[]) =>
    new PostgresRenderAssetResolver({
      query: async (text: string, values: unknown[]) => {
        // The credit of this project is what gives it the file, not the row of the registry.
        assert.match(text, /FROM assets l JOIN project_asset_credits c ON c\.asset_id=l\.id/);
        assert.match(text, /c\.project_id=\$1 AND p\.deleted_at IS NULL AND l\.id=ANY/);
        assert.deepEqual(values, [project, [id]]);
        return { rows };
      },
    } as never).resolve(project, [source], new AbortController().signal);
  assert.deepEqual(await resolve([track]), [
    {
      sourceId: id,
      kind: "audio",
      durationUs: "16000000",
      sha256: sha,
      byteSize: 1000,
      name: `${sha}.m4a`,
      objectKey: `assets/sha256/${sha}.m4a`,
      audioPresent: true,
    },
  ]);
  for (const rows of [
    [],
    [track, track],
    [{ ...track, storage_key: `projects/${project}/media/sha256/${sha}` }],
    [{ ...track, storage_key: `assets/sha256/${"c".repeat(64)}.m4a` }],
    [{ ...track, duration: "15000000" }],
    [{ ...track, mime_type: "image/svg+xml" }],
    // Media of a project under the key or in the format of the library.
    [{ ...track, source_type: "original" }],
    [
      {
        ...track,
        source_type: "original",
        storage_key: `projects/${project}/media/sha256/${sha}`,
      },
    ],
  ])
    await assert.rejects(resolve(rows), /untrusted|Ambiguous/);
});

test("US-413: licensed footage is rendered from the registry, and never becomes media of a project", async () => {
  const project = "018fe277-6ec0-7000-8000-000000000002",
    sha = "b".repeat(64),
    source = { id, kind: "video" as const, durationUs: "4000000" };
  const footage = (mime_type = "video/mp4", extension = "mp4") => ({
    id,
    kind: "video",
    duration: "4000000",
    storage_key: `assets/sha256/${sha}.${extension}`,
    mime_type,
    content_sha256: sha,
    byte_size: "1000",
    validation_source_sha256: sha,
    source_type: "library",
    root_media_id: id,
    audio_present: false,
  });
  const resolver = (row: object) =>
      new PostgresRenderAssetResolver({
        query: async (text: string) => {
          assert.match(text, /l\.category IN \('music','broll'\)/);
          return { rows: [row] };
        },
      } as never),
    signal = new AbortController().signal,
    resolve = (row: object) => resolver(row).resolve(project, [source], signal);
  for (const [type, extension] of [
    ["video/mp4", "mp4"],
    ["video/quicktime", "mov"],
    ["video/webm", "webm"],
  ] as const)
    assert.deepEqual(await resolve(footage(type, extension)), [
      {
        sourceId: id,
        kind: "video",
        durationUs: "4000000",
        sha256: sha,
        byteSize: 1000,
        name: `${sha}.mp4`,
        objectKey: `assets/sha256/${sha}.${extension}`,
        audioPresent: false,
      },
    ]);
  for (const row of [
    footage("video/webm", "mp4"),
    footage("image/svg+xml", "svg"),
    { ...footage(), storage_key: `projects/${project}/media/sha256/${sha}` },
    { ...footage(), kind: "audio" },
    { ...footage(), source_type: "original" },
  ])
    await assert.rejects(resolve(row), /untrusted/);
  // The media tools write their result into the project.
  await assert.rejects(
    resolver(footage()).sourceReferences(project, [id], signal),
    /Editing source is unavailable/,
  );
});

test("a proxy never decides whether a preview can finish or what its identity is", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "render-staging-"));
  const file = (letter: string, extra = {}) => ({
    sha256: letter.repeat(64),
    byteSize: 1,
    name: letter.repeat(64) + ".mp4",
    objectKey: letter,
    ...extra,
  });
  const original = file("a", {
    sourceId: id,
    kind: "video",
    durationUs: "2000000",
    audioPresent: true,
  }) as unknown as ResolvedAsset;
  const withProxy: ResolvedAsset = { ...original, proxy: file("b") };
  const signal = new AbortController().signal;
  const context = { jobId: id, correlationId: "render-test" };
  const staged: string[] = [];
  const objects = (broken: string, onBroken = () => undefined as void) => ({
    stage: async (key: string, target: string) => {
      staged.push(key);
      await writeFile(target, "partial", { flag: "wx" });
      if (key !== broken) return;
      onBroken();
      throw new Error("missing object");
    },
  });
  try {
    assert.deepEqual(await stageAssets(objects("none"), [withProxy], work, signal, context), [
      withProxy,
    ]);
    assert.deepEqual(staged, ["a", "b"]);
    for (const name of await readdir(work)) await rm(path.join(work, name));

    // Two sources may share one proxy; the partial download must not block the second attempt.
    const second = { ...withProxy, sourceId: "second" };
    assert.deepEqual(await stageAssets(objects("b"), [withProxy, second], work, signal, context), [
      original,
      { ...original, sourceId: "second" },
    ]);
    assert.deepEqual(await readdir(work), [original.name]);
    await rm(path.join(work, original.name));

    await assert.rejects(
      stageAssets(objects("a"), [withProxy], work, signal, context),
      /missing object/,
    );
    await rm(path.join(work, original.name));
    const controller = new AbortController();
    await assert.rejects(
      stageAssets(
        objects("b", () => controller.abort(new Error("cancelled"))),
        [withProxy],
        work,
        controller.signal,
        context,
      ),
      /cancelled/,
    );

    const input = timelineFixture();
    const signature = renderSignature(input, [original]);
    assert.equal(renderSignature(input, [withProxy]), signature);
    // Unchanged from releases without proxies, so earlier outputs keep their identity.
    assert.equal(
      signature,
      createHash("sha256")
        .update(canonicalJson({ input, assets: [original] }))
        .digest("hex"),
    );
    assert.notEqual(renderSignature(input, [{ ...original, sha256: "c".repeat(64) }]), signature);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
