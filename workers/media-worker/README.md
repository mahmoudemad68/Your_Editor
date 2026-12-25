# Media worker

The US-129 consumer reserves jobs from `MEDIA_INSPECT_QUEUE` (default `media`), records the durable job lifecycle/correlation ID, and uses the existing child-process supervisor. `media.inspect` runs the durable US-127 sandboxed validation workflow; US-126 technical metadata remains separate from the trust verdict. US-128 adds `media.derive` to the same dispatcher, not a second processing system.

## Inspection and derivation triggers

```bash
node dist/inspect.js <mediaAssetId> # direct operational/debug validation
node dist/enqueue-inspect.js <mediaAssetId> <terminalInspectJobId> # production queue retry/revalidation
node dist/enqueue-derive.js <projectId> <mediaAssetId>
```

The derivation command remains **operator-only**. US-127 now requires a durable, current-policy `validated` source; inspection completion is technical metadata and never a security verdict. There is no automatic upload/inspect-to-derive transition. The application gate runs even for reusable results. The obsolete `ALLOW_UNVALIDATED_DERIVATION=true` bypass is refused. See [VALIDATION.md](VALIDATION.md) for byte/codec policy, limits, actual Linux sandbox requirements and rollout instructions.

The job subject is the source MediaAsset. Payload fields are exactly `mediaAssetId`, `projectId`, `correlationId`, `version: us128-v1`; other fields are rejected. Paths, keys, URLs, commands, credentials and filenames cannot be supplied by jobs. Source/project binding is checked against PostgreSQL, and keys come from trusted persisted source identity.

## Asset packs

`node dist/import-assets.js <packDirectory> [--trust first_party|curated|untrusted]` imports an asset pack into the shared registry (US-411). It is an operator command and not a queue job. See [the asset registry contract](../../docs/contracts/asset-registry.md).

## Versioned output policy (`us128-v1`)

| Variant | Kind            | Format / parameters                                                                                                                                                                                                                                                                                                                             |
| ------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| proxy   | proxy           | Video-only MP4, libx264 H.264, yuv420p, veryfast, CRF 23, VBV maxrate 4 Mbit/s / buffer 8 Mbit, two encoder threads, fast-start. Fixed 30 fps CFR; maximum frame count is ceil(source duration × 30). GOP/keyint 30 frames (one second), scene-cut disabled.                                                                                    |
| asr     | extracted-audio | RF64-auto WAV, PCM signed 16-bit little-endian, 16,000 Hz, mono.                                                                                                                                                                                                                                                                                |
| mix     | extracted-audio | RF64-auto WAV, PCM float32 little-endian at source sample rate and channel count; lossless storage of decoded float samples, no lossy re-encoding, no loudness/dynamics normalization.                                                                                                                                                          |
| poster  | thumbnail       | JPEG (mjpeg q=3), aspect-fit in a 320×180 black-padded canvas; timestamp min(3 seconds, duration/3), safely clamped by duration.                                                                                                                                                                                                                |
| sprite  | thumbnail       | JPEG (mjpeg q=3); 160×90 aspect-fit/padded tiles, at most five columns, ceil(count/columns) rows. count = clamp(ceil(duration/5 seconds), 1, 20). Samples are evenly spaced source midpoints (i+0.5)×duration/count. The nearest frame index on a zero-origin 30 fps CFR sampling timeline is explicitly selected; unused grid cells are black. |

The proxy preserves display orientation through FFmpeg autorotation and display aspect ratio (including source sample aspect ratio), converts to square pixels, and uses even dimensions. Height is min(source display height, 540); width follows aspect, with a subpixel rounding difference from even dimensions. Small sources are not upscaled. Fixed 30 fps provides a reproducible seeking grid for CFR and VFR sources. Final-frame padding uses the inspected source/container duration before trim, PTS reset and frame-count limiting, including when audio extends materially beyond the video stream. `ceil(duration × 30)` is a cap/target, not a guaranteed exact output count: 1.001 seconds can produce 30 frames under a cap of 31. The historical signature field `frameCount: ceil-duration-times-fps` denotes that cap; its value remains unchanged; the separate end-padding policy versions the repaired proxy signature. The acceptance invariant is 30 CFR and duration parity within one frame. Duration is independently probed and must be within one 30 fps frame (33,333.333 µs) of inspected source duration before publication.

