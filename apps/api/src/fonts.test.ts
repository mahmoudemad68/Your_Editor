import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { instant, Project, projectId, userId } from "@editagent/domain";
import { BUNDLED_FONTS, FontValidator, readBundledFont } from "@editagent/font-core";
import {
  FontInspectionBusy,
  type FontInspector,
  FontRegistry,
  type InspectedFont,
} from "./application/fonts.js";
import { InMemoryFontRepository } from "./application/in-memory-fonts.js";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { createApiApplication } from "./create-api-application.js";
import {
  bundledFonts,
  NodeFontIdGenerator,
  ThreadFontInspector,
} from "./infrastructure/font-inspector.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { S3ObjectStorage } from "./infrastructure/s3-object-storage.js";
import { bindActor } from "./presentation/actor.js";
import type { FontDto, FontFileDto } from "./presentation/font.dto.js";

const OWNER = userId("018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f");
const EDITOR = userId("018f6b6e-7c3a-7222-8d3e-9c0b1a2d3e4f");
const VIEWER = userId("018f6b6e-7c3a-7333-8d3e-9c0b1a2d3e4f");
const STRANGER = userId("018f6b6e-7c3a-7444-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const OTHER = projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f");
const NOW = instant(1_700_000_000_000n);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const cairo = () => readBundledFont(BUNDLED_FONTS[0]!);
const declare = (bytes: Uint8Array) => ({
  filename: "../Cairo.ttf",
  mimeType: "font/ttf",
  byteSize: bytes.byteLength,
  sha256: sha256(bytes),
});

