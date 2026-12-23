# Rendering: US-216, US-217 and US-315

The render queue is `render-remotion-v1`; jobs have type `render.remotion` and a canonical project subject. `publishRenderJob` validates the typed payload, checks the actor's owner/editor membership in an active project, and uses the existing US-129 durable job and BullMQ lifecycle. The payload cannot supply an output key, URL, source code, module path, or executable. The versioned JSON Schema belongs to `packages/schemas`.

## Worker isolation and the Owner exception

Issue [#45](https://github.com/mahmoudemad68/Your_Editor/issues/45) records the Owner's approval of Remotion's disabled Chromium sandbox **for this batch only**. Non-root execution does not enable Chromium sandboxing. Remotion 4.0.534 launches Chrome Headless Shell 157.0.8080.0 with `--no-sandbox` and `--disable-setuid-sandbox`; no renderer fork or modified dependency is used. This is an accepted residual risk, not a claim of browser sandbox protection.

The runtime is split into a credentialed coordinator and a credential-free browser executor. Each pair processes one job at a time. The executor has `network_mode: none`, including no bridge interface, route to storage, public network, or metadata endpoint. Its only HTTP server is loopback and serves an allowlisted immutable bundle and verified staged files. The coordinator is on an internal network to Postgres, Redis and S3. No port is publicly exposed by either service.

Both services use UID/GID 10001, a read-only root, Docker's default seccomp filter, `no-new-privileges`, all capabilities dropped, an init reaper, and explicit CPU/memory/PID/open-file/file-size limits. The executor verifies its actual Linux process, cgroup, mount and network settings at startup and refuses to start without them. Shared scratch/control volumes are bounded tmpfs named volumes, not host filesystem binds. There is no Docker socket, host PID/network namespace, privileged mode, or SYS_ADMIN capability. `/tmp` is bounded, non-executable tmpfs; scratch/control tmpfs mounts also use nosuid/nodev/noexec. Swap is disabled for both services. Persistent output belongs in S3; scratch volumes are intentionally ephemeral and not an archive.

A compromised browser still shares the container kernel and can access its own staged job assets. Container isolation cannot eliminate kernel/runtime vulnerabilities. Deploy one coordinator/executor pair per isolation boundary; do not share a scratch/control pair among independently scaling coordinators. Production network/firewall policy must preserve the internal coordinator network and the executor's absence of egress. Do not weaken these settings to make a runtime start.

### Executor syscall profile

The executor image's entrypoint, `editagent-render-seccomp` (`packages/media-core/native/render-seccomp.c`), adds one seccomp filter on top of the container runtime's default and then starts the executor. The filter is inherited by the render child, Chromium, the Remotion compositor and FFmpeg, and no process can remove it. Issue [#50](https://github.com/mahmoudemad68/Your_Editor/issues/50) records why. It does not change the Owner's Chromium-sandbox exception.

| Syscall                                                          | Decision | Reason                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ptrace`, `process_vm_readv`, `process_vm_writev`, `pidfd_getfd` | `EPERM`  | No render path calls them. They let one process take over or read a sibling with the same UID.                                                                                                                         |
| `memfd_create`                                                   | `EPERM`  | Chromium calls it but does not need it: when refused, it uses unlinked files in the job's `TMPDIR`. Allowing it would let a compromised browser execute a file from memory, although every writable mount is `noexec`. |
| Any i386 or x32 syscall                                          | Refused  | These ABIs use other syscall numbers and would bypass the filter. An i386 call kills the process; an x32 call gets `EPERM`.                                                                                            |

The cost of refusing `memfd_create` is that Chromium's shared memory counts against the 2 GiB `/tmp` limit as well as the memory limit. At the largest admitted frame (3840 × 2160) total `/tmp` use peaked at 133 MiB in a local run, against 66 MiB with `memfd_create` allowed. A Chromium upgrade must repeat the render proof, because the fallback is Chromium's behaviour and not a documented guarantee.

The launcher refuses to run if the runtime did not set `no-new-privileges` and its own seccomp filter, so it cannot hide a missing control. The executor refuses to start if these syscalls are reachable, for example because a deployment overrode the entrypoint. `docker exec` sessions, including the health check, start outside the entrypoint and have only the runtime's profile; do not run untrusted input through them.

Two limits remain:

- Opening `/proc/<pid>/mem` for writing has the same effect as `ptrace` and is an ordinary file open, which this filter cannot distinguish. Yama refuses it between siblings when the host sets `kernel.yama.ptrace_scope` to 1 or higher. The container cannot set or enforce that host value.
- The staging and production hosts have not been inspected. Their Yama setting, kernel, container runtime version and default seccomp profile are **unverified**, and the container tests do not prove them.

## Bundle and output identity

The image build bundles the compiled, registered compositions exactly once. A deterministic sorted file/content digest identifies that bundle as `renderVersion`; the catalog records the invocation count. Jobs reuse the immutable bundle, and runtime bundling/download is absent. A failed bundle fails the image build. A new bundle produces a new version. A worker admits only its installed version; deployments must drain or route outstanding old-version jobs to their matching pair rather than silently reinterpret them. The browser archive is acquired at image build from the exact official Remotion URL and verified with a pinned SHA-256.

Outputs are H.264/yuv420p MP4 at `renders/<renderVersion>/<project UUID>/<job UUID>.mp4`. The key is constructed internally from canonical identifiers. Before upload, the canonical media-core FFprobe adapter verifies the MP4 container, stream, codec, dimensions, exact rational rate, duration and nonempty size. A full decode through media-core verifies the exact frame count. The decoded frames go to FFmpeg's null muxer without being encoded, because a verification encode of a 4K output needs about 1 GiB, which is the coordinator's whole memory limit. The uploaded artifact is never altered. Duration tolerance is half a composition frame; expected duration is calculated once with integer rational arithmetic. Uploads are conditional on absence, and metadata binds the canonical input fingerprint and output checksum/size. Retries can deep-download, verify and reuse an existing matching output. This is at-least-once execution with idempotent side effects, not exactly-once rendering.

## Progress, deadline and cleanup

Remotion's frame callbacks report rendered/encoded/total frames on the private control socket. The supervisor maps bounded monotonic render progress to the existing US-130 `mix` stage, reserving 100% for validated, uploaded output. US-130 coalesces intermediate updates; the worker does not create another event protocol or Redis channel. Attempt identity is preserved by the existing event contract.

The default worker concurrency is one and internal Remotion concurrency is two (validated range 1–4). Their product bounds concurrent frame work; the composition is bounded to 30 minutes, 1–60 fps, at most 108,000 frames and the admitted pixel budget. The job envelope controls cancellation/timeout. A separate executor watchdog limits work if the coordinator disappears. Remotion's per-frame `delayRender` timeout is 30 seconds. Worker job timeout (`EDITAGENT_RENDER_TIMEOUT_MS`) defaults to 600 seconds, which is also its maximum. The job envelope sets the shorter limit for each job: the API asks for 300 seconds for a preview and 600 for a final. These are execution bounds, not a promise that every 30-minute input finishes in them.

Each job gets an internal random scratch directory and a fixed compiled child module. Cancellation closes the control request and propagates to Remotion. The parent tracks descendant PID/start-time identities, including detached Chromium processes, and escalates termination only within that owned tree. Cancellation is not acknowledged until the executor confirms cleanup. Unconfirmed cleanup makes the executor unready and fails closed. Abort during upload removes the matching owned output. Scratch is removed after success, failure and abort; stale scratch from crashes is reclaimed at startup and after a bounded idle age. SIGTERM/SIGINT stop consumption and abort active work before closing queue, database and health resources.

## Render profiles (US-315)

A `TimelineV1` payload may name a `profile`: `preview` or `final`. It is a closed enum in `render-job/1`. The payload carries no encoder value, and the worker takes every setting below from fixed tables (`renderDimensions` in the domain, `profileEncoder` in the worker).

| Setting               | `preview`                         | `final`                                             | No profile           |
| --------------------- | --------------------------------- | --------------------------------------------------- | -------------------- |
| Output size, never up | Short side ≤ 540, long side ≤ 960 | Short side ≤ 1080, long side ≤ 1920 (SRS 6.2)       | Composition size     |
| x264                  | `superfast`, CRF 28               | `fast`, CRF 18, ceiling 12 Mbps, buffer two seconds | `veryfast`, CRF 23   |
| Picture source        | US-128 proxy when one exists      | Original                                            | Original             |
| Sound source          | Original                          | Original                                            | Original             |
| API job limit         | 300 s                             | 600 s                                               | Set by the publisher |

- **Compatibility.** `profile` is an optional addition, so payloads without it keep their earlier output and are not subject to the loudness rules below. The API always sends one and defaults to `final`. A worker built before this field refuses the payload, and `renderVersion` already prevents that pairing. `FixtureV1` has no profile.
- **Size.** Both renderers lay out in composition pixels and scale the finished picture, so captions keep their proportions. Each side is rounded to an even size. The frame clock does not change with the profile.
- **Bitrate ceiling.** For exports longer than about ten minutes the final ceiling falls with duration, so the file stays inside the 1 GiB output limit instead of being cut short by it.
- **Proxy.** The coordinator selects the `us128-v1` proxy whose recorded `sourceSha256` equals the verified original, checks its storage key and stages it beside the original. Originals and proxies share the 512 MiB staging limit. The executor accepts a proxy only for a video source of a preview job, and verifies its name, size and hash again.
- **No proxy.** Edited derivatives, sources whose proxy is not ready, proxies over the staging limit and proxies that cannot be fetched from storage use the original picture. The preview is then slower, not wrong. The worker logs `render.proxy.skipped` when a fetch fails. The proxy is not part of the output identity, so one that becomes ready between two attempts does not cause a conflict.

A US-128 proxy is at most 540 pixels high, so a portrait 1080 × 1920 source has a 302 × 540 proxy and its 540 × 960 preview looks soft. Proxies run at 30 fps, so a 60 fps preview repeats frames.

## Output validation

The executor validates its own file, and the coordinator validates the same file again before upload. An output that fails is never uploaded, gets no validation receipt and cannot complete the job. Rendering the same input again gives the same file, so the job fails without a retry. Its durable failure reason is one of these codes:

| Code                               | Refused when                                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `render_output_size_invalid`       | The file is empty or larger than 1 GiB                                                                                                                |
| `render_output_container_invalid`  | It cannot be probed, or is not MP4                                                                                                                    |
| `render_output_resolution_invalid` | Width or height differs from the profile's output size                                                                                                |
| `render_output_frame_rate_invalid` | The rate is not exactly the composition's rational rate                                                                                               |
| `render_output_duration_invalid`   | Video ticks, decoded frame count, audio samples or container duration differ from the composition                                                     |
| `render_output_streams_invalid`    | There is not exactly one H.264 stream, or not exactly one 48 kHz stereo AAC stream when a used source has sound (none when not)                       |
| `render_output_loudness_invalid`   | Named profiles only: the measurement is missing, integrated loudness exceeds 12 LUFS, or the output is silent although a used source range is audible |

Timeouts, killed processes and storage failures say nothing about the file. They keep their own errors and the normal retry policy.

**Duration.** Video has no tolerance: exact ticks and exact decoded frames. Audio may be one sample short, from integer rounding, or up to 1,023 samples long, because the last AAC packet holds 1,024 samples. [Issue #54](https://github.com/mahmoudemad68/Your_Editor/issues/54) records that Remotion's audio outlasts the video by about 880 samples at 50 frames and 816 at 75 frames. Both are an unfinished last packet and stay inside this limit, so the limit is unchanged. The slow-`atempo` transient shift in the same issue belongs to the change-speed edit tool: it moves sound inside a clip without changing any duration, and this validation does not detect it.

**Loudness.** FFmpeg `ebur128` measures integrated loudness, range and true peak during the existing audio decode. The worker logs the values with `render.finished`. Integrated loudness needs one whole 400 ms block, so for less sound it is recorded as unknown and only the true peak is checked. The 12 LUFS limit catches a broken mix, not loud material: the loudest signal that fits in full scale measures about 6 LUFS. An output with a true peak at or below -70 dBTP counts as silent; a source range counts as audible when its true peak plus clip gain is above -50 dBTP. Silent sources and muted clips therefore still render. The platform target in SRS section 9 (-14 LUFS ± 1, true peak ≤ -1.5 dBTP) applies to a platform preset. No preset exists yet, so it is not enforced here.

`RenderValidationV1` keeps schema version 1.0.0. Its `width` and `height` are those of the encoded file.

## Tests

`pnpm render:test` builds the actual production targets and runs real Postgres, Redis, S3, Chromium, Remotion and FFprobe. `profile-proof.cjs` renders one 1080 × 1920 reel in both profiles through both renderers and refuses a mislabelled source. The run writes MP4/evidence under ignored `.local/render-batch`, and tears down its containers, network and tmpfs volumes. After the last proof step the run fails if the coordinator container recorded any out-of-memory event or kill, or if that telemetry could not be read for any step. A sufficiently long render is cancelled after observing actual Chromium processes; PID/start-time identities are checked independently afterwards. Fast package tests cover admission, configuration, identifiers and progress. Rendering artifacts never enter git.

US-110 render-success rate counts admitted logical jobs, not queue retries. Cancellation and intentional timeout/error probes are reported separately from the five-second acceptance render. The generated evaluation baseline, independent human accuracy limitation and CP2 status are unchanged by this batch.

## Timeline composition and registered components

`TimelineV1` takes the existing `TimelineSnapshot` (referenced from the canonical project schema), a background, a caption style, and a bounded array of component bindings. The project subject in the durable job is authoritative: a snapshot for another project is rejected. `FixtureV1` remains the separate minimal typed-props composition. Both are compile-time registrations; a payload cannot load another module or provide React/JavaScript source.

The mapper restores the canonical domain value before creating a frame plan. For rate `N/D`, the absolute frame clock is `roundHalfUp(frame * 1,000,000 * D / N)` microseconds, matching ADR-008/domain frame snapping. A clip occupies the frames whose clock is in its half-open timeline interval. Each boundary independently uses the first frame with a clock greater than or equal to that boundary. This also correctly inverts rounded timestamps such as 66,667 us at 30 fps; applying a naive ceiling to that value would introduce a one-frame error. No durations accumulate floating-point time. The supported Remotion `ffmpegOverride` hook replaces the SDK's approximate encoder framerate with the admitted rational `N/D`, and pins MP4 video timescale to `N` during both pre-encoding and stream-copy stitching. Each frame is exactly `D` video ticks. This avoids the one-tick rescaling error observed with the SDK's default 90,000 timescale; output validation compares rates by integer cross multiplication. No dependency source is patched, and a payload cannot supply encoder arguments. Sub-frame clips with no visible frame fail admission. Composition duration is quantized to this same clock, with less than one frame of terminal background possible.

Media playback is 1:1. The source offset is `inPoint + firstVisibleFrameUs - timelineStartUs`; only at the Remotion API boundary is this bounded integer/rational offset converted to a possibly fractional frame value. `Sequence` supplies placement/duration; `OffthreadVideo`, `Audio`, and `Img` receive only verified local bundle asset identities. Existing track order is layer order, with later tracks above earlier tracks. Media uses contain scaling; gaps use the explicit background. Audio gains combine in dB and clamp to the supported -60..12 dB range; opacity effects multiply. Opacity has no audible effect, and gain has no effect on captions/graphics. This defines renderer behavior without changing the domain's deferred property-applicability policy.

Cuts retain touching half-open boundaries. Because the canonical domain has adjacent, exclusive clips, a visual dissolve holds the outgoing clip's last visible frame during the incoming clip's initial transition window and fades the incoming visual above it. The held visual is muted; audio retains the exact cut/1:1 timing. The transition never extends source reads or shifts timeline boundaries. This is a visual dissolve, not an audio crossfade or a change to canonical transition semantics.

The component factory admits `solid-v1` (hex background) and `title-v1` (bounded literal Unicode text, colors and font size). Caption tracks use the registered caption layout with bounded color/font/direction fields. React renders text literally; no HTML injection, URL, CSS object, arbitrary font, executable module or unknown component is accepted. Missing/duplicate bindings and malformed text fail before Chromium starts. Renderer admission is 128 sources, 64 tracks, 2,048 clips, 128 component bindings, 1,000 UTF-16 code units per caption and 200 per title. These are worker resource budgets, not changes to project-domain limits.

## In-browser preview

US-418. `packages/composition` holds the only `TimelineV1` implementation: the timeline mapping, the props builder and the React components. The render worker bundles it; `apps/web` runs it in `@remotion/player`, pinned to the same Remotion version. Both build their props with `timelineCompositionProps`, and both take the background, components and caption style from `editorPresentation` in the domain.

Media URLs are the only thing the host supplies. In a render, asset names resolve with `staticFile` against the private bundle server; nothing in a render payload can change that. In the browser, `MediaSourceProvider` maps each source id to a signed proxy URL.

The picture of a preview may differ from a render only in these ways:

- It shows the 30 fps, 540p proxy instead of the original, so a frame of a source with another rate can be one proxy frame away.
- It is silent.
- It uses the fonts installed on the viewer's computer when DejaVu Sans or Noto Color Emoji is missing.

Two checks cover the match:

- `preview-parity.test.ts` in the render worker compares the preview's props with the props of a validated render Job for the same timeline, in every profile.
- The graduation demo (`pnpm render:test --graduation-demo`) compares screenshots of the preview with the exported file at fixed frames. The threshold is a mean RGB difference of 20 of 255 in the worst 10 × 10 tile of a 160 × 90 picture. It also checks that a trim saved in another tab reaches the preview within 2 seconds.

## Constrained asset resolution

Issue #45 permits equivalent constrained storage access in place of browser-visible signed URLs. The coordinator resolves source IDs from the durable job's active project and requires uploaded, inspected, validated MediaAssets with matching kind, duration, content hash and validation hash. Storage keys must equal the canonical `projects/<project UUID>/media/sha256/<content hash>` identity. It does not accept URLs, presigned URLs, caller keys or filesystem paths. Authorized source bytes are streamed from configured private S3 into an exclusive scratch file, checked against exact SHA-256 and size, and exposed to the executor only as `<sha256>.<allowed extension>`. Total input bytes are capped at 512 MiB; the executor independently checks the staged identity, scope, regular-file status, realpath, size and hash before browser launch.

The credential-free renderer serves only these verified files over its private loopback bundle server. There is no remote fetch/proxy endpoint. It has no route to S3 or the public network, so Chromium/OffthreadVideo cannot use media URLs for SSRF. Local routes expire when the per-job server and scratch close. Input identities are included in the output fingerprint, and retry reuse still checks current asset authorization. No signed URLs or credentials persist in job data. The US-122 database currently admits video uploads; audio tracks can use their audio streams. Image/audio MIME support in the resolver does not add an ingestion API or change US-122's allowed upload types.

OffthreadVideo threads are bounded to two; decoded media caches are explicitly 128 MiB each. The executor's cgroups additionally bound aggregate browser/compositor use. Remotion itself also supplies `--disable-dev-shm-usage` in its supported launch implementation; this worker does not add it. A 1 GiB `/dev/shm` is still explicitly configured, and any SDK use of `/tmp` stays within its 2 GiB tmpfs limit. These are observed SDK behaviors, not claims that a Chromium sandbox is enabled.

## Versions and licensing

Production uses Remotion/renderer/bundler/native compositor 4.0.549 and React/ReactDOM 19.3.0. This differs from the historical US-106 Remotion 4.0.532 / React 18.3.1 benchmark; those historical measurements are unchanged. Chrome Headless Shell is 157.0.8080.0, acquired from the official Remotion archive with a fixed SHA-256. Node remains 22. The existing hardened media-worker FFmpeg 7.1.5 build recipe supplies FFmpeg/FFprobe validation. Remotion's own pinned compositor/encoder is an SDK-internal dependency; application FFmpeg execution still goes through media-core.

The Technical Advisor, acting under the Owner's delegation, approved this exception to the project's practice of keeping dependency overrides within the parent package's declared range. Remotion renderer 4.0.549 pins `ws` to 8.23.0. The workspace and standalone rendering benchmark each override only this renderer's `ws` to 8.23.4, which includes the four fixes documented in the [8.23.2](https://github.com/websockets/ws/releases/tag/8.23.2) and [8.23.4](https://github.com/websockets/ws/releases/tag/8.23.4) release notes. The override key matches only `@remotion/renderer@4.0.549` and stops applying without a warning when the renderer version changes (for example, a grouped Dependabot npm update to 4.0.550 would restore `ws` 8.23.0), and `pnpm audit` cannot flag the regression while the advisories are absent from its database. For every renderer bump, run `pnpm why ws -r` at the workspace root and `pnpm --ignore-workspace why ws` in `tools/benchmarks/rendering`, then update both override keys or remove both overrides if the new renderer resolves `ws` 8.23.4 or later on its own in both roots.

The exact installed Remotion 4.0.549 `LICENSE.md` (unchanged in substance from 4.0.534 apart from two links, per QA FU-QF6a) grants free use to individuals, nonprofits, evaluation, and for-profit organizations with up to three employees; larger for-profit organizations need a Company License. The recorded individual Owner/project arrangement is eligible for implementation/evaluation. Reassess eligibility before commercial use if the legal entity changes. This is not an MIT license, and no paid Company License purchase is claimed.

The Linux x64/glibc native compositor is an explicit pinned optional dependency, and image construction verifies it is present. Browser and bundle acquisition happen at build time. Runtime images omit bundler/dev dependencies and unused global npm/corepack tools. No inference, Timeline editing, US-201/204/210 implementation, US-218 strategy, or follow-up Issues #43/#44 repair is included.

The pinned Rspack build dependency publishes platform-specific optional bindings in its package tarball, while the registry metadata available during implementation omitted them. The root pnpm `packageExtensions` restores that exact upstream list at 1.7.11; no installed SDK source is patched. These are build-time dependencies and are absent from the production deployment graph.

The browser runtime builds unmodified official Expat 2.9.0 (release archive SHA-256 `1e6371862cc31999b368c3b89b49994f0677e1bab5f1b2b85ae3741f5d803051`) instead of Debian's vulnerable 2.8.3 package. The upstream Changes file identifies fixes for CVE-2026-66046, CVE-2026-76956, CVE-2026-76957, CVE-2026-77214 and CVE-2026-93990. Its license, change log and source identity are retained at `/usr/local/share/editagent/expat` in the image; validation records the actually loaded library version. Scanner results are reported together with this source-built dependency identity, rather than claiming the OS scanner alone inventories every browser library.

The immutable release manifest advances to version 2 for the coordinator/executor pair. Both images must be scanned and digest-pinned, and the executor must pass its private Unix-socket readiness probe. Legacy version-1 release records retain their original nine-image contract and remain readable for rollback using their stored Compose files; unknown versions fail closed. These configuration and dry-run tests do not deploy a release.

## Readiness and offline Unicode fonts (PR #46 QA repair)

Coordinator `/ready` checks the executor, Postgres, Redis **and authenticated HeadBucket access to the configured S3 bucket**. Missing/unreachable/denied storage returns 503; each new request probes current state, so recovery restores 200 automatically. S3 shares the existing 1,000 ms dependency deadline and aborts the SDK request on timeout. Concurrent requests share only pending checks, never completed results. There is no background S3 poll, object write or bucket listing. Provision bucket-metadata access along with the existing required read/write permissions; readiness is an availability check, not a transaction guarantee or IAM proof for every object operation. Exceptions and credentials never enter the HTTP body. Shutdown fails readiness closed. `/health` remains dependency-independent liveness; temporary S3 loss is not a restart signal.

The executor contains official **Noto Color Emoji 2.051**, under **SIL Open Font License 1.1**. Build-time font SHA-256 is `72a635cb3d2f3524c51620cdde406b217204e8a6a06c6a096ff8ed4b5fd6e27b`; its bundled license is at `/usr/local/share/editagent/noto-emoji/LICENSE`. The Dockerfile pins the official font and license bytes from the `googlefonts/noto-emoji` v2.051 release. No font download occurs while rendering, and executor network mode remains `none`. The build recipe contributes to the immutable render version.

Fixed Unicode grapheme segmentation selects Noto for complete emoji sequences, including VS16, skin modifiers, ZWJ and regional-indicator flags. Original codepoints remain intact. Explicit VS15 text presentation and ordinary text/numbers/spaces retain DejaVu Sans, preserving existing caption/title styling and Arabic shaping. This does not promise coverage of every future Unicode glyph; the shipped font's repertoire is finite.

`tools/render/golden-emoji/` contains small licensed golden glyph bitmaps extracted directly from the font's CBDT table **before browser rendering**, not captured from the renderer under test. Actual MP4 frames must match their normalized spatial color/shape signatures within a fixed H.264/scaling error bound and contain colored ink. Real negative-control renders of white missing-glyph boxes and split ZWJ sequences must fail these checks. Caption/title endpoint frames remain exactly black at the half-open end boundary. Two independent logical renders must produce identical decoded emoji pixels. The CI artifact includes MP4s, decoded PNG probes and measured comparisons.

The encoder requests intra frames at admitted caption/graphics visibility boundaries through Remotion's supported argument-array hook. Exact rational boundary times use integer arithmetic. This prevents H.264 chroma prediction residue from colored glyphs remaining on an otherwise black removal frame; the existing exact-black assertions stay unchanged. CRF, pixel format, source timing and frame placement remain unchanged. Stream-copy stitching receives no keyframe option.
