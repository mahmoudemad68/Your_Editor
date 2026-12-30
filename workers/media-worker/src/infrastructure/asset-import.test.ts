import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ASSET_FRAME_BYTES } from "@editagent/media-core";
import {
  Asset,
  type AssetCategory,
  instant,
  REFUSED_LICENSE_NAMES,
  REFUSED_LICENSE_URLS,
  SPDX_LICENSE_IDS,
} from "@editagent/domain";
import { AssetPackInvalid } from "../application/asset-pack.js";
import { AssetRejected } from "../application/import-asset-pack.js";
import { MediaRejected } from "../application/validate-media.js";
import { parseValidationPolicy } from "../application/validation-policy.js";
import { describeImport, importExitCode } from "../import-assets.js";
import { SandboxedFrameCapture } from "./asset-frame-capture.js";
import { SandboxedAssetValidator } from "./asset-file-validator.js";
import { AssetPackDirectory } from "./asset-pack-directory.js";
import { SandboxedMediaValidator } from "./media-validator.js";
import { PostgresAssetRepository } from "./postgres-asset-repository.js";
import { S3AssetObjects } from "./s3-asset-objects.js";
import { createMediaS3Client } from "./s3-object-stream.js";

const signal = () => new AbortController().signal;
const rejected = (code: string) => (error: unknown) =>
  (error instanceof AssetRejected || error instanceof MediaRejected) && error.code === code;

async function directory(t: TestContext): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), "us411-"));
  t.after(() => rm(created, { recursive: true, force: true }));
  return created;
}

test("US-411 a pack file is copied privately, with its size and digest", async (t) => {
  const root = await directory(t);
  const staging = await directory(t);
  await mkdir(path.join(root, "sfx"));
  await writeFile(path.join(root, "sfx/a.m4a"), "bytes");
  const pack = await AssetPackDirectory.open(root, staging);
  const staged = await pack.stage("sfx/a.m4a", 5, signal());
  assert.equal(staged.byteSize, 5);
  assert.equal(staged.contentSha256, createHash("sha256").update("bytes").digest("hex"));
  await writeFile(path.join(root, "sfx/a.m4a"), "other");
  assert.equal(await readFile(staged.filePath, "utf8"), "bytes");
  await staged.release();
  assert.deepEqual(await readdir(staging), []);
});

test("US-411 links, special files and wrong sizes are refused", { timeout: 20_000 }, async (t) => {
  const root = await directory(t);
  const outside = await directory(t);
  const staging = await directory(t);
  await writeFile(path.join(outside, "secret.m4a"), "secret");
  await symlink(path.join(outside, "secret.m4a"), path.join(root, "link.m4a"));
  await symlink(outside, path.join(root, "folder"));
  await mkdir(path.join(root, "directory.m4a"));
  await writeFile(path.join(root, "empty.m4a"), "");
  await writeFile(path.join(root, "large.m4a"), "123456");
  assert.equal(spawnSync("mkfifo", [path.join(root, "pipe.m4a")]).status, 0);
  const pack = await AssetPackDirectory.open(root, staging);
  for (const [file, code] of [
    ["link.m4a", "unsafe_path"],
    ["folder/secret.m4a", "unsafe_path"],
    [`../${path.basename(outside)}/secret.m4a`, "unsafe_path"],
    ["./large.m4a", "unsafe_path"],
    ["large.m4a/x", "unsafe_path"],
    ["large.m4a\0", "unsafe_path"],
    ["directory.m4a", "unsafe_path"],
    ["pipe.m4a", "unsafe_path"],
    ["none.m4a", "file_missing"],
    ["empty.m4a", "empty_media"],
    ["large.m4a", "file_size_limit_exceeded"],
  ] as const)
    await assert.rejects(pack.stage(file, 5, signal()), rejected(code), file);
  assert.deepEqual(await readdir(staging), []);
});

