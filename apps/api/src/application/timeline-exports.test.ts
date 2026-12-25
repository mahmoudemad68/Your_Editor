import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Project,
  instant,
  projectId,
  userId,
  type JobStatus,
  type IObjectStorage,
} from "@editagent/domain";
import {
  ContactSheetsConflict,
  type ContactSheetsConflictCode,
  publicFailureReason,
  TimelineExports,
  type TimelineRenderJobs,
} from "./timeline-exports.js";
import { TimelineConflict, TimelineEditor } from "./timeline-editor.js";
import { InMemoryProjectRepository } from "./in-memory-project-repository.js";
import { InMemoryMediaAssetRepository } from "./in-memory-media-repository.js";
import { GetMediaDetails } from "./media-details.js";
import { MemoryObjectStorage } from "./memory-object-storage.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import { contactSheetKeys, type ContactSheetManifestV1 } from "@editagent/schemas";

const id = (n: number) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1)),
  VIEWER = userId(id(2)),
  STRANGER = userId(id(3)),
  PROJECT = projectId(id(4));
async function fixture(status: JobStatus = "Completed") {
  const projects = new InMemoryProjectRepository();
  await projects.save(
    Project.create(PROJECT, "Export", OWNER, instant(1n)).grantMembership(
      OWNER,
      VIEWER,
      "viewer",
      instant(2n),
    ),
    null,
  );
  const editor = new TimelineEditor(
    projects,
    new GetMediaDetails(projects, new InMemoryMediaAssetRepository()),
    {
      async load() {
        throw new Error("Not loaded in download tests");
      },
      async save() {
        throw new Error("Not mutated in download tests");
      },
    },
    {
      async propose() {
        throw new Error("Not proposed in download tests");
      },
    },
    { now: () => instant(3n) },
    () => id(5),
  );
  let signs = 0,
    cancelled = 0;
  const jobs: TimelineRenderJobs = {
    async enqueue() {
      throw new Error("Not enqueued in download tests");
    },
    async read(project, job) {
      return project === PROJECT && job === id(6)
        ? {
            job: {
              jobId: id(6),
              status,
              attempt: 1,
              updatedAt: "3",
              profile: "final" as const,
              stateSha256: "c".repeat(64),
              failureReason:
                status === "Failed" ? ("render_output_streams_invalid" as const) : null,
            },
            outputKey: status === "Completed" ? "server-owned-key" : null,
          }
        : null;
    },
    async cancel() {
      cancelled++;
    },
  };
  const objects: IObjectStorage = new MemoryObjectStorage();
  objects.presignGet = async (key, ttl) => {
    assert.equal(key, "server-owned-key");
    assert.equal(ttl, 60);
    signs++;
    return { url: "https://storage.test/preview" };
  };
  let afterSign = async () => {};
  const exports = new TimelineExports(projects, editor, jobs, objects, async (key, ttl) => {
    assert.equal(key, "server-owned-key");
    assert.equal(ttl, 60);
    signs++;
    await afterSign();
    return { url: "https://storage.test/download" };
  });
  return {
    exports,
    projects,
    editor,
    jobs,
    signs: () => signs,
    cancelled: () => cancelled,
    afterSign: (callback: () => Promise<void>) => {
      afterSign = callback;
    },
  };
}
test("only an authorized member can sign a completed export; internal keys stay private", async () => {
  const f = await fixture();
  const data = await f.exports.download(VIEWER, PROJECT, id(6));
  assert.deepEqual(data, {
    previewUrl: "https://storage.test/preview",
    downloadUrl: "https://storage.test/download",
    expiresInSeconds: 60,
  });
  assert.equal(f.signs(), 2);
  assert.equal("outputKey" in (await f.exports.read(OWNER, PROJECT, id(6))), false);
  await assert.rejects(f.exports.download(STRANGER, PROJECT, id(6)), ProjectNotFoundError);
  await assert.rejects(f.exports.download(OWNER, PROJECT, id(7)), ProjectNotFoundError);
  assert.equal(f.signs(), 2);
});
test("incomplete and cancelled renders cannot produce export links", async () => {
  for (const status of ["Queued", "Running", "Retrying", "Failed", "Cancelled"] as const) {
    const f = await fixture(status);
    await assert.rejects(f.exports.download(OWNER, PROJECT, id(6)), TimelineConflict);
    assert.equal(f.signs(), 0);
  }
});
test("membership revocation during signing prevents the links from being returned", async () => {
  const f = await fixture();
  f.afterSign(async () => {
    const loaded = (await f.projects.findById(PROJECT))!;
    await f.projects.save(
      loaded.project.revokeMembership(OWNER, VIEWER, instant(4n)),
      loaded.revision,
    );
  });
  await assert.rejects(f.exports.download(VIEWER, PROJECT, id(6)), ProjectNotFoundError);
});
test("viewers cannot cancel and unrelated render identities are not discoverable", async () => {
  const f = await fixture("Running");
  await assert.rejects(f.exports.cancel(VIEWER, PROJECT, id(6)), ProjectForbiddenError);
  await assert.rejects(f.exports.cancel(OWNER, PROJECT, id(7)), ProjectNotFoundError);
  assert.equal(f.cancelled(), 0);
  await f.exports.cancel(OWNER, PROJECT, id(6));
  assert.equal(f.cancelled(), 1);
});