The sprite sampling policy is now `even-midpoints-cfr-nearest-index-v3`, with `samplingFps: 30`, `frameSelection: round-midpoint-us-times-fps` and `finalFramePadding: source-duration-before-pts-reset`. Clone the final frame **before** resetting PTS, then establish the zero-origin 30 fps timeline, explicitly select index `round(timestampUs × 30 / 1,000,000)` for each unchanged persisted midpoint, and tile in timestamp order. Padding uses the inspected source/container duration (bounded to 30 minutes by the existing contract), rather than assuming the video extends as long as its audio. The tile stops after its required samples; the existing child timeout and output bounds apply. At most 20 selected frames and five columns remain.

On pinned FFmpeg 7.1.5, the v2 order (`setpts,tpad,fps,select`) did not extend the video as intended. A midpoint could select an unavailable frame, leaving a terminal failed job with partial artifacts. v3 uses `tpad,setpts,fps,select`; midpoint metadata is unchanged. The F-11 repair changed only the sprite signature/key: v1 interval-end sampling, v2 incorrect padding and v3 corrected padding all have different signatures. The subsequent audio-led visual repair below leaves sprite v3, ASR and mix signatures unchanged and versions only proxy/poster padding. Immutable v1/v2 sprites coexist with v3 and are never overwritten/deleted to force reuse.

The proxy and poster now both persist `endPadding: clone-to-source-duration-before-trim-v2`. Proxy ordering is aspect/even-dimension scaling → `tpad=stop_mode=clone:stop_duration=<source seconds>` → `trim=duration=<source seconds>` → PTS reset → 30 CFR. Poster ordering is the same full-duration final-frame padding → `trim=start=<min(3s, source duration/3)>` → PTS reset → existing aspect-fit image formatting. The numeric source duration is trusted inspected state and is validated against the existing 30-minute limit before commands are built. No arbitrary filter strings or new network/demuxer capability are introduced.

The previous fixed-one-second proxy/poster policy failed on valid containers with much shorter video than audio. Full-duration padding makes all visual derivatives use the same source timeline; a representative timestamp after the video ends deliberately shows the final real frame. Old proxy and poster signatures/keys differ from the new policies even for equal-duration controls, while their immutable rows/objects remain untouched. A repaired run creates only those two missing policies, reuses audio/sprite, and generates nothing on an identical second run.

Content regression fixtures visibly encode each original frame's identity as decimal digits and binary cells. Tests crop/read every actual JPEG cell for 2, 11 and 120 seconds, a one-frame source, VFR with missing midpoint frames, and a rotated source. CFR/rotated tolerance is one 30 fps frame (33,333.333 µs); the VFR fixture tolerance is its largest original presentation gap (66,666.667 µs), plus at most 1 µs for integer timestamp quantization. For other VFR sources, content precision is limited by available original presentation frames as well as the 30 fps sampling grid; resampling cannot invent an original frame at an unavailable timestamp.

The proxy deliberately has no audio; future preview combines it with an audio derivative. When no source audio stream exists, neither audio record nor artificial silent audio is created (three image/video outputs remain). For an existing shorter audio stream, timestamp-gap/trailing silence padding and trimming align the source timeline/duration; this is not loudness normalization. Mix fidelity refers to decoded source audio, not recovering information already lost by the source codec. Extremely short video produces one poster and one sprite cell, repeating the decoded final frame as needed.

`metadata.parameters` includes the pipeline version, source SHA-256/duration, variant and all output settings. `parameterSignature` is SHA-256 over recursively sorted canonical JSON. Changing output policy or FFmpeg runtime requires a version bump. Multiple audio/image variants share the existing DerivedAsset kinds and differ by signature. Persisted image parameters include rows/columns, tile dimensions and sample timestamps for future US-125; no library UI is added.

## Persistence, storage and crash consistency

Migration `0010_derived_assets.sql` stores the existing domain DerivedAsset with object key, parameter signature, MIME, byte count, SHA-256, generation metadata and millisecond audit timestamps. `(media_asset_id, kind, parameter_signature)` is unique. A composite FK binds project/source; the checked key binds project, source, kind, signature and variant. Stored rows are immutable. `PostgresDerivedAssets.listByMediaAsset(id, projectId)` and `findBySignature` supply the future read model.