test("US-411 a folder swapped for a link never leaves the pack", { timeout: 60_000 }, async (t) => {
  const root = await directory(t);
  const outside = await directory(t);
  const staging = await directory(t);
  await mkdir(path.join(root, "folder"));
  await writeFile(path.join(root, "folder/a.m4a"), "inside");
  await writeFile(path.join(outside, "a.m4a"), "secret");
  // Another process, so that a swap can fall between any two steps of the reader.
  const swap = `const fs = require("node:fs");
    const [root, outside] = process.argv.slice(1);
    const folder = root + "/folder";
    process.stdout.write("ready");
    for (;;) {
      fs.renameSync(folder, root + "/real");
      fs.symlinkSync(outside, folder);
      fs.unlinkSync(folder);
      fs.renameSync(root + "/real", folder);
    }`;
  const swapper = spawn(process.execPath, ["-e", swap, root, outside], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(swapper, "exit");
  try {
    await once(swapper.stdout, "data");
    const pack = await AssetPackDirectory.open(root, staging);
    for (let attempt = 0; attempt < 1_500; attempt++) {
      let staged;
      try {
        staged = await pack.stage("folder/a.m4a", 100, signal());
      } catch (error) {
        assert.ok(error instanceof AssetRejected, String(error));
        continue;
      }
      assert.equal(await readFile(staged.filePath, "utf8"), "inside");
      await staged.release();
    }
    assert.equal(swapper.exitCode, null, "the folder was swapped until the end");
  } finally {
    swapper.kill("SIGKILL");
    await exited;
  }
});

test("US-411 the latest license rules of the database are those of the domain", async () => {
  const directory = path.resolve(__dirname, "../../../../apps/api/migrations");
  const names = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  const files = await Promise.all(
    names.map((name) => readFile(path.join(directory, name), "utf8")),
  );
  // A migration that was released never changes, so a later one replaces the whole constraint.
  const latest = (constraint: string) =>
    files
      .flatMap((sql) => sql.split(/(?=CONSTRAINT \w+ )/))
      .filter((part) => part.startsWith(`CONSTRAINT ${constraint} CHECK (`))
      .at(-1) ?? "";
  /** The quoted strings of the first list, which ends at a line that starts with its bracket. */
  const quoted = (text: string) =>
    [...text.slice(0, text.search(/\n *\]/)).matchAll(/'([^'\n]*)'/g)].map(([, value]) => value);
  const [spdx = "", named = ""] = latest("assets_license").split("license_kind = 'named'");
  assert.deepEqual(
    [...spdx.slice(spdx.indexOf(" IN")).matchAll(/'([^']*)'/g)].map(([, value]) => value),
    SPDX_LICENSE_IDS,
  );
  assert.deepEqual(
    quoted(named.slice(named.indexOf("ARRAY["))),
    REFUSED_LICENSE_NAMES.flatMap(({ patterns }) => patterns.map(({ source }) => source)),
  );
  const url = latest("assets_license_url");
  assert.deepEqual(
    quoted(url.slice(url.indexOf("ARRAY["))),
    REFUSED_LICENSE_URLS.map(({ source }) => source),
  );
});

test("US-411 a manifest is one small regular JSON file", async (t) => {
  const root = await directory(t);
  const file = path.join(root, "manifest.json");
  const pack = await AssetPackDirectory.open(root, null);
  await assert.rejects(pack.manifest(), AssetPackInvalid);
  await writeFile(file, '{"a":1}');
  assert.deepEqual(await pack.manifest(), { a: 1 });
  await writeFile(file, "{");
  await assert.rejects(pack.manifest(), /not JSON/);
  await writeFile(file, " ".repeat(1024 * 1024 + 1));
  await assert.rejects(pack.manifest(), /too large/);
  await assert.rejects(AssetPackDirectory.open(path.join(root, "none"), null), AssetPackInvalid);
});

