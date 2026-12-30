import "reflect-metadata";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import {
  DerivedAsset,
  instant,
  MediaAsset,
  mediaAssetId,
  Project,
  projectId,
  userId,
} from "@editagent/domain";
import { createServiceLogger } from "@editagent/shared";
import { InMemoryMediaAssetRepository } from "../application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "../application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "../application/memory-object-storage.js";
import { spriteLayout } from "../application/media-library.js";
import { createApiApplication } from "../create-api-application.js";
import type { MediaLibraryResponseDto, MediaPreviewResponseDto } from "./media-library.dto.js";
import { bindActor } from "./actor.js";

const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1)),
  EDITOR = userId(id(2)),
  VIEWER = userId(id(3)),
  STRANGER = userId(id(4));
const PROJECT = projectId(id(10)),
  OTHER = projectId(id(11)),
  MISSING = projectId(id(12));
const NOW = instant(100n);
function source(n: number, project = PROJECT) {
  return MediaAsset.createUploaded({
    id: mediaAssetId(id(n)),
    projectId: project,
    createdAt: NOW,
    displayFilename: `clip-${n}.mp4`,
    mimeType: "video/mp4",
    byteSize: 32,
    contentSha256: n.toString(16).padStart(64, "0"),
  });
}
function validated(asset: MediaAsset) {
  return MediaAsset.restore({
    ...asset.toSnapshot(),
    inspectionStatus: "completed",
    duration: "65000000",
    container: "MP4",
    videoCodec: "h264",
    width: 320,
    height: 180,
    displayWidth: 320,
    displayHeight: 180,
    rotation: 0,
    frameRateNumerator: "25",
    frameRateDenominator: "1",
    frameRateMode: "constant",
    streams: [
      {
        codecType: "video",
        codecName: "h264",
        width: 320,
        height: 180,
        sampleRate: null,
        channels: null,
      },
    ],
  }).recordValidation("cd".repeat(32), null, NOW);
}
function derivative(
  source: MediaAsset,
  n: number,
  variant: string,
  at: bigint,
  parameters: Record<string, unknown> = {},
  ownerProject = source.projectId,
) {
  const kind = variant === "proxy" ? "proxy" : "thumbnail";
  const signature = n.toString(16).padStart(64, "0");
  return new DerivedAsset(id(n), source.id, kind, at, at, {
    projectId: ownerProject,
    storageKey: `projects/${ownerProject}/derived/${source.id}/${kind}/${signature}/${variant === "proxy" ? "proxy.mp4" : `${variant}.jpg`}`,
    parameterSignature: signature,
    mimeType: variant === "proxy" ? "video/mp4" : "image/jpeg",
    byteSize: "100",
    sha256: "ef".repeat(32),
    metadata: { variant, parameters, internal: "/private/worker/path" },
  });
}
const layout = { tileWidth: 160, tileHeight: 90, columns: 3, rows: 2, timestampsUs: [1, 2, 3, 4] };

