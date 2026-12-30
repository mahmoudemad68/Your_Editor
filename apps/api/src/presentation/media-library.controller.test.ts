import "reflect-metadata";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { get as httpGet, type IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
import type { GetMediaDetails } from "../application/media-details.js";
import {
  type DerivedAssetReader,
  MediaLibrary,
  type OpenRequest,
  SpeechAbandoned,
  spriteLayout,
} from "../application/media-library.js";
import { SPEECH_LIMITS, SpeechBudget, SpeechLimited } from "../application/speech-budget.js";
import { createApiApplication } from "../create-api-application.js";
import type { MediaLibraryResponseDto, MediaPreviewResponseDto } from "./media-library.dto.js";
import { ffmpegWav } from "../speech-wav-test-fixture.js";
import { bindActor } from "./actor.js";
import { MediaController, SPEECH_REPLY_TIMEOUT_MS } from "./media.controller.js";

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

const PROOF = {
  version: 1,
  derivation: "us128-v1",
  originUs: "500000",
  endUs: "64500000",
} as const;
/** The same asset after an inspection that measured its picture. */
function proven(asset: MediaAsset, change: Record<string, unknown> = {}) {
  const streams = asset.streams!.map((stream) => ({
    ...stream,
    pictureTiming: { ...PROOF, sourceSha256: asset.contentSha256, ...change },
  }));
  return MediaAsset.restore({ ...asset.toSnapshot(), streams: streams as never });
}
/** The settings of a derivative that the proof is about. */
const presetOf = (asset: MediaAsset, change: Record<string, unknown> = {}) => ({
  version: "us128-v1",
  sourceSha256: asset.contentSha256,
  sourceDurationUs: String(asset.duration),
  ...change,
});
function speechRow(
  of: MediaAsset,
  n: number,
  variant: "asr" | "mix",
  at: bigint,
  parameters: Record<string, unknown> = presetOf(of),
  project = of.projectId,
  byteSize = 114 + 65 * 32_000,
) {
  const signature = n.toString(16).padStart(64, "0");
  return new DerivedAsset(id(n), of.id, "extracted-audio", at, at, {
    projectId: project,
    storageKey: `projects/${project}/derived/${of.id}/extracted-audio/${signature}/${variant}.wav`,
    parameterSignature: signature,
    mimeType: "audio/wav",
    byteSize: String(byteSize),
    sha256: "ef".repeat(32),
    metadata: { variant, parameters, internal: "/private/worker/path" },
  });
}

async function speechApi(assets: readonly MediaAsset[], clock = { now: () => NOW }) {
  const projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository();
  await projects.save(
    Project.create(PROJECT, "Speech", OWNER, NOW).grantMembership(OWNER, VIEWER, "viewer", NOW),
    null,
  );
  await projects.save(Project.create(OTHER, "Other", STRANGER, NOW), null);
  for (const asset of assets) await media.save(asset);
  const objects = new MemoryObjectStorage();
  const state = {
    rows: [] as DerivedAsset[],
    failure: null as "stat" | "sign" | "read" | null,
    signed: [] as string[],
    checked: [] as string[],
    read: [] as string[],
    lines: [] as string[],
    /** Reads wait for this before they answer. */
    slow: null as Promise<void> | null,
    aborted: 0,
  };
  objects.presignGet = async (key: string) => {
    if (state.failure === "sign") throw new Error(`cannot sign ${key}`);
    state.signed.push(key);
    return { url: `https://private.test/${key}?X-Amz-Signature=temporary` };
  };
  const isStored = objects.isStored.bind(objects);
  objects.isStored = async (key, byteSize) => {
    state.checked.push(key);
    if (state.failure === "stat") throw new Error(`cannot reach ${key}`);
    return isStored(key, byteSize);
  };
  const readRange = objects.readRange.bind(objects);
  objects.readRange = async (range, signal) => {
    state.read.push(`${range.key} ${range.start}-${range.end}`);
    if (state.failure === "read") throw new Error(`cannot read ${range.key}`);
    if (state.slow)
      await new Promise<void>((resolve, reject) => {
        void state.slow!.then(resolve);
        signal.addEventListener("abort", () => {
          state.aborted++;
          reject(new Error("aborted"));
        });
      });
    return readRange(range, signal);
  };
  const app = await createApiApplication(
    {
      projects,
      media,
      derivedAssets: { listByMediaAsset: async () => state.rows },
      objects,
      clock,
      ids: { next: () => PROJECT },
      mediaIds: { next: () => assets[0]!.id },
      presignTtlSeconds: 900,
      logger: createServiceLogger(
        "api",
        new Writable({
          write(chunk, _encoding, done) {
            state.lines.push(String(chunk));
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
  return {
    state,
    objects,
    base,
    close: () => app.close(),
    get: (
      project: string,
      asset: MediaAsset,
      resource: string,
      actor?: string,
      signal?: AbortSignal,
    ) =>
      fetch(`${base}/projects/${project}/media/${asset.id}/${resource}`, {
        ...(actor ? { headers: { "x-test-actor": actor } } : {}),
        ...(signal ? { signal } : {}),
      }),
  };
}

test("a caller learns on request only whether a source can be heard, and gets no link to it", async () => {
  const ready = proven(validated(source(40))),
    silent = validated(source(41)),
    other = validated(source(42, OTHER)),
    rejected = source(43).recordValidation("cd".repeat(32), "invalid_signature", NOW);
  const { state, objects, get, close } = await speechApi([ready, silent, other, rejected]);
  const older = speechRow(ready, 200, "asr", 101n),
    current = speechRow(ready, 201, "asr", 102n);
  state.rows = [
    derivative(ready, 100, "proxy", 101n, presetOf(ready)),
    older,
    current,
    speechRow(ready, 202, "mix", 103n),
    speechRow(ready, 203, "asr", 104n, { sourceSha256: "ab".repeat(32) }),
    speechRow(ready, 204, "asr", 105n, { sourceSha256: null }),
    speechRow(ready, 205, "asr", 106n, presetOf(ready), OTHER),
    speechRow(other, 206, "asr", 107n),
  ];
  for (const row of state.rows)
    await objects.put(row.artifact!.storageKey, ffmpegWav(65 * 16_000), row.artifact!.mimeType, "");
  const preview = (
    project: string,
    asset: MediaAsset,
    actor?: string,
    query = "?speechAudio=true",
  ) => get(project, asset, `preview${query}`, actor);
  const body = async (response: Response) => (await response.json()) as MediaPreviewResponseDto;
  const key = current.artifact!.storageKey;
  try {
    assert.equal((await preview(PROJECT, ready)).status, 401);
    assert.equal((await preview(PROJECT, ready, STRANGER)).status, 404);
    assert.equal((await preview(PROJECT, other, OWNER)).status, 404);
    assert.equal((await preview(OTHER, ready, STRANGER)).status, 404);
    for (const query of [
      "?speechAudio=false",
      "?speechAudio=",
      "?speechAudio=true&speechAudio=true",
      `?speechAudio=${encodeURIComponent(key)}`,
    ])
      assert.equal((await preview(PROJECT, ready, OWNER, query)).status, 400, query);
    assert.deepEqual([state.signed, state.checked], [[], []], "nothing before authorization");

    const plain = await body(await preview(PROJECT, ready, OWNER, ""));
    assert.equal("speechAudio" in plain, false);
    assert.equal(plain.proxy.available, true);
    assert.deepEqual(state.checked, []);

    for (const actor of [OWNER, VIEWER]) {
      const response = await preview(PROJECT, ready, actor);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const answer = await body(response);
      assert.deepEqual(answer.speechAudio, {
        available: true,
        picture: { originUs: "500000", endUs: "64500000" },
      });
      assert.equal(answer.expiresInSeconds, 900);
      assert.doesNotMatch(
        JSON.stringify(answer),
        /storageKey|sha256|internal|\/private\/|extracted-audio|derivation/i,
      );
      assert.equal(state.checked.at(-1), key);
    }

    const unavailable = { available: false, picture: null };
    // No derivative of its own, although the repository answers with those of another asset.
    for (const asset of [silent, rejected])
      assert.deepEqual((await body(await preview(PROJECT, asset, OWNER))).speechAudio, unavailable);
    // The newest row lost its object, or the object has another size.
    objects.objects.delete(key);
    assert.equal((await body(await preview(PROJECT, ready, OWNER))).speechAudio?.available, false);
    await objects.put(key, new Uint8Array(3), "audio/wav", "");
    assert.equal((await body(await preview(PROJECT, ready, OWNER))).speechAudio?.available, false);
    state.rows = state.rows.filter((row) => row.artifact!.metadata["variant"] === "mix");
    assert.deepEqual((await body(await preview(PROJECT, ready, OWNER))).speechAudio, unavailable);

    state.rows = [older];
    state.failure = "stat";
    const response = await preview(PROJECT, ready, OWNER);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /extracted-audio|cannot|private\.test/);
    assert.ok(state.signed.every((signedKey) => !signedKey.includes("/extracted-audio/")));
    assert.ok(state.lines.length > 0, "the log is captured");
    assert.doesNotMatch(state.lines.join("\n"), /X-Amz|private\.test|extracted-audio/);
  } finally {
    await close();
  }
});

test("the picture's timing is told only for files that the proof is about", async () => {
  const ready = proven(validated(source(50)));
  const unproven = [
    validated(source(51)),
    proven(validated(source(52)), { sourceSha256: "ab".repeat(32) }),
    proven(validated(source(53)), { version: 2 }),
    proven(validated(source(54)), { derivation: "us128-v2" }),
  ];
  const { state, objects, get, close } = await speechApi([ready, ...unproven]);
  const timing = async (
    proxy: Record<string, unknown>,
    asr: Record<string, unknown>,
    asset = ready,
  ) => {
    state.rows = [
      derivative(asset, 100, "proxy", 101n, presetOf(asset, proxy)),
      speechRow(asset, 200, "asr", 101n, presetOf(asset, asr)),
    ];
    for (const row of state.rows)
      await objects.put(row.artifact!.storageKey, ffmpegWav(65 * 16_000), "audio/wav", "");
    const response = await get(PROJECT, asset, "preview?speechAudio=true", OWNER);
    return ((await response.json()) as MediaPreviewResponseDto).speechAudio;
  };
  const picture = { originUs: "500000", endUs: "64500000" };
  try {
    assert.deepEqual(await timing({}, {}), { available: true, picture });
    // The speech is there, but nothing says how the picture lies next to it.
    for (const proxy of [
      { version: "us128-v0" },
      { version: undefined },
      { sourceSha256: "ab".repeat(32) },
      { sourceDurationUs: "64999999" },
    ])
      assert.deepEqual(await timing(proxy, {}), { available: true, picture: null });
    // The speech without a proxy.
    await timing({}, {});
    state.rows = state.rows.slice(1);
    const alone = await get(PROJECT, ready, "preview?speechAudio=true", OWNER);
    assert.equal(((await alone.json()) as MediaPreviewResponseDto).speechAudio?.picture, null);
    // Historical, stale and unknown proof. The derivatives are the same.
    for (const asset of unproven)
      assert.deepEqual(await timing({}, {}, asset), { available: true, picture: null });
  } finally {
    await close();
  }
});

test("a speech range holds exactly its samples, for members of the Project", async () => {
  const ready = proven(validated(source(60))),
    silent = validated(source(61)),
    other = validated(source(62, OTHER)),
    rejected = source(63).recordValidation("cd".repeat(32), "invalid_signature", NOW);
  const { state, objects, get, close } = await speechApi([ready, silent, other, rejected]);
  const row = speechRow(ready, 200, "asr", 101n),
    key = row.artifact!.storageKey;
  state.rows = [
    row,
    speechRow(ready, 203, "asr", 104n, { sourceSha256: "ab".repeat(32) }),
    speechRow(ready, 205, "asr", 106n, presetOf(ready), OTHER),
    speechRow(other, 206, "asr", 107n),
  ];
  for (const { artifact } of state.rows)
    await objects.put(artifact!.storageKey, ffmpegWav(65 * 16_000), "audio/wav", "");
  const speech = (
    query: string,
    actor: string | undefined = OWNER,
    asset = ready,
    project = PROJECT,
  ) => get(project, asset, `speech${query}`, actor);
  const range = (startUs: string, endUs: string) => `?startUs=${startUs}&endUs=${endUs}`;
  const whole = range("1000000", "2000000");
  try {
    assert.equal((await get(PROJECT, ready, `speech${whole}`)).status, 401);
    assert.equal((await speech(whole, STRANGER)).status, 404);
    assert.equal((await speech(whole, OWNER, other)).status, 404);
    assert.equal((await speech(whole, STRANGER, ready, OTHER)).status, 404);
    for (const query of [
      "",
      "?startUs=0",
      range("0", "0"),
      range("2000000", "1000000"),
      range("-1", "1000000"),
      range("0", "01000000"),
      range("0", "1000000.5"),
      range("0", "1e6"),
      range("0", " 1000000"),
      range("0", "9".repeat(13)),
      range("0", "300000001"),
      "?startUs=0&startUs=0&endUs=1000000",
      `?startUs=0&endUs=${encodeURIComponent(key)}`,
    ])
      assert.equal((await speech(query)).status, 400, query);
    assert.deepEqual([state.read, state.signed, state.checked], [[], [], []]);
    // Another asset of the Project has none, whatever the repository answers.
    for (const asset of [silent, rejected])
      assert.equal((await speech(whole, OWNER, asset)).status, 404);
    // Past the end of the source.
    assert.equal((await speech(range("64000000", "65000001"))).status, 404);
    assert.deepEqual(state.read, []);

    for (const [startUs, endUs, first, end] of [
      ["1000000", "2000000", 16_000, 32_000],
      ["0", "1", 0, 1],
      // Both bounds round up: a sample belongs to the range when it starts inside it.
      ["62", "63", 1, 2],
      ["1033367", "2002001", 16_534, 32_033],
      ["64999937", "65000000", 1_040_000 - 1, 1_040_000],
    ] as const) {
      state.read.length = 0;
      const response = await speech(range(startUs, endUs), VIEWER);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "audio/wav");
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const wav = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get("content-length"), String(wav.length));
      assert.equal(wav.length, 44 + 2 * (end - first));
      assert.equal(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 16), "RIFFWAVEfmt ");
      assert.equal(wav.readUInt32LE(4), wav.length - 8);
      assert.deepEqual(
        [wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)],
        [1, 1, 16_000, 16],
      );
      assert.equal(wav.readUInt32LE(40), wav.length - 44);
      assert.equal(wav.readInt16LE(44), first % 32_000);
      assert.equal(wav.readInt16LE(wav.length - 2), (end - 1) % 32_000);
      // Two reads: the start of the file, and the samples.
      assert.deepEqual(state.read, [`${key} 0-4096`, `${key} ${114 + 2 * first}-${114 + 2 * end}`]);
    }
    assert.deepEqual(state.signed, []);

    state.failure = "read";
    const failed = await speech(whole);
    assert.equal(failed.status, 502);
    assert.doesNotMatch(await failed.text(), /extracted-audio|cannot/);
    state.failure = null;
    objects.objects.delete(key);
    const missing = await speech(whole);
    assert.equal(missing.status, 404);
    assert.doesNotMatch(await missing.text(), /extracted-audio/);
    // An object that is not what its row says.
    await objects.put(key, ffmpegWav(64 * 16_000), "audio/wav", "");
    assert.equal((await speech(whole)).status, 502);
    assert.doesNotMatch(state.lines.join("\n"), /extracted-audio/);
  } finally {
    await close();
  }
});

test("the preview and the sound accept the same speech files, and read no other", async () => {
  const ready = proven(validated(source(70)));
  const { state, objects, get, close } = await speechApi([ready]);
  const speech = () => get(PROJECT, ready, "speech?startUs=1000000&endUs=2000000", OWNER);
  const available = async () => {
    const response = await get(PROJECT, ready, "preview?speechAudio=true", OWNER);
    return ((await response.json()) as MediaPreviewResponseDto).speechAudio;
  };
  const row = (n: number, change: Record<string, unknown>) =>
    speechRow(ready, n, "asr", BigInt(n), presetOf(ready, change));
  const proxy = derivative(ready, 100, "proxy", 101n, presetOf(ready));
  const put = async (rows: DerivedAsset[]) => {
    state.rows = [proxy, ...rows];
    // Every file is a good one: only its row says what it was made from.
    for (const { artifact } of rows)
      await objects.put(artifact!.storageKey, ffmpegWav(65 * 16_000), "audio/wav", "");
  };
  const historical: Record<string, unknown>[] = [
    { version: "us128-v0" },
    { version: "us128-v2" },
    { version: undefined },
    { version: 1 },
    { sourceDurationUs: "64999999" },
    { sourceDurationUs: 65_000_000 },
    { sourceDurationUs: undefined },
    { sourceSha256: "ab".repeat(32) },
  ];
  try {
    for (const change of historical) {
      await put([row(200, change)]);
      const name = JSON.stringify(change);
      assert.deepEqual(await available(), { available: false, picture: null }, name);
      const response = await speech();
      assert.equal(response.status, 404, name);
      assert.deepEqual(await response.json(), {
        message: "Speech is not available for this range of the media.",
        error: "Not Found",
        statusCode: 404,
      });
    }
    assert.deepEqual([state.read, state.checked], [[], []], "the storage is not asked");
    // Newer rows that cannot be used do not hide the one that can.
    const good = row(201, {});
    await put([good, ...historical.map((change, n) => row(300 + n, change))]);
    assert.equal((await available())?.available, true);
    assert.equal((await speech()).status, 200);
    const key = good.artifact!.storageKey;
    assert.deepEqual(state.checked, [key]);
    assert.ok(state.read.length === 2 && state.read.every((read) => read.startsWith(`${key} `)));
  } finally {
    await close();
  }
});

test("speech requests above the limits wait, and every way out gives the place back", async (t) => {
  let now = 100n;
  const ready = proven(validated(source(80))),
    other = validated(source(81, OTHER));
  const { state, objects, get, close } = await speechApi([ready, other], {
    now: () => instant(now),
  });
  state.rows = [speechRow(ready, 200, "asr", 101n), speechRow(other, 201, "asr", 101n)];
  for (const { artifact } of state.rows)
    await objects.put(artifact!.storageKey, ffmpegWav(65 * 16_000), "audio/wav", "");
  const range = "speech?startUs=1000000&endUs=2000000";
  const ask = (actor: string = OWNER, signal?: AbortSignal, resource = range) =>
    get(PROJECT, ready, resource, actor, signal);
  /** As many requests as one user may have, all of them inside the storage. */
  const fill = async (signal?: AbortSignal) => {
    let open = () => {};
    state.read.length = 0;
    state.slow = new Promise((resolve) => (open = resolve));
    const waiting = Array.from({ length: SPEECH_LIMITS.active }, () => ask(OWNER, signal));
    for (const each of waiting) each.catch(() => undefined);
    while (state.read.length < SPEECH_LIMITS.active) await delay(5);
    return { waiting, open };
  };
  const limited = async (response: Response, seconds: string) => {
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), seconds);
    assert.deepEqual(await response.json(), {
      statusCode: 429,
      message: "Too many speech requests. Try again shortly.",
    });
  };
  /** Polls, because the server hears of a closed connection a little later. */
  const free = async (name: string) => {
    state.slow = null;
    for (let turn = 0; turn < 100; turn++) {
      const answers = await Promise.all(
        Array.from({ length: SPEECH_LIMITS.active }, () => ask(OWNER)),
      );
      await Promise.all(answers.map((answer) => answer.arrayBuffer()));
      now += 60_000n;
      if (answers.every(({ status }) => status === 200)) return;
      await delay(10);
    }
    assert.fail(`${name} keeps its place`);
  };
  try {
    await t.test("an answer", async () => {
      const { waiting, open } = await fill();
      await limited(await ask(), "1");
      assert.equal(state.read.length, SPEECH_LIMITS.active, "the refused one read nothing");
      // Nobody else is held up, and a stranger learns nothing about the limits.
      state.slow = null;
      assert.equal((await ask(VIEWER)).status, 200);
      assert.equal((await ask(STRANGER)).status, 404);
      open();
      for (const each of waiting) assert.equal((await each).status, 200);
      await free("an answer");
    });
    await t.test("a listener who is gone", async () => {
      const gone = new AbortController();
      const { waiting } = await fill(gone.signal);
      state.aborted = 0;
      gone.abort();
      assert.ok((await Promise.allSettled(waiting)).every(({ status }) => status === "rejected"));
      await free("a listener who is gone");
      assert.equal(state.aborted, SPEECH_LIMITS.active, "the reads ended too");
    });
    await t.test("a refusal and a storage failure", async () => {
      for (let turn = 0; turn < 2 * SPEECH_LIMITS.active; turn++) {
        assert.equal(
          (await ask(OWNER, undefined, "speech?startUs=64000000&endUs=65000001")).status,
          404,
        );
        state.failure = "read";
        assert.equal((await ask()).status, 502);
        state.failure = null;
      }
      await free("a failure");
    });
    await t.test("a minute has a number of requests, before any of them reads", async () => {
      now += 60_000n;
      for (let n = 0; n < SPEECH_LIMITS.perMinute; n++) {
        const response = await ask();
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      }
      state.read.length = 0;
      await limited(await ask(), "60");
      assert.deepEqual(state.read, []);
      now += 60_000n;
      assert.equal((await ask()).status, 200);
    });
  } finally {
    await close();
  }
});

