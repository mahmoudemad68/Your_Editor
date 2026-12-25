import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { DEFAULT_FONT_IDS } from "@editagent/domain";
import { PermanentJobError } from "@editagent/job-queue";
import { MAX_RENDER_FONTS, RenderFonts, signedGets } from "./font-staging.js";

const PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const OTHER = "018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f";
const FONT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const signal = new AbortController().signal;
const content = Buffer.from("validated font bytes");
const sha256 = createHash("sha256").update(content).digest("hex");
const row = {
  id: FONT,
  format: "ttf",
  content_sha256: sha256,
  byte_size: content.length,
  storage_key: `projects/${PROJECT}/fonts/sha256/${sha256}.ttf`,
};

/** A registry holding `row`, and an object store reachable only through signed URLs. */
async function setup(
  t: TestContext,
  options: { row?: Partial<typeof row>; body?: Buffer; status?: number; location?: string } = {},
) {
  const work = await mkdtemp(path.join(tmpdir(), "render-fonts-"));
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(
      options.status ?? 200,
      options.location ? { location: options.location } : {},
    );
    response.end(options.body ?? content);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new S3Client({
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: "us-east-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    forcePathStyle: true,
  });
  t.after(async () => {
    client.destroy();
    server.closeAllConnections();
    server.close();
    await rm(work, { recursive: true, force: true });
  });
  const queries: unknown[][] = [];
  const pool = {
    async query(sql: string, values: unknown[]) {
      queries.push(values);
      assert.match(sql, /f\.project_id=\$1 AND p\.deleted_at IS NULL/);
      // A timeline keeps a font that was unticked later (US-408), and it must still render.
      assert.doesNotMatch(sql, /project_font_selections/);
      const [project, ids] = values as [string, string[]];
      const rows =
        project === PROJECT && ids.includes(FONT) ? [{ ...row, ...(options.row ?? {}) }] : [];
      return { rows };
    },
  } as unknown as ConstructorParameters<typeof RenderFonts>[0];
  const fonts = new RenderFonts(pool, signedGets(client, "editagent"));
  const stage = async (project: string, ids: readonly string[]) => {
    const resolved = await fonts.resolve(project, ids);
    await fonts.stage(resolved, work, signal);
    return resolved;
  };
  return { fonts, stage, work, requests, queries };
}

test("a project font is fetched by signed URL and verified into the workspace", async (t) => {
  const { fonts, stage, work, requests } = await setup(t);
  await fonts.resolve(PROJECT, [FONT]);
  assert.deepEqual([requests, await readdir(work)], [[], []], "Sizes are known before a download");
  assert.deepEqual(await stage(PROJECT, [FONT]), [
    {
      fontId: FONT,
      sha256,
      byteSize: content.length,
      name: `${sha256}.ttf`,
      objectKey: row.storage_key,
    },
  ]);
  assert.deepEqual(await readFile(path.join(work, `${sha256}.ttf`)), content);
  assert.equal(requests.length, 1);
  const url = new URL(requests[0]!, "http://storage");
  assert.equal(url.pathname, `/editagent/${row.storage_key}`);
  assert.ok(url.searchParams.get("X-Amz-Signature"));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
});

test("no font and a default font cause no database or storage access", async (t) => {
  const { fonts, requests, queries } = await setup(t);
  assert.deepEqual(await fonts.resolve(PROJECT, []), []);
  // The executor has the default fonts in its image, so none is ever asked for here.
  for (const id of DEFAULT_FONT_IDS)
    await assert.rejects(fonts.resolve(PROJECT, [id]), PermanentJobError);
  assert.deepEqual([requests, queries], [[], []]);
});

test("a font that is not a validated font of the job's Project is never fetched", async (t) => {
  const { stage, work, requests } = await setup(t);
  for (const [project, ids] of [
    [OTHER, [FONT]],
    [PROJECT, ["018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f"]],
    [PROJECT, ["../quarantine"]],
    [PROJECT, [FONT, FONT]],
    [
      PROJECT,
      Array.from({ length: MAX_RENDER_FONTS + 1 }, (_, index) => FONT.slice(0, -1) + index),
    ],
  ] as const)
    await assert.rejects(stage(project, ids), PermanentJobError);
  assert.deepEqual([requests, await readdir(work)], [[], []]);
});

test("a row that names other storage is refused before a URL is signed", async (t) => {
  for (const change of [
    { storage_key: `projects/${PROJECT}/fonts/quarantine/${sha256}` },
    { storage_key: `projects/${OTHER}/fonts/sha256/${sha256}.ttf` },
    { format: "woff2" },
    { byte_size: 0 },
    { byte_size: 64 * 1024 * 1024 },
  ]) {
    const { stage, requests } = await setup(t, { row: change });
    await assert.rejects(stage(PROJECT, [FONT]), PermanentJobError);
    assert.deepEqual(requests, []);
  }
});

test("changed, oversized, missing and redirected objects leave no file", async (t) => {
  for (const options of [
    { body: Buffer.from("validated font bytez") },
    { body: content.subarray(1) },
    { body: Buffer.alloc(1024 * 1024) },
    { status: 404 },
    { status: 500 },
    { status: 302, location: "http://169.254.169.254/" },
  ]) {
    const { stage, work } = await setup(t, options);
    await assert.rejects(stage(PROJECT, [FONT]), (error: Error) => {
      assert.equal(error.message.includes("X-Amz"), false);
      return true;
    });
    assert.deepEqual(await readdir(work), []);
  }
});