test("US-411 every media file passes the US-127 sandbox", { timeout: 120_000 }, async (t) => {
  const root = await directory(t);
  const policy = parseValidationPolicy({});
  const ffmpeg = process.env["FFMPEG_PATH"] ?? "ffmpeg";
  const ffprobe = process.env["FFPROBE_PATH"] ?? "ffprobe";
  const validator = new SandboxedAssetValidator(policy, ffmpeg, ffprobe);
  const sound = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1"];
  const picture = ["-f", "lavfi", "-i", "testsrc2=size=128x96:rate=30:duration=1"];
  const make = (name: string, args: string[]) => {
    const file = path.join(root, name);
    const made = spawnSync("ffmpeg", ["-v", "error", "-y", ...args, file], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    return file;
  };
  const audio = make("a.m4a", [...sound, "-ac", "2", "-c:a", "aac"]);
  const video = make("v.mp4", [...picture, "-c:v", "libx264", "-threads", "2"]);
  const both = make("b.mp4", [...picture, ...sound, "-c:v", "libx264", "-c:a", "aac"]);
  const check = (category: AssetCategory, file: string) =>
    validator.validate(category, file, signal());

  const checked = await check("music", audio);
  assert.equal(checked.technical.mimeType, "audio/mp4");
  assert.equal(checked.technical.durationUs, 1_000_000n);
  assert.deepEqual(
    [checked.technical.audioCodec, checked.technical.sampleRate, checked.technical.audioChannels],
    ["aac", 48_000, 2],
  );
  const clip = await check("broll", video);
  assert.deepEqual([clip.technical.width, clip.technical.height], [128, 96]);
  assert.equal(clip.technical.audioCodec, null);
  assert.equal((await check("broll", both)).technical.audioCodec, "aac");
  assert.notEqual(checked.validator, clip.validator);
  assert.equal(
    clip.validator,
    `media-${new SandboxedMediaValidator(policy, ffmpeg, ffprobe).policySignature}`,
  );

  const write = async (name: string, data: string | Buffer) => {
    await writeFile(path.join(root, name), data);
    return path.join(root, name);
  };
  const bytes = await readFile(audio);
  for (const [category, file, code] of [
    ["music", both, "unsupported_codec"],
    ["broll", audio, "unsupported_codec"],
    ["sound_effect", make("a.mp3", [...sound]), "invalid_signature"],
    ["sound_effect", make("a.wav", [...sound]), "unsupported_container"],
    ["sound_effect", make("mp3.mp4", [...sound, "-c:a", "libmp3lame"]), "unsupported_codec"],
    ["sound_effect", make("a.mka", [...sound, "-c:a", "aac"]), "unsupported_container"],
    [
      "music",
      await write("list.m4a", "#EXTM3U\nhttp://127.0.0.1:1/a.ts\n"),
      "unsafe_external_reference",
    ],
    ["music", await write("cut.m4a", bytes.subarray(0, bytes.length - 64)), "corrupt_media"],
    ["icon", await write("i.svg", "<svg><script/></svg>"), "unsafe_icon"],
    ["lut", audio, "unsupported_category"],
  ] as const)
    await assert.rejects(check(category, file), rejected(code), `${category} ${file}`);
});

test("US-412 the frame of a clip leaves the sandbox as pixels", { timeout: 120_000 }, async (t) => {
  const root = await directory(t);
  const ffmpeg = process.env["FFMPEG_PATH"] ?? "ffmpeg";
  const capture = new SandboxedFrameCapture(parseValidationPolicy({}), ffmpeg);
  const make = (name: string, args: string[]) => {
    const file = path.join(root, name);
    const made = spawnSync("ffmpeg", ["-v", "error", "-y", ...args, file], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    return file;
  };
  const color = (name: string) => ["-f", "lavfi", "-i", `color=${name}:s=128x96:r=30:d=1`];
  /** The mean of the red, green and blue values. */
  const mean = (pixels: Uint8Array) => {
    assert.equal(pixels.length, ASSET_FRAME_BYTES);
    const sums = [0, 0, 0];
    pixels.forEach((value, index) => (sums[index % 3]! += value));
    return sums.map((sum) => Math.round((sum * 3) / pixels.length));
  };
  const near = (actual: number[], expected: number[]) =>
    assert.ok(
      actual.every((value, index) => Math.abs(value - expected[index]!) <= 6),
      `${actual} is not near ${expected}`,
    );
  // Red, then blue: the middle of three seconds is blue.
  const parts = [...color("red"), ...color("blue"), ...color("blue")];
  const joined = make("parts.mp4", [
    ...parts,
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3:v=1",
    "-c:v",
    "libx264",
  ]);
  near(mean(await capture.capture(joined, 3_000_000n, signal())), [0, 0, 255]);
  // The picture ends long before the sound, so the first frame is the one that exists.
  const short = make("short.mp4", [
    ...color("red"),
    ...["-f", "lavfi", "-i", "sine=duration=6", "-c:v", "libx264", "-c:a", "aac"],
  ]);
  near(mean(await capture.capture(short, 6_000_000n, signal())), [255, 0, 0]);
  const list = path.join(root, "list.mp4");
  await writeFile(list, "#EXTM3U\nhttp://127.0.0.1:1/a.ts\n");
  await assert.rejects(
    capture.capture(list, 1_000_000n, signal()),
    rejected("unsafe_external_reference"),
  );
  await assert.rejects(capture.capture(joined, 3_000_000n, AbortSignal.abort()), /abort/i);
});

test("US-411 the object store receives the registered digest", async (t) => {
  const root = await directory(t);
  const received: { url?: string; headers?: IncomingHttpHeaders; body?: string } = {};
  let status = 200;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      Object.assign(received, {
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      });
      response.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const client = createMediaS3Client({
    endpoint: `http://127.0.0.1:${address.port}`,
    region: "us-east-1",
    bucket: "test",
    accessKeyId: "test",
    secretAccessKey: "test",
  } as Parameters<typeof createMediaS3Client>[0]);
  t.after(() => client.destroy());
  await writeFile(path.join(root, "icon.svg"), "icon bytes");
  const digest = createHash("sha256").update("icon bytes").digest();
  const asset = Asset.restore({
    id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
    category: "icon",
    name: "Icon",
    description: null,
    tags: [],
    music: null,
    license: { kind: "spdx", id: "CC0-1.0", url: null, attribution: null },
    source: { name: "project-generated", url: null },
    trustLevel: "first_party",
    contentSha256: digest.toString("hex"),
    byteSize: 10,
    technical: {
      mimeType: "image/svg+xml",
      durationUs: null,
      width: 24,
      height: 24,
      videoCodec: null,
      audioCodec: null,
      sampleRate: null,
      audioChannels: null,
    },
    validator: "icon-svg-v1",
    createdAt: instant(1n),
  });
  const objects = new S3AssetObjects(client, "test");
  await objects.put(asset, path.join(root, "icon.svg"), signal());
  assert.match(received.url ?? "", new RegExp(`^/test/assets/sha256/${asset.contentSha256}\\.svg`));
  assert.equal(received.headers?.["x-amz-checksum-sha256"], digest.toString("base64"));
  assert.equal(received.headers?.["content-type"], "image/svg+xml");
  assert.equal(received.body, "icon bytes");
  status = 400;
  await assert.rejects(
    objects.put(asset, path.join(root, "icon.svg"), signal()),
    /^Error: Asset upload failed\.$/,
  );
});

const registered = (license: Asset["details"]["license"]): Asset =>
  Asset.restore({
    id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
    category: "sound_effect",
    name: "Click",
    description: null,
    tags: [],
    music: null,
    license,
    source: { name: "stock", url: null },
    trustLevel: "untrusted",
    contentSha256: "ab".repeat(32),
    byteSize: 10,
    technical: {
      mimeType: "audio/mp4",
      durationUs: 5n,
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: "aac",
      sampleRate: 48_000,
      audioChannels: 2,
    },
    validator: "media-test",
    createdAt: instant(1n),
  });

test("FU-209R1 the import reports what a person must look at", () => {
  const free = registered({ kind: "spdx", id: "CC0-1.0", url: null, attribution: null });
  const stock = (id: string) =>
    registered({ kind: "named", id, url: "https://stock.example/terms", attribution: "A" });
  const same = { sameRights: true, differences: [] };
  const known = { status: "duplicate", asset: free, ...same } as const;
  assert.equal(
    describeImport([
      { status: "imported", file: "a.m4a", asset: free },
      { ...known, file: "b.m4a", sameRights: false },
      {
        ...known,
        file: "c.m4a",
        differences: [
          { field: "trust", kept: "untrusted", claimed: "curated" },
          { field: "category", kept: "sound_effect", claimed: "music" },
        ],
      },
      { status: "rejected", file: "d.m4a", code: "corrupt_media" },
      { status: "imported", file: "e.m4a", asset: stock("Example Stock License") },
      { ...known, file: "f.m4a", asset: stock("Example Stock License") },
      { status: "imported", file: "g.m4a", asset: stock('Other "Plus" License') },
    ]),
    [
      `rights-differ b.m4a kept ${free.id}`,
      `trust-differs c.m4a kept ${free.id} as untrusted, not curated`,
      `category-differs c.m4a kept ${free.id} as sound_effect, not music`,
      "rejected d.m4a corrupt_media",
      'review-license "Example Stock License" https://stock.example/terms assets=2',
      'review-license "Other \\"Plus\\" License" https://stock.example/terms assets=1',
      "imported=3 duplicate=3 rejected=1",
      "",
    ].join("\n"),
  );
  assert.equal(importExitCode([{ ...known, file: "a.m4a" }]), 0);
  assert.equal(importExitCode([{ ...known, file: "a.m4a", sameRights: false }]), 1);
  assert.equal(importExitCode([{ status: "rejected", file: "a.m4a", code: "corrupt_media" }]), 1);
  const curated = { field: "trust", kept: "untrusted", claimed: "curated" } as const;
  assert.equal(importExitCode([{ ...known, file: "a.m4a", differences: [curated] }]), 0);
});

test("FU-209R1 the repository reads a row that newer license rules refuse", async () => {
  const contentSha256 = "ab".repeat(32);
  const row = {
    id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
    category: "sound_effect",
    name: "Click",
    description: null,
    tags: [],
    bpm: null,
    moods: null,
    license_kind: "named",
    license_id: "CC-BY-NC-4.0",
    license_url: "https://creativecommons.org/licenses/by-nc/4.0/",
    attribution: "A",
    source_name: "stock",
    source_url: null,
    trust_level: "untrusted",
    content_sha256: contentSha256,
    storage_key: `assets/sha256/${contentSha256}.m4a`,
    mime_type: "audio/mp4",
    byte_size: 10,
    duration_us: "5",
    width: null,
    height: null,
    video_codec: null,
    audio_codec: "aac",
    sample_rate: 48_000,
    audio_channels: 2,
    validator: "media-test",
    created_at: "1",
  };
  const reading = (stored: object) =>
    new PostgresAssetRepository({
      query: async () => ({ rows: [stored] }),
    } as unknown as ConstructorParameters<typeof PostgresAssetRepository>[0]);
  const [asset] = await reading(row).search({});
  assert.equal(asset?.details.license.id, "CC-BY-NC-4.0");
  assert.deepEqual(await reading(row).find(asset!.id), asset);
  assert.deepEqual(await reading(row).findByContent(contentSha256), asset);
  // A damaged row is another matter.
  await assert.rejects(reading({ ...row, license_url: null }).search({}));
  await assert.rejects(reading({ ...row, storage_key: "assets/x" }).search({}));
});