/** What the controller uses of a response. */
class Reply extends EventEmitter {
  destroyed = false;
  destroy() {
    this.destroyed = true;
    this.emit("close");
  }
}

test("a caller that never takes the answer is cut off, and one that is gone is not waited for", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals: AbortSignal[] = [];
  const library = {
    async speech(...[, , , , { signal }]: Parameters<MediaLibrary["speech"]>) {
      signals.push(signal);
      return new Uint8Array(46);
    },
  } as unknown as MediaLibrary;
  const controller = new MediaController({} as GetMediaDetails, library);
  const request = {};
  bindActor(request, OWNER);
  const ask = (reply: Reply) => controller.speech(PROJECT, id(90), request, reply, "0", "1000");
  const stuck = new Reply();
  await ask(stuck);
  t.mock.timers.tick(SPEECH_REPLY_TIMEOUT_MS - 1);
  assert.deepEqual([stuck.destroyed, signals[0]!.aborted], [false, false]);
  t.mock.timers.tick(1);
  assert.deepEqual([stuck.destroyed, signals[0]!.aborted], [true, true]);

  const served = new Reply();
  await ask(served);
  served.emit("finish");
  assert.equal(signals[1]!.aborted, true);
  assert.deepEqual([served.listenerCount("finish"), served.listenerCount("close")], [0, 0]);
  served.emit("close");
  t.mock.timers.tick(SPEECH_REPLY_TIMEOUT_MS);
  assert.equal(served.destroyed, false, "the timer went with the answer");

  // The connection closed while the caller was being identified: its event is over.
  const gone = new Reply();
  gone.destroy();
  await assert.rejects(ask(gone), SpeechAbandoned);
  assert.equal(signals[2]!.aborted, true);

  // A reply that is destroyed without telling anybody.
  const silent = new Reply();
  silent.destroy = () => (silent.destroyed = true);
  await ask(silent);
  t.mock.timers.tick(SPEECH_REPLY_TIMEOUT_MS);
  assert.deepEqual([silent.destroyed, signals[3]!.aborted], [true, true]);
});