Keys: `projects/<projectId>/derived/<mediaAssetId>/<kind>/<parameterSignature>/<variant>.<extension>`.

Objects remain private with Content-Type set explicitly. Writes stream a local file with Content-Length and `If-None-Match: *`; large outputs are never loaded into a Uint8Array. Incremental file hashing adds a bounded-memory local read. Final-object metadata contains SHA-256, expected byte count, source SHA-256, signature and a small recovery descriptor; recovery rejects an actual size mismatch. no signed URL or secret is persisted. A successful object write precedes its valid DB row. Existing mismatched objects are rejected, never silently overwritten. A retry reconciles all four cases:

- row + object: validate matching identity/metadata and reuse without staging/FFmpeg;
- row + missing object: regenerate only that variant, require the same bytes/metadata, retain the row ID;
- object + missing row: reconstruct the validated descriptor and insert the row without FFmpeg;
- neither: generate, store conditionally, then insert.

Session-level advisory locks serialize per-source work across workers. Each locked operation uses the same checked-out connection for all repository queries, including a one-connection pool. Each successful row autocommits, so partial outputs survive later failures. Conditional storage writes and the unique constraint also protect against writers outside the coordinator. Job idempotency uses project/source/version; derivative idempotency remains authoritative across replay/crash.

## Runtime, bounds and cleanup

Required environment: `DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`.

Optional: `FFPROBE_PATH` (ffprobe), `FFPROBE_TIMEOUT_MS` (30,000), `FFMPEG_PATH` (ffmpeg), `PROBE_TMPDIR` (absolute directory; the parent of the per-job scratch directories), `MEDIA_INSPECT_QUEUE` (media).

The pinned custom FFmpeg 7.1.5 build has no network protocols or MPEG-DASH/libxml2. US-128 adds only the PCM float encoder, JPEG encoder/image2 muxer and required fps/pad/tile/rotation filters; this repair adds only the `select` filter, no demuxer or protocol. The worker image contains the actual codecs. Argument arrays, no shell, local staged inputs, `file` protocol whitelist, bounded diagnostics, two encode threads, one filter thread and 30-minute per-job deadline are used. Probe subprocesses have their own 30-second deadline. Cancellation propagates through S3, staging, FFmpeg and probing; FFmpeg receives SIGTERM then SIGKILL after 150 ms if needed. The existing isolated-job supervisor additionally reaps the whole process group on cancel/timeout/lock loss.

Source streams once into a private unpredictable directory and is incrementally SHA-256 checked against the persisted upload identity before FFmpeg; all derivatives use that file. Scratch-space checks reserve source-rate PCM, bounded proxy/ASR/image output and headroom; output files are capped at 64 GiB. Successful/cancelled/failed/upload-failed paths release processor and staging directories in `finally`. The supervisor removes the whole job directory after a SIGKILL of the job, and the next worker start removes the directories of a killed worker. Provision disk for concurrent jobs. US-127 validation now runs before processing; see VALIDATION.md.

Storage/local-runtime errors are retryable (three attempts, one-second exponential queue backoff); deterministic FFmpeg rejection, duration/format mismatch, invalid payload and ownership conflicts are permanent. Existing queue cancellation/deadline semantics remain authoritative. Low-frequency stage callbacks (`staging`, variant, `uploading`, `finalizing`) publish through the existing queue progress port. Publication is best-effort and does not expose secrets; no US-130 SSE/progress UI is added.

## Container and job limits

The container is read-only, unprivileged and on an internal network. The supervisor gives each job its own scratch directory and kills a job that exceeds its memory, process or disk quota. See [worker isolation](../../docs/security/worker-isolation.md).

## Tests

```bash
pnpm --filter @editagent/media-worker... build
node tools/test/run-node-tests.mjs workers/media-worker/dist/infrastructure/derivatives.integration.test.js
pnpm --filter @editagent/media-worker test
```

Synthetic source bytes and existing licensed synthetic fixtures exercise real FFmpeg/FFprobe, PostgreSQL, Redis/BullMQ and private SeaweedFS. The F-11 tests enqueue and execute real media.derive jobs for 33,333 / 33,334 / 40,000 µs one-frame sources, 0.5 s video with 1.4 / 6.4 / 18.4 s audio, and short no-audio video. They assert Completed (not merely a consumed reservation), complete rows/objects, actual final-frame pixels in late proxy frames/poster/sprite, independently measured stored-byte duration parity, unchanged IDs/keys and zero generation on reuse. The 6.4 s case records poster timestamp 2,133,333 µs and source/proxy/ASR/mix durations; 18.4 s exposes any residual fixed-one-second visual padding.