test("validation receipts require current membership, matching job, completion and a closed public schema", async () => {
  const f = await fixture(),
    read = f.jobs.read.bind(f.jobs);
  const proof = {
    schemaVersion: "1.0.0",
    jobId: id(6),
    artifactSha256: "a".repeat(64),
    inputSha256: "b".repeat(64),
    timelineSha256: "c".repeat(64),
    renderVersion: "d".repeat(64),
    durationUs: "2000000",
    videoFrames: 50,
    audioPresent: true,
    videoCodec: "h264",
    audioCodec: "aac",
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    validation: "render_worker_ffprobe_v1",
  };
  let validation: unknown = proof;
  f.jobs.read = async (project, job) => {
    const row = await read(project, job);
    return row ? { ...row, validation } : null;
  };
  assert.deepEqual(await f.exports.validation(VIEWER, PROJECT, id(6)), proof);
  await assert.rejects(f.exports.validation(STRANGER, PROJECT, id(6)), ProjectNotFoundError);
  for (const bad of [
    null,
    { ...proof, jobId: id(7) },
    { ...proof, privateStorageKey: "private" },
  ]) {
    validation = bad;
    await assert.rejects(f.exports.validation(OWNER, PROJECT, id(6)), TimelineConflict);
  }
  f.jobs.read = async (project, job) => {
    const row = await read(project, job),
      loaded = (await f.projects.findById(PROJECT))!;
    await f.projects.save(
      loaded.project.revokeMembership(OWNER, VIEWER, instant(4n)),
      loaded.revision,
    );
    return row ? { ...row, validation: proof } : null;
  };
  await assert.rejects(f.exports.validation(VIEWER, PROJECT, id(6)), ProjectNotFoundError);
  assert.equal(f.signs(), 0);
});

test("contact sheets follow the download rules and expose links instead of storage identities", async () => {
  const f = await fixture(),
    renderKey = `renders/${"a".repeat(64)}/${PROJECT}/${id(6)}.mp4`,
    keys = contactSheetKeys(renderKey),
    storage = new MemoryObjectStorage(),
    signed: string[] = [];
  let status: JobStatus = "Completed",
    afterSign = async () => {};
  storage.presignGet = async (key: string, ttl?: number) => {
    assert.equal(ttl, 60);
    const n = signed.push(key);
    await afterSign();
    return { url: `https://storage.test/${n}` };
  };
  const exports = new TimelineExports(
    f.projects,
    f.editor,
    {
      ...f.jobs,
      async read(project, job) {
        const row = await f.jobs.read(project, job);
        return row
          ? {
              job: { ...row.job, status },
              outputKey: status === "Completed" ? renderKey : null,
            }
          : null;
      },
    },
    storage,
    async () => {
      throw new Error("Not a download");
    },
  );
  const frames: ContactSheetManifestV1["sheets"][number]["frames"] = [
    {
      frame: 29,
      timeUs: "966667",
      column: 0,
      row: 0,
      reasons: [{ kind: "cut", cut: 1, side: "before", cutUs: "1000000" }],
    },
  ];
  const { sheets, ...shared }: ContactSheetManifestV1 = {
    schemaVersion: "1.0.0",
    jobId: id(6),
    renderSha256: "b".repeat(64),
    totalFrames: 60,
    intervalUs: "5000000",
    cutPoints: 1,
    omittedCutPoints: 0,
    omittedComponents: 0,
    cell: { width: 320, pictureHeight: 180, labelHeight: 36 },
    sheets: [1, 2].map(() => ({
      width: 1280,
      height: 216,
      frames,
      sha256: "c".repeat(64),
      byteSize: 10,
    })),
  };
  const store = (value: unknown) =>
    storage.put(keys.manifest, Buffer.from(JSON.stringify(value)), "application/json", "");
  const read = (actor = OWNER, job = id(6)) => exports.contactSheets(actor, PROJECT, job);

  const refused = (code: ContactSheetsConflictCode) =>
    assert.rejects(read(), (e) => e instanceof ContactSheetsConflict && e.code === code);
  // A render without sheets, for example one that was made before they existed.
  await refused("contact_sheets_unavailable");
  await store({ ...shared, sheets });
  assert.deepEqual(await read(VIEWER), {
    ...shared,
    expiresInSeconds: 60,
    sheets: [1, 2].map((n) => ({
      url: `https://storage.test/${n}`,
      width: 1280,
      height: 216,
      frames,
    })),
  });
  assert.deepEqual(signed, [keys.sheet(0), keys.sheet(1)]);

  await assert.rejects(read(STRANGER), ProjectNotFoundError);
  await assert.rejects(read(OWNER, id(7)), ProjectNotFoundError);
  for (status of ["Queued", "Running", "Retrying", "Failed", "Cancelled"] as const)
    await refused("export_not_completed");
  status = "Completed";
  await store({ ...shared, jobId: id(7), sheets });
  await refused("contact_sheets_unavailable");
  await store({ ...shared, sheets, storageKey: "private" });
  await assert.rejects(read());
  assert.equal(signed.length, 2);

  await store({ ...shared, sheets });
  afterSign = async () => {
    afterSign = async () => {};
    const loaded = (await f.projects.findById(PROJECT))!;
    await f.projects.save(
      loaded.project.revokeMembership(OWNER, VIEWER, instant(4n)),
      loaded.revision,
    );
  };
  await assert.rejects(read(VIEWER), ProjectNotFoundError);
});

test("only closed output codes become a public failure reason", () => {
  assert.equal(
    publicFailureReason("Failed", "render_output_resolution_invalid"),
    "render_output_resolution_invalid",
  );
  for (const internal of ["connect ECONNREFUSED postgres:5432", null])
    assert.equal(publicFailureReason("Failed", internal), "render_failed");
  for (const status of ["Queued", "Running", "Retrying", "Completed", "Cancelled"] as const)
    assert.equal(publicFailureReason(status, "render_output_streams_invalid"), null);
});