async function setup(inspector: FontInspector = new ThreadFontInspector()) {
  const projects = new InMemoryProjectRepository();
  const objects = new MemoryObjectStorage();
  const fonts = new InMemoryFontRepository();
  const clock = { now: () => NOW };
  await projects.save(
    Project.create(PROJECT, "Launch", OWNER, NOW)
      .grantMembership(OWNER, EDITOR, "editor", NOW)
      .grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  const app = await createApiApplication(
    {
      projects,
      clock,
      ids: { next: () => PROJECT },
      media: new InMemoryMediaAssetRepository(),
      objects,
      mediaIds: new NodeMediaAssetIdGenerator(),
      presignTtlSeconds: 900,
      fonts: new FontRegistry(
        projects,
        fonts,
        objects,
        inspector,
        bundledFonts,
        new NodeFontIdGenerator(),
        clock,
        900,
      ),
    },
    (use) =>
      use((request, _response, next) => {
        const actor = (request as { headers: Record<string, string | undefined> }).headers[
          "x-test-actor"
        ];
        if (actor) bindActor(request, userId(actor));
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as { port: number };
  const call = async <T = Record<string, unknown>>(
    actor: string | null,
    method: string,
    route: string,
    body?: unknown,
  ) => {
    const response = await fetch(`http://127.0.0.1:${port}/projects/${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(actor ? { "x-test-actor": actor } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  /** Declares the font, then stores it the way the browser's signed PUT does. */
  const upload = async (bytes: Uint8Array, project: string = PROJECT, actor: string = OWNER) => {
    const begun = await call<{ storageKey: string }>(
      actor,
      "POST",
      `${project}/fonts/uploads`,
      declare(bytes),
    );
    assert.equal(begun.status, 201);
    await objects.put(begun.body.storageKey, bytes, "font/ttf", sha256(bytes));
    return begun.body.storageKey;
  };
  return { objects, fonts, call, upload, close: () => app.close() };
}

test("an uploaded font is validated, rewritten, listed and served by signed URL", async () => {
  const { objects, call, upload, close } = await setup();
  try {
    const bytes = await cairo();
    const quarantine = await upload(bytes);
    assert.equal(quarantine, `projects/${PROJECT}/fonts/quarantine/${sha256(bytes)}`);
    const complete = () =>
      call<FontDto>(OWNER, "POST", `${PROJECT}/fonts/uploads/complete`, {
        ...declare(bytes),
        tags: ["educational", "clean"],
      });
    const created = await complete();
    assert.equal(created.status, 201);
    assert.equal(created.body.family, "Cairo");
    assert.equal(created.body.supportsArabic, true);
    for (const weight of [400, 500, 600, 700, 800, 900])
      assert.ok(created.body.weights.includes(weight));
    assert.deepEqual(created.body.tags, ["clean", "educational"]);
    assert.notEqual(created.body.sha256, sha256(bytes));
    assert.equal(JSON.stringify(created.body).includes("projects/"), false);

    // The upload is gone. Only the rewritten bytes remain, at the key the URL signs.
    const stored = `projects/${PROJECT}/fonts/sha256/${created.body.sha256}.ttf`;
    assert.deepEqual([...objects.objects.keys()], [stored]);
    assert.equal(sha256(await objects.get(stored)), created.body.sha256);
    const file = await call<FontFileDto>(VIEWER, "GET", `${PROJECT}/fonts/${created.body.id}/file`);
    assert.equal(file.status, 200);
    assert.ok(file.body.url.endsWith(stored));
    assert.equal(file.body.expiresInSeconds, 900);
    assert.equal(file.body.sha256, created.body.sha256);

    // The same source is one font, with or without the discarded upload.
    assert.deepEqual((await complete()).body, created.body);
    const listed = await call<{ fonts: FontDto[] }>(VIEWER, "GET", `${PROJECT}/fonts`);
    assert.deepEqual(
      listed.body.fonts.map((font) => [font.source, font.family, font.supportsArabic]),
      [
        ["default", "Cairo", true],
        ["default", "Inter", false],
        ["default", "Montserrat", false],
        ["default", "Noto Sans Arabic", true],
        ["project", "Cairo", true],
      ],
    );
    const tagged = await call<FontDto>(EDITOR, "PUT", `${PROJECT}/fonts/${created.body.id}/tags`, {
      tags: ["modern"],
    });
    assert.deepEqual(tagged.body, { ...created.body, tags: ["modern"] });
  } finally {
    await close();
  }
});

test("a malformed font gets 422 and leaves nothing to list, sign or render", async () => {
  const { objects, fonts, call, upload, close } = await setup();
  try {
    const font = await cairo();
    const damaged = Buffer.from(font);
    damaged[damaged.length - 5]! ^= 0xff;
    for (const [bytes, code] of [
      [font.subarray(0, font.length >> 1), "malformed_font"],
      [damaged, "checksum_mismatch"],
      [Buffer.from("<html><script>alert(1)</script></html>"), "unsupported_format"],
    ] as const) {
      await upload(bytes);
      const refused = await call(
        OWNER,
        "POST",
        `${PROJECT}/fonts/uploads/complete`,
        declare(bytes),
      );
      assert.equal(refused.status, 422);
      assert.equal(refused.body["code"], code);
      assert.equal(objects.objects.size, 0);
      assert.equal(fonts.rows.size, 0);
    }
    const listed = await call<{ fonts: FontDto[] }>(OWNER, "GET", `${PROJECT}/fonts`);
    assert.equal(
      listed.body.fonts.some((item) => item.source === "project"),
      false,
    );
  } finally {
    await close();
  }
});

test("fonts are visible only to members of their Project", async () => {
  const { call, upload, close } = await setup();
  try {
    const bytes = await cairo();
    await upload(bytes);
    const route = `${PROJECT}/fonts`;
    const complete = (actor: string | null, project: string = PROJECT) =>
      call<FontDto>(actor, "POST", `${project}/fonts/uploads/complete`, declare(bytes));
    assert.equal((await complete(null)).status, 401);
    assert.equal((await complete(VIEWER)).status, 403);
    assert.equal((await complete(STRANGER)).status, 404);
    const created = await complete(EDITOR);
    assert.equal(created.status, 201);
    const { id } = created.body;

    for (const [method, path, body] of [
      ["GET", route, undefined],
      ["GET", `${route}/${id}/file`, undefined],
      ["GET", `${route}/cairo/file`, undefined],
      ["PUT", `${route}/${id}/tags`, { tags: [] }],
      ["POST", `${route}/uploads`, declare(bytes)],
    ] as const) {
      assert.equal((await call(null, method, path, body)).status, 401);
      assert.equal((await call(STRANGER, method, path, body)).status, 404);
    }
    assert.equal((await call(VIEWER, "PUT", `${route}/${id}/tags`, { tags: [] })).status, 403);
    assert.equal((await call(VIEWER, "POST", `${route}/uploads`, declare(bytes))).status, 403);

    // The other Project's Owner cannot reach the font by naming it under their own Project.
    assert.equal((await call(STRANGER, "GET", `${OTHER}/fonts/${id}/file`)).status, 404);
    assert.equal(
      (await call(STRANGER, "PUT", `${OTHER}/fonts/${id}/tags`, { tags: [] })).status,
      404,
    );
    // Knowing the hash of another Project's upload does not register it.
    assert.equal((await complete(STRANGER, OTHER)).status, 409);
    const other = await call<{ fonts: FontDto[] }>(STRANGER, "GET", `${OTHER}/fonts`);
    assert.equal(
      other.body.fonts.some((font) => font.id === id),
      false,
    );
  } finally {
    await close();
  }
});

test("default fonts are published once and signed for any member", async () => {
  const { objects, call, close } = await setup();
  try {
    let writes = 0;
    const put = objects.put.bind(objects);
    objects.put = async (...args) => {
      writes++;
      if (writes === 1) throw new Error("storage is down");
      return put(...args);
    };
    const sign = () => call<FontFileDto>(VIEWER, "GET", `${PROJECT}/fonts/noto-sans-arabic/file`);
    assert.equal((await sign()).status, 502);
    const signed = await Promise.all([sign(), sign()]);
    const font = BUNDLED_FONTS.find((item) => item.id === "noto-sans-arabic")!;
    for (const { status, body } of signed) {
      assert.equal(status, 200);
      assert.ok(body.url.endsWith(`fonts/default/${font.sha256}.ttf`));
    }
    assert.equal(writes, 2);
    assert.equal(sha256(await objects.get(`fonts/default/${font.sha256}.ttf`)), font.sha256);
    assert.equal((await call(VIEWER, "GET", `${PROJECT}/fonts/comic-sans/file`)).status, 404);
    assert.equal((await call(VIEWER, "GET", `${PROJECT}/fonts/..%2Fcairo/file`)).status, 400);
  } finally {
    await close();
  }
});

test("declarations and stored objects that do not match are refused before validation", async () => {
  const inspected: string[] = [];
  const { objects, call, upload, close } = await setup({
    validator: "test",
    async inspect(_bytes, _format, account): Promise<InspectedFont> {
      inspected.push(account);
      throw new FontInspectionBusy();
    },
  });
  try {
    const bytes = await cairo();
    const good = declare(bytes);
    for (const change of [
      { mimeType: "font/woff" },
      { mimeType: "constructor" },
      { byteSize: 8 * 1024 * 1024 + 1 },
      { byteSize: 0 },
      { sha256: "x" },
      { filename: "" },
      { filename: "a\u0000b" },
      { storageKey: "projects/x" },
    ])
      assert.equal(
        (await call(OWNER, "POST", `${PROJECT}/fonts/uploads`, { ...good, ...change })).status,
        400,
      );
    const complete = (change: object = {}) =>
      call(OWNER, "POST", `${PROJECT}/fonts/uploads/complete`, { ...good, ...change });
    assert.equal((await complete({ tags: ["retro"] })).status, 400);
    assert.equal((await complete({ tags: ["clean", "clean"] })).status, 400);
    assert.equal((await complete()).status, 409);
    const key = await upload(bytes);
    assert.equal((await complete({ byteSize: 10 })).status, 409);
    assert.equal((await complete({ mimeType: "font/otf" })).status, 409);
    // The metadata matches but the bytes read back do not.
    await objects.put(key, Buffer.alloc(bytes.byteLength), "font/ttf", good.sha256);
    assert.equal((await complete()).status, 409);
    assert.deepEqual(inspected, []);

    // A busy validator keeps the upload, so the same request can be repeated.
    await upload(bytes);
    assert.equal((await complete()).status, 503);
    // Validation slots are shared fairly between accounts.
    assert.deepEqual(inspected, [OWNER]);
    assert.ok(objects.objects.has(key));
  } finally {
    await close();
  }
});

test("a validation that runs out of time keeps the upload and can be repeated", async () => {
  const slow = new ThreadFontInspector(new FontValidator({ timeoutMs: 1 }));
  const { objects, fonts, call, upload, close } = await setup(slow);
  try {
    const bytes = await cairo();
    const key = await upload(bytes);
    const refused = await call(OWNER, "POST", `${PROJECT}/fonts/uploads/complete`, declare(bytes));
    assert.equal(refused.status, 503);
    assert.equal(refused.body["code"], undefined);
    assert.ok(objects.objects.has(key));
    assert.equal(fonts.rows.size, 0);
  } finally {
    await close();
  }
});

test("the signed upload accepts only the declared number of bytes", async () => {
  const { objects, call, close } = await setup();
  try {
    // Signing needs no server.
    const s3 = new S3ObjectStorage({
      endpoint: "http://127.0.0.1:9",
      publicEndpoint: "http://127.0.0.1:9",
      bucket: "fonts",
      accessKeyId: "test",
      secretAccessKey: "test-secret",
      region: "us-east-1",
    });
    objects.presignPut = (request) => s3.presignPut(request);
    const begun = await call<{ uploadUrl: string; requiredHeaders: Record<string, string> }>(
      OWNER,
      "POST",
      `${PROJECT}/fonts/uploads`,
      declare(await cairo()),
    );
    assert.equal(begun.status, 201);
    const signed = new URL(begun.body.uploadUrl).searchParams.get("X-Amz-SignedHeaders");
    assert.ok(signed?.split(";").includes("content-length"));
    // A browser sets this header itself and refuses to let a page set it.
    assert.equal("Content-Length" in begun.body.requiredHeaders, false);
  } finally {
    await close();
  }
});

test("concurrent completions of one source register one font", async () => {
  const { fonts, call, upload, close } = await setup();
  try {
    const bytes = await cairo();
    await upload(bytes);
    const complete = () =>
      call<FontDto>(OWNER, "POST", `${PROJECT}/fonts/uploads/complete`, declare(bytes));
    const [first, second] = await Promise.all([complete(), complete()]);
    assert.deepEqual([first.status, second.status], [201, 201]);
    assert.equal(first.body.id, second.body.id);
    assert.deepEqual([...fonts.rows.keys()], [first.body.id]);
  } finally {
    await close();
  }
});