/** The real controller, library and budget over lookups that settle when the test says so. */
async function pendingLookups(users: readonly ReturnType<typeof userId>[]) {
  const asset = validated(source(80)),
    projects = new InMemoryProjectRepository(),
    media = new InMemoryMediaAssetRepository(),
    objects = new MemoryObjectStorage();
  let project = Project.create(PROJECT, "Speech", OWNER, NOW);
  for (const user of users)
    if (user !== OWNER) project = project.grantMembership(OWNER, user, "viewer", NOW);
  await projects.save(project, null);
  await media.save(asset);
  const row = speechRow(asset, 200, "asr", 101n);
  await objects.put(row.artifact!.storageKey, ffmpegWav(65 * 16_000), "audio/wav", "");
  let reads = 0;
  const readRange = objects.readRange.bind(objects);
  objects.readRange = (...read) => (reads++, readRange(...read));
  const lookups: {
    request: OpenRequest;
    resolve: (rows: readonly DerivedAsset[]) => void;
    reject: (error: Error) => void;
  }[] = [];
  const reader: DerivedAssetReader = {
    listByMediaAsset: (_id, request) =>
      new Promise((resolve, reject) => lookups.push({ request: request!, resolve, reject })),
  };
  const budget = new SpeechBudget({ now: () => NOW });
  const controller = new MediaController(
    {} as GetMediaDetails,
    new MediaLibrary(projects, media, reader, objects, 900, budget),
  );
  /** Asks, and returns once the request waits for its lookup or is over. */
  const ask = async (user: ReturnType<typeof userId>) => {
    const request = {},
      reply = new Reply(),
      before = lookups.length;
    bindActor(request, user);
    let over = false;
    const answer = controller
      .speech(PROJECT, asset.id, request, reply, "0", "1000")
      .finally(() => (over = true));
    answer.catch(() => undefined);
    while (!over && lookups.length === before) await new Promise(setImmediate);
    return { reply, answer };
  };
  return { row, budget, lookups, ask, reads: () => reads };
}
const settled = (requests: readonly { answer: Promise<unknown> }[]) =>
  Promise.all(
    requests.map(({ answer }) =>
      answer.then(
        () => "answered",
        (error: unknown) => (error as Error).name,
      ),
    ),
  );

