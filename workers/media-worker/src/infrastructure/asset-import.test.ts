import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  Asset,
  type AssetCategory,
  instant,
  REFUSED_LICENSE_NAMES,
  SPDX_LICENSE_IDS,
} from "@editagent/domain";
import { AssetPackInvalid } from "../application/asset-pack.js";
import { AssetRejected } from "../application/import-asset-pack.js";
import { MediaRejected } from "../application/validate-media.js";
import { parseValidationPolicy } from "../application/validation-policy.js";
import { describeImport } from "../import-assets.js";
import { SandboxedAssetValidator } from "./asset-file-validator.js";
import { AssetPackDirectory } from "./asset-pack-directory.js";
import { SandboxedMediaValidator } from "./media-validator.js";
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

test("US-411 migration 0035 has the license rules of the domain", async () => {
  const sql = await readFile(
    path.resolve(__dirname, "../../../../apps/api/migrations/0035_assets.sql"),
    "utf8",
  );
  const rule = /CONSTRAINT assets_license CHECK \(([\s\S]*?)\n {2}\),/.exec(sql)?.[1] ?? "";
  const [spdx = "", named = ""] = rule.split("license_kind = 'named'");
  const quoted = (text: string) => [...text.matchAll(/'([^']*)'/g)].map(([, value]) => value);
  assert.deepEqual(quoted(spdx.slice(spdx.indexOf(" IN"))), SPDX_LICENSE_IDS);
  assert.deepEqual(
    quoted(named.slice(named.indexOf("ARRAY["))),
    REFUSED_LICENSE_NAMES.flatMap(({ patterns }) => patterns.map(({ source }) => source)),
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
  assert.equal(
    describeImport([
      { status: "imported", file: "a.svg", asset },
      { status: "duplicate", file: "b.svg", asset, sameRights: false },
      { status: "rejected", file: "c.svg", code: "unsafe_icon" },
    ]),
    `rights-differ b.svg kept ${asset.id}\nrejected c.svg unsafe_icon\nimported=1 duplicate=1 rejected=1\n`,
  );
});