**O-8 test environment:** Turbo hashes/passes `FFMPEG_PATH` and `FFPROBE_PATH` to tests. Run pinned validation with absolute paths to the binaries built by the pinned runtime; generic tests without these variables remain host fallback evidence. The real storage/job test prints resolved derivation binary paths/version. Source inspection and output validation inside the production processor use the selected FFprobe. Fixture synthesis still explicitly uses host FFmpeg/lavfi, and independent JPEG/pixel measurements use host tools because the restricted runtime does not include rawvideo/JPEG input demuxing; these host tools do not generate the derivatives. Tests print exact duration/reuse evidence; independent QA and Owner acceptance are separate.

```bash
FFMPEG_PATH=/absolute/pinned/ffmpeg FFPROBE_PATH=/absolute/pinned/ffprobe \
  pnpm --filter @editagent/media-worker test
```

## Independent QA findings and repair boundary

Independent QA on `ac701f21d7cda3f321916cebe56e587c596f5bba` failed: **F-1** sprite midpoint metadata did not match tile pixel content. The v2 repair addressed F-1 with explicit frame selection and real pixel-content tests. Independent re-QA on `427d32c4109017fe69c9a0b8aa0128f9e8f06020` then failed on **F-11**, the short-source padding regression. The v3 repair preserves the F-1 midpoint design and fixes padding order/bounds, with real pinned-runtime queued-job regressions and v1/v2/v3 coexistence evidence. The pre-QA repair instruction on `cfad2fa744ec2aab836ecb81f4ac02512842f753` then identified the known 0.5 s video / 6.4 s audio proxy/poster failure as an AC1 blocker. The current repair versions both visual padding policies and verifies complete jobs through 18.4 s audio, preserving F-1/F-11. Any repair push supersedes prior implementation evidence and invalidates any prior QA result for the new HEAD; independent re-QA and Project Owner decisions remain pending.

**F-2** is a claim correction: the proxy ceil frame count is a cap/target, not a guaranteed exact count. Real tests cover just below/at/above one frame, exact three frames, three frames + 1 µs, and 1.001 seconds. CFR/frame-cap semantics are unchanged; only the end-padding policy is repaired for the audio-led source timeline.

The following findings remain unresolved tracked debt, not fixes in this repair:

- **F-3 (Medium, non-blocking): resolved by FU-BOT1-2.** The project Owner or an Editor can queue a successor of a Failed or Cancelled media.derive Job with `POST /projects/:projectId/media/:mediaAssetId/derivation/retry`; the web app offers it in the media library, the source details and the project wizard. The successor copies the version, timeout and attempts of its predecessor and uses the key `media.derive.<project>.<media>.<version>.after.<predecessor>`, so US-129 idempotency and Job history are unchanged and `scheduleDerivations` still creates only the first Job. The operator command `enqueue-derive` still cannot repeat a finished Job. See [the contract](../../docs/contracts/media-inspection-jobs.md#preview-and-audio-derivation-jobs).
- **F-4:** no forced input demuxer. QA's shipped pinned runtime blocked local-file escape; US-127 now forces byte-selected validation demuxers and a durable gate; derivation commands themselves remain unchanged.
- **F-5:** outside the shipped image, default FFmpeg/FFprobe can resolve from PATH. The shipped image sets absolute pinned executable paths. Host development paths remain an explicit testing distinction.
- **F-6:** canonical JSON sorts with localeCompare; QA found 138/138 signatures consistent, with no demonstrated current defect.
- **F-7:** fake multi-process FFmpeg can expose pre-existing zombie/init behavior. Compose now runs the worker under an init process that reaps them (US-422).
- **F-8:** object-only recovery trusts stored SHA metadata rather than independently re-reading/re-hashing object bytes.
- **F-9:** row-only regeneration that conflicts with an immutable row can prevent automatic self-healing.
- **F-10:** some deterministic derivation errors are retried under generic transient job semantics.

Existing US-119 authentication and supply-chain debt remains unchanged. No independent acceptance, merge or deployment is claimed.