for (const [name, users] of [
  ["one user", Array<typeof OWNER>(SPEECH_LIMITS.active).fill(OWNER)],
  [
    "everybody",
    Array.from({ length: SPEECH_LIMITS.shared }, (_, n) => (n === 0 ? OWNER : userId(id(300 + n)))),
  ],
] as const)
  for (const way of ["the deadline", "a disconnect"] as const)
    test(`${way} gives back the places of ${name} while the lookups still run`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const unhandled: unknown[] = [];
      const note = (error: unknown) => unhandled.push(error);
      process.on("unhandledRejection", note);
      t.after(() => process.off("unhandledRejection", note));
      const { row, budget, lookups, ask, reads } = await pendingLookups(users);
      const first = [];
      for (const user of users) first.push(await ask(user));
      assert.equal(lookups.length, users.length);
      assert.ok(lookups.every(({ request }) => request.endsAt > performance.now()));

      const refused = await ask(OWNER);
      await assert.rejects(refused.answer, SpeechLimited);
      assert.equal(lookups.length, users.length, "refused before anything is looked up");
      refused.reply.emit("finish");

      if (way === "the deadline") {
        t.mock.timers.tick(SPEECH_REPLY_TIMEOUT_MS - 1);
        assert.ok(first.every(({ reply }) => !reply.destroyed));
        assert.throws(() => budget.enter(OWNER), SpeechLimited);
        t.mock.timers.tick(1);
      } else for (const { reply } of first) reply.destroy();
      // At once: no lookup has settled, and nothing asynchronous has run.
      const signals = lookups.map(({ request }) => request.signal);
      assert.ok(first.every(({ reply }) => reply.destroyed) && signals.every((s) => s.aborted));
      const again = users.map((user) => budget.enter(user));
      assert.throws(() => budget.enter(OWNER), SpeechLimited);
      assert.deepEqual(
        await settled(first),
        users.map(() => "SpeechAbandoned"),
        "nobody waits for the lookups either",
      );

      // What the lookups say now changes nothing.
      for (const [n, lookup] of lookups.entries())
        if (n % 2) lookup.reject(new Error("the connection was lost"));
        else lookup.resolve([row]);
      for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate);
      assert.equal(reads(), 0);
      assert.throws(() => budget.enter(OWNER), SpeechLimited, "no place is given back twice");
      for (const leave of again) leave();
      assert.deepEqual(unhandled, []);

      // The next request is served, and holds its place until its answer is delivered.
      const served = await ask(OWNER);
      lookups.at(-1)!.resolve([row]);
      assert.deepEqual(await settled([served]), ["answered"]);
      assert.equal(reads(), 2);
      const others = Array.from({ length: SPEECH_LIMITS.active - 1 }, () => budget.enter(OWNER));
      assert.throws(() => budget.enter(OWNER), SpeechLimited);
      served.reply.emit("finish");
      budget.enter(OWNER)();
      for (const leave of others) leave();
    });