test("US-125 authenticated media list, persisted states/order and preview IDOR", async () => {
  const projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository();
  const project = Project.create(PROJECT, "Library", OWNER, NOW)
    .grantMembership(OWNER, EDITOR, "editor", NOW)
    .grantMembership(OWNER, VIEWER, "viewer", NOW);
  await projects.save(project, null);
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  const emptyProject = projectId(id(13));
  await projects.save(Project.create(emptyProject, "Empty", OWNER, NOW), null);
  const pending = source(20),
    rejected = source(21).recordValidation("cd".repeat(32), "invalid_signature", NOW),
    ready = validated(source(22)),
    awaitingDerive = validated(source(23)),
    failed = source(24).recordInspectionFailure("timeout", NOW),
    other = validated(source(25, OTHER));
  for (const asset of [failed, ready, rejected, pending, other, awaitingDerive])
    await media.save(asset);
  const rows = [
    derivative(ready, 100, "proxy", 101n),
    derivative(ready, 101, "proxy", 102n),
    derivative(ready, 102, "proxy", 102n),
    derivative(ready, 103, "poster", 102n),
    derivative(ready, 104, "sprite", 101n, layout),
    derivative(ready, 105, "sprite", 102n, { ...layout, timestampsUs: [] }),
    derivative(other, 106, "proxy", 103n),
    derivative(ready, 108, "proxy", 999n, {}, OTHER),
  ];
  let reads = 0;
  const signed: { key: string; ttl: number }[] = [];
  const objects = new MemoryObjectStorage();
  objects.presignGet = async (key: string, ttl?: number) => {
    signed.push({ key, ttl: ttl ?? 0 });
    return { url: `https://private.test/${key}?signature=temporary` };
  };
  const app = await createApiApplication(
    {
      projects,
      media,
      derivedAssets: {
        async listByMediaAsset() {
          reads++;
          return rows;
        },
      },
      objects,
      clock: { now: () => NOW },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => pending.id },
      presignTtlSeconds: 900,
    },
    (use) =>
      use((request, _response, next) => {
        const actor = (request as { headers: Record<string, string> }).headers["x-test-actor"];
        if (actor) bindActor(request, userId(actor));
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const list = `/projects/${PROJECT}/media`,
    preview = `${list}/${ready.id}/preview`;
  const get = (route: string, actor?: string) =>
    fetch(base + route, actor ? { headers: { "x-test-actor": actor } } : {});
  try {
    for (const route of [list, preview]) {
      assert.equal((await get(route)).status, 401);
      assert.equal((await get(route, STRANGER)).status, 404);
      assert.equal((await fetch(base + route, { headers: { "x-user-id": OWNER } })).status, 401);
    }
    assert.equal(reads, 0);
    assert.equal(signed.length, 0);
    assert.deepEqual(await (await get(`/projects/${emptyProject}/media`, OWNER)).json(), {
      media: [],
    });
    for (const actor of [OWNER, EDITOR, VIEWER]) {
      const response = await get(list, actor);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const body = (await response.json()) as MediaLibraryResponseDto;
      assert.deepEqual(
        body.media.map((a: { id: string }) => a.id),
        [pending.id, rejected.id, ready.id, awaitingDerive.id, failed.id],
      );
      assert.equal(body.media[0]!.inspectionStatus, "pending");
      assert.equal(body.media[1]!.validationStatus, "rejected");
      assert.equal(body.media[1]!.rejectionMessage, "The file is not recognized media.");
      assert.deepEqual(body.media[1]!.previews, { proxy: false, poster: false, sprite: false });
      assert.deepEqual(body.media[2]!.previews, { proxy: true, poster: true, sprite: true });
      assert.deepEqual(body.media[3]!.previews, { proxy: false, poster: false, sprite: false });
      assert.equal(body.media[4]!.inspectionError, "timeout");
      assert.doesNotMatch(
        JSON.stringify(body),
        /storageKey|storage_key|\/private|X-Amz|parameters|payload/,
      );
      const issued = await get(preview, actor);
      assert.equal(issued.status, 200);
      assert.equal(issued.headers.get("cache-control"), "private, no-store");
      const contract = (await issued.json()) as MediaPreviewResponseDto;
      assert.equal(contract.expiresInSeconds, 900);
      assert.deepEqual(contract.sprite.layout, { ...layout, timestampsUs: ["1", "2", "3", "4"] });
      assert.ok(contract.proxy.url!.includes(rows[2]!.artifact!.storageKey));
      assert.ok(contract.sprite.url!.includes(rows[4]!.artifact!.storageKey));
      assert.doesNotMatch(
        JSON.stringify(contract),
        /storageKey|parameterSignature|sha256|internal|\/private\//,
      );
    }
    const persisted = await (await get(list, OWNER)).json();
    assert.deepEqual(await (await get(list, OWNER)).json(), persisted, "reload snapshot stable");
    const beforeRead = reads,
      beforeSign = signed.length;
    for (const route of [
      `${list}/${other.id}/preview`,
      `/projects/${OTHER}/media/${ready.id}/preview`,
      `/projects/${MISSING}/media`,
      `/projects/${MISSING}/media/${ready.id}/preview`,
    ])
      assert.equal((await get(route, OWNER)).status, 404);
    assert.equal(reads, beforeRead);
    assert.equal(signed.length, beforeSign);
    const rejectedContract = (await (
      await get(`${list}/${rejected.id}/preview`, OWNER)
    ).json()) as MediaPreviewResponseDto;
    assert.equal(rejectedContract.proxy.available, false);
    assert.equal(signed.length, beforeSign);
    assert.ok(signed.every((a) => a.ttl === 900 && a.key.includes("/derived/")));
    const current = await projects.findById(PROJECT);
    await projects.save(current!.project.deleteProject(OWNER, instant(101n)), current!.revision);
    assert.equal((await get(list, OWNER)).status, 404);
    assert.equal((await get(preview, OWNER)).status, 404);
  } finally {
    await app.close();
  }
});

test("a still picture gets a signed link only for members of its own project", async () => {
  const projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository();
  await projects.save(
    Project.create(PROJECT, "Stills", OWNER, NOW)
      .grantMembership(OWNER, EDITOR, "editor", NOW)
      .grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  const still = (n: number, project = PROJECT, mimeType = "image/png") =>
    MediaAsset.restore({ ...source(n, project).toSnapshot(), kind: "image", mimeType });
  const inspected = (asset: MediaAsset) =>
    MediaAsset.restore({
      ...asset.toSnapshot(),
      inspectionStatus: "completed",
      container: "PNG",
      videoCodec: "png",
      width: 320,
      height: 180,
      displayWidth: 320,
      displayHeight: 180,
      rotation: 0,
      frameRateMode: "unknown",
      streams: [
        {
          codecType: "video",
          codecName: "png",
          width: 320,
          height: 180,
          sampleRate: null,
          channels: null,
        },
      ],
    });
  const valid = (asset: MediaAsset) =>
    inspected(asset).recordValidation("cd".repeat(32), null, NOW);
  const ready = valid(still(30)),
    photo = valid(still(31, PROJECT, "image/jpeg")),
    pending = still(32),
    unchecked = inspected(still(33)),
    rejected = inspected(still(34)).recordValidation("cd".repeat(32), "invalid_signature", NOW),
    video = validated(source(35)),
    other = valid(still(36, OTHER));
  for (const asset of [ready, photo, pending, unchecked, rejected, video, other])
    await media.save(asset);
  const signed: { key: string; ttl: number }[] = [];
  let available = true;
  const objects = new MemoryObjectStorage();
  objects.presignGet = async (key: string, ttl?: number) => {
    if (!available) throw new Error("storage");
    signed.push({ key, ttl: ttl ?? 0 });
    return { url: `https://private.test/${key}?signature=temporary` };
  };
  const app = await createApiApplication(
    {
      projects,
      media,
      derivedAssets: { listByMediaAsset: async () => [] },
      objects,
      clock: { now: () => NOW },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => ready.id },
      presignTtlSeconds: 900,
    },
    (use) =>
      use((request, _response, next) => {
        const actor = (request as { headers: Record<string, string> }).headers["x-test-actor"];
        if (actor) bindActor(request, userId(actor));
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const get = (project: string, asset: MediaAsset, actor?: string) =>
    fetch(
      `${base}/projects/${project}/media/${asset.id}/preview`,
      actor ? { headers: { "x-test-actor": actor } } : {},
    );
  try {
    // Nobody, a non-member, a member who names another project, and the other project's member who
    // names this one.
    assert.equal((await get(PROJECT, ready)).status, 401);
    assert.equal((await get(PROJECT, ready, STRANGER)).status, 404);
    assert.equal((await get(PROJECT, other, OWNER)).status, 404);
    assert.equal((await get(OTHER, other, OWNER)).status, 404);
    assert.equal((await get(OTHER, ready, STRANGER)).status, 404);
    assert.deepEqual(signed, []);
    for (const actor of [OWNER, EDITOR, VIEWER])
      for (const asset of [ready, photo]) {
        const response = await get(PROJECT, asset, actor);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        const body = (await response.json()) as MediaPreviewResponseDto;
        const key = `projects/${PROJECT}/media/sha256/${asset.contentSha256}`;
        assert.deepEqual(body.image, {
          available: true,
          url: `https://private.test/${key}?signature=temporary`,
        });
        assert.equal(body.expiresInSeconds, 900);
        assert.equal(body.frameRate, null);
        assert.equal(body.proxy.available, false);
        assert.deepEqual(signed.at(-1), { key, ttl: 900 });
      }
    const before = signed.length;
    for (const asset of [pending, unchecked, rejected, video]) {
      const response = await get(PROJECT, asset, OWNER);
      assert.equal(response.status, 200);
      const body = (await response.json()) as MediaPreviewResponseDto;
      assert.deepEqual(body.image, { available: false, url: null });
      // The original of a video is never signed here, only its rate is told.
      assert.deepEqual(
        body.frameRate,
        asset === video ? { numerator: "25", denominator: "1" } : null,
      );
    }
    assert.equal(signed.length, before);
    available = false;
    const failed = await get(PROJECT, ready, OWNER);
    assert.equal(failed.status, 502);
    assert.doesNotMatch(await failed.text(), /sha256|private\.test/);
  } finally {
    await app.close();
  }
});

test("extracted speech is signed only on request, for members, from the current source", async () => {
  const projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository();
  await projects.save(
    Project.create(PROJECT, "Speech", OWNER, NOW).grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  const ready = validated(source(40)),
    silent = validated(source(41)),
    other = validated(source(42, OTHER)),
    rejected = source(43).recordValidation("cd".repeat(32), "invalid_signature", NOW);
  for (const asset of [ready, silent, other, rejected]) await media.save(asset);
  const audio = (
    of: MediaAsset,
    n: number,
    variant: "asr" | "mix",
    at: bigint,
    sourceSha256: unknown = of.contentSha256,
    project = of.projectId,
  ) => {
    const signature = n.toString(16).padStart(64, "0");
    return new DerivedAsset(id(n), of.id, "extracted-audio", at, at, {
      projectId: project,
      storageKey: `projects/${project}/derived/${of.id}/extracted-audio/${signature}/${variant}.wav`,
      parameterSignature: signature,
      mimeType: "audio/wav",
      byteSize: "4",
      sha256: "ef".repeat(32),
      metadata: { variant, parameters: { sourceSha256 }, internal: "/private/worker/path" },
    });
  };
  const older = audio(ready, 200, "asr", 101n),
    current = audio(ready, 201, "asr", 102n);
  let rows = [
    derivative(ready, 100, "proxy", 101n),
    older,
    current,
    audio(ready, 202, "mix", 103n),
    audio(ready, 203, "asr", 104n, "ab".repeat(32)),
    audio(ready, 204, "asr", 105n, null),
    audio(ready, 205, "asr", 106n, ready.contentSha256, OTHER),
    audio(other, 206, "asr", 107n),
  ];
  const objects = new MemoryObjectStorage();
  for (const row of rows)
    await objects.put(row.artifact!.storageKey, new Uint8Array(4), row.artifact!.mimeType, "");
  const signed: { key: string; ttl: number }[] = [];
  let failure: "stat" | "sign" | null = null;
  objects.presignGet = async (key: string, ttl?: number) => {
    if (failure === "sign") throw new Error(`cannot sign ${key}`);
    signed.push({ key, ttl: ttl ?? 0 });
    return { url: `https://private.test/${key}?X-Amz-Signature=temporary` };
  };
  const isStored = objects.isStored.bind(objects);
  const checked: string[] = [];
  objects.isStored = async (key, byteSize) => {
    checked.push(key);
    if (failure === "stat") throw new Error(`cannot reach ${key}`);
    return isStored(key, byteSize);
  };
  const lines: string[] = [];
  const app = await createApiApplication(
    {
      projects,
      media,
      derivedAssets: { listByMediaAsset: async () => rows },
      objects,
      clock: { now: () => NOW },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => ready.id },
      presignTtlSeconds: 900,
      logger: createServiceLogger(
        "api",
        new Writable({
          write(chunk, _encoding, done) {
            lines.push(String(chunk));
            done();
          },
        }),
      ),
    },
    (use) =>
      use((request, _response, next) => {
        const actor = (request as { headers: Record<string, string> }).headers["x-test-actor"];
        if (actor) bindActor(request, userId(actor));
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const get = (project: string, asset: MediaAsset, actor?: string, query = "?speechAudio=true") =>
    fetch(
      `${base}/projects/${project}/media/${asset.id}/preview${query}`,
      actor ? { headers: { "x-test-actor": actor } } : {},
    );
  const body = async (response: Response) => (await response.json()) as MediaPreviewResponseDto;
  const speechKeys = () => signed.filter(({ key }) => key.includes("/extracted-audio/"));
  try {
    assert.equal((await get(PROJECT, ready)).status, 401);
    assert.equal((await get(PROJECT, ready, STRANGER)).status, 404);
    assert.equal((await get(PROJECT, other, OWNER)).status, 404);
    assert.equal((await get(OTHER, ready, STRANGER)).status, 404);
    for (const query of [
      "?speechAudio=false",
      "?speechAudio=",
      "?speechAudio=true&speechAudio=true",
      `?speechAudio=${encodeURIComponent(current.artifact!.storageKey)}`,
    ])
      assert.equal((await get(PROJECT, ready, OWNER, query)).status, 400, query);
    assert.deepEqual([signed, checked], [[], []], "nothing is looked up before authorization");

    const plain = await body(await get(PROJECT, ready, OWNER, ""));
    assert.equal("speechAudio" in plain, false);
    assert.equal(plain.proxy.available, true);
    assert.deepEqual([speechKeys(), checked], [[], []]);

    for (const actor of [OWNER, VIEWER]) {
      const response = await get(PROJECT, ready, actor);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const answer = await body(response);
      const key = current.artifact!.storageKey;
      assert.deepEqual(answer.speechAudio, {
        available: true,
        url: `https://private.test/${key}?X-Amz-Signature=temporary`,
      });
      assert.equal(answer.expiresInSeconds, 900);
      assert.doesNotMatch(JSON.stringify(answer), /storageKey|sha256|internal|\/private\//i);
      assert.deepEqual(speechKeys().at(-1), { key, ttl: 900 });
    }
    assert.ok(speechKeys().every(({ key }) => key === current.artifact!.storageKey));

    const before = speechKeys().length;
    const unavailable = { available: false, url: null };
    // No derivative of its own, although the repository answers with those of another asset.
    for (const asset of [silent, rejected])
      assert.deepEqual((await body(await get(PROJECT, asset, OWNER))).speechAudio, unavailable);
    // The newest row lost its object, or the object has another size.
    objects.objects.delete(current.artifact!.storageKey);
    assert.deepEqual((await body(await get(PROJECT, ready, OWNER))).speechAudio, unavailable);
    await objects.put(current.artifact!.storageKey, new Uint8Array(3), "audio/wav", "");
    assert.deepEqual((await body(await get(PROJECT, ready, OWNER))).speechAudio, unavailable);
    rows = rows.filter((row) => row.artifact!.metadata["variant"] === "mix");
    assert.deepEqual((await body(await get(PROJECT, ready, OWNER))).speechAudio, unavailable);
    assert.equal(speechKeys().length, before);

    rows = [older];
    for (const kind of ["stat", "sign"] as const) {
      failure = kind;
      const response = await get(PROJECT, ready, OWNER);
      assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /extracted-audio|cannot|private\.test/);
    }
    assert.ok(lines.length > 0, "the log is captured");
    assert.doesNotMatch(lines.join("\n"), /X-Amz|private\.test|extracted-audio/);
  } finally {
    await app.close();
  }
});

test("sprite contract validates geometry, sample bounds, safe integer timestamps and single sample", () => {
  assert.deepEqual(
    spriteLayout({ ...layout, columns: 1, rows: 1, timestampsUs: [5] }, 10n)?.timestampsUs,
    ["5"],
  );
  for (const change of [
    { tileWidth: 0 },
    { columns: 6 },
    { rows: 1 },
    { timestampsUs: [1, 1] },
    { timestampsUs: [-1] },
    { timestampsUs: [Number.MAX_SAFE_INTEGER + 1] },
    { timestampsUs: [65_000_000] },
    { timestampsUs: [] },
  ])
    assert.equal(spriteLayout({ ...layout, ...change }, 65_000_000n), null);
});