test("a request that closes between two reads, or whose timer is late, reads no more", async (t) => {
  const { row, lookups, ask, reads } = await pendingLookups([OWNER]);
  // The time is over, but nothing has run yet that could say so.
  const late = await ask(OWNER);
  t.mock.method(performance, "now", () => lookups[0]!.request.endsAt);
  lookups[0]!.resolve([row]);
  assert.deepEqual(await settled([late]), ["SpeechAbandoned"]);
  assert.equal(reads(), 0);
  late.reply.destroy();
  t.mock.restoreAll();
  // The header is read, and then the caller leaves.
  const left = await ask(OWNER);
  lookups[1]!.resolve([row]);
  while (reads() === 0) await Promise.resolve();
  left.reply.destroy();
  assert.deepEqual(await settled([left]), ["SpeechAbandoned"]);
  await new Promise(setImmediate);
  assert.equal(reads(), 1);
});

test("an answer that is taken slowly keeps its place until the caller has it or leaves", async () => {
  const long = MediaAsset.restore({
    ...validated(source(80)).toSnapshot(),
    duration: "300000000",
  });
  const { state, objects, base, close } = await speechApi([long]);
  const row = speechRow(long, 200, "asr", 101n, presetOf(long), PROJECT, 114 + 300 * 32_000);
  state.rows = [row];
  await objects.put(row.artifact!.storageKey, ffmpegWav(300 * 16_000), "audio/wav", "");
  const whole = "speech?startUs=0&endUs=300000000";
  /** The headers arrive, and the 9.6 MB after them stay where they are until they are read. */
  const ask = () =>
    new Promise<IncomingMessage>((resolve, reject) => {
      httpGet(
        `${base}/projects/${PROJECT}/media/${long.id}/${whole}`,
        { agent: false, headers: { "x-test-actor": OWNER } },
        resolve,
      ).on("error", reject);
    });
  const read = async (answer: IncomingMessage) => {
    let bytes = 0;
    for await (const chunk of answer) bytes += (chunk as Buffer).length;
    return bytes;
  };
  const status = async () => {
    const answer = await ask();
    await read(answer);
    return answer.statusCode;
  };
  try {
    const open = await Promise.all(Array.from({ length: SPEECH_LIMITS.active }, ask));
    for (const { statusCode } of open) assert.equal(statusCode, 200);
    await delay(50);
    assert.equal(await status(), 429);
    assert.equal(await read(open[0]!), 44 + 300 * 32_000);
    const next = await ask();
    assert.equal(next.statusCode, 200, "one was read to its end");
    assert.equal(await status(), 429);
    for (const answer of [...open, next]) answer.destroy();
    let last;
    for (let turn = 0; turn < 100 && last !== 200; turn++) {
      await delay(10);
      last = await status();
    }
    assert.equal(last, 200, "the others left");
    assert.doesNotMatch(state.lines.join("\n"), /request\.failed/, "leaving is not a failure");
  } finally {
    await close();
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
