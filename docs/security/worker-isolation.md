# Worker isolation

How the worker containers are confined (US-422), what proves it, and what it does not cover. The settings are in `compose.yaml`; `compose.staging.yaml` replaces only the images, so staging has the same settings. `tests/architecture/worker-isolation.test.mjs` fails when a worker loses one of them.

## Baseline of every worker

- User `10001:10001`, an init process that reaps orphans, and a read-only root filesystem.
- All capabilities dropped, `no-new-privileges`, and the container runtime's default seccomp profile. No worker names a seccomp profile, because naming one replaces the default. The render executor adds a [second filter](../contracts/rendering.md) on top of it.
- CPU, memory and process limits. Swap equals memory, so there is no swap to use.
- `/tmp` is a small tmpfs with `nosuid,nodev,noexec`.

## Settings per service

| Service           | CPU | Memory | Processes | `/tmp`  | Job files                                                                     | Network                                |
| ----------------- | --- | ------ | --------- | ------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| `media-worker`    | 2   | 4 GiB  | 256       | 64 MiB  | `media-scratch` volume, 12 GiB per file, 16 GiB per job                       | `media_control`, internal              |
| `render-worker`   | 1   | 1 GiB  | 64        | 64 MiB  | `render-work` tmpfs of 2 GiB, 1 GiB per file                                  | `render_control`, internal             |
| `render-executor` | 2   | 6 GiB  | 256       | 2 GiB   | The same `render-work`, plus a `/tmp/render-*` directory per render           | None                                   |
| `ai-worker`       | 2   | 3 GiB  | 128       | 128 MiB | A directory in `/tmp` per job, plus `analysis-scratch` volume, 1 GiB per file | `analysis_control`, internal           |
| `agent-worker`    | 1   | 1 GiB  | 64        | 64 MiB  | None                                                                          | `default`, with access to the internet |

`ai-worker-gpu` has the settings of `ai-worker` and one GPU reservation.

## Gaps that US-422 closed

State before the change, in both Compose files. "Yes" means the control was already there.

| Control                                            | media-worker | render-worker | render-executor | ai-worker | agent-worker       |
| -------------------------------------------------- | ------------ | ------------- | --------------- | --------- | ------------------ |
| Unprivileged user                                  | Image only   | Yes           | Yes             | Yes       | Image only         |
| Read-only root, no capabilities, no-new-privileges | Missing      | Yes           | Yes             | Yes       | Missing            |
| Runtime default seccomp profile                    | Yes          | Yes           | Yes, plus #50   | Yes       | Yes                |
| CPU, memory and process limits                     | Missing      | Yes           | Yes             | Yes       | Missing            |
| Bounded disk                                       | Missing      | Yes           | Yes             | Yes       | Missing            |
| Job directory removed after a kill                 | Missing      | Yes           | Yes             | Yes       | Has no job files   |
| No route to the internet                           | Missing      | Yes           | Yes             | Missing   | Needs the internet |

## Network

The three `*_control` networks are internal: Docker gives them no route out. Each holds one kind of worker plus PostgreSQL, Redis and the S3 gateway, so media, render and AI workers cannot reach each other, the API or the web app over them.

With the opt-in `observability` profile (US-608), Prometheus and Tempo join the same three networks. Prometheus reads the metrics port of each worker and each worker sends spans to Tempo, so none of these workers needs another network. The agent worker, the API and the web app reach them over `app_telemetry`, which is internal as well; Prometheus and Tempo are not on `default`. Neither service forwards traffic between networks, and neither publishes a port. Without the profile the networks hold the same members as before.

The ASR and voice-activity models are downloaded and verified when the `ai-worker` image is built. The running worker loads them from the image and needs no download.

The agent worker keeps internet access because a planner calls its LLM provider ([SRS section 10](../requirements/srs.md)). None is configured by default. A [configured planner](../contracts/agent-planning.md#the-configured-planner) connects to `api.anthropic.com` only, which its adapter enforces and the network does not.

## Limits per job in the media worker

The media worker runs up to two jobs at once: one inspection or derivation and one audio analysis. The container limits bound them together. The job supervisor also bounds each one, including the FFmpeg processes it starts:

- Each job gets its own directory in the scratch volume, as its `TMPDIR` and staging directory. The supervisor removes it when the job's processes are gone, also after a crash or a kill. When the worker starts, it removes directories whose worker no longer exists.
- A job may use 2.5 GiB of memory, 128 processes and threads, and 16 GiB of scratch. A job above one of these is killed and fails permanently with `Job resource limit exceeded.` The largest accepted source and all its derivatives fit in 16 GiB.
- CPU time is bounded by the job deadline and, for the validation of an upload, by the [US-127 sandbox](../../workers/media-worker/VALIDATION.md).

This matters because validation decodes only the first second of an upload. A file below 1 MB can pass it and then switch to 16000x16000 pictures. Without these limits, the proxy of a test file with 24 such pictures used 9 GiB.

## Staged proxies in the AI worker

The [face analysis](../contracts/face-tracking.md) downloads one proxy of at most 1 GiB. It does not fit in `/tmp`, so it goes into the `analysis-scratch` volume. The file has no name: the kernel frees it when the analysis process ends, also after a crash or a kill, and no other process can open it by a path. Only this analysis may write a file of 1 GiB. Every other analysis keeps the limit of 512 MiB per file and stages in `/tmp`.

## Renders

Renders run one at a time in the executor, so its container limits are the limits of one render.

## What proves it

| Claim                                                                                                                                         | Proof                                                             | Runs in                      |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------- |
| The Compose files keep the baseline and the internal networks                                                                                 | `tests/architecture/worker-isolation.test.mjs`                    | `ci`, repository checks      |
| A job above its memory, process or disk quota is killed; a job next to it completes; its files are removed                                    | `workers/media-worker/src/infrastructure/job-resources.test.ts`   | `ci`, repository checks      |
| An audio analysis job above its memory quota, or cancelled, leaves no FFmpeg                                                                  | `workers/media-worker/src/infrastructure/job-resources.test.ts`   | `ci`, repository checks      |
| No job code in the media worker starts FFmpeg outside the job's process group                                                                 | `tests/architecture/media-job-process-group.test.mjs`             | `ci`, repository checks      |
| The media worker cannot connect out; a decompression bomb, a fork storm and a disk fill are stopped, and a normal job and the service survive | `tools/test/worker-isolation-proof.mjs`, `worker-abuse-probe.cjs` | `walking-skeleton`           |
| The render coordinator and executor cannot connect out; a fork storm in the executor stops at its limit and later renders succeed             | `tools/render/isolation-proof.mjs`                                | `ci`, real production render |
| The executor refuses to start without its isolation                                                                                           | `tools/render/seccomp-proof.mjs`, `tools/render/integration.mjs`  | `ci`, real production render |
| Speech recognition works with these limits                                                                                                    | `tools/asr/container.mjs`                                         | `ci`, repository checks      |

In the walking-skeleton proof the normal job waits while the abuse runs and does its second encode afterwards. This shows that it survives, not that it makes progress during the abuse.

The render proof starts its containers with its own copy of the flags, not from `compose.yaml`. No CI job starts `ai-worker` or `agent-worker` from `compose.yaml`; only the static guard covers their settings there.

## Known limits

- **Sampled job quotas.** The supervisor measures a job four times a second and counts the job's process group. A job can pass a quota for a moment, and neither a process that leaves the group nor a file that is deleted while open is counted. The container limits still hold then, but they are shared: until the job is killed, another job in the container can fail to start a process or a thread. The queue retries an inspection or derivation whose FFmpeg cannot be started. It does not retry when FFmpeg starts but cannot create a thread: a derivation then fails permanently, and an upload in validation is rejected. An audio analysis fails permanently in both cases.
- **No kernel disk quota.** Docker's local volume driver has none for `media-scratch` and `analysis-scratch`. An AI worker runs one face analysis at a time, so it stages at most 1 GiB. For `media-scratch`, the per-file limit is enforced by the kernel, the per-job limit by the supervisor. Two jobs can need 32 GiB together. Each job checks the free space for itself and reserves nothing, so two jobs can both pass the check against the same free space and then run out of it.
- **One media worker per scratch volume.** Startup cleanup recognises live owners by process ID, which is not possible across containers.
- **The host address of an internal network.** An internal Docker network has no route out, but the host still has an address on it. A service that listens on all host addresses, such as the published development API port, may answer there. The walking-skeleton proof records whether it does. In staging these ports are bound to `127.0.0.1`.
- **PostgreSQL as an indirect way out.** The media, render and AI workers connect as `POSTGRES_USER`, which the official image creates as a superuser. `COPY ... PROGRAM` would run a command in the PostgreSQL container, and that container is also on `default`, with access to the internet. It was so before US-422. TM-007, TM-012 and TM-039 cover the shared credentials and stay open. The fix is a database role with least privilege for each worker.
- **Shared observability services.** Prometheus and Tempo have no login. With the profile on, a compromised worker can read the metrics and trace identifiers of every service and send false spans. They hold [no content, secret or user data](../contracts/job-trace-context.md#what-is-recorded).
- **Shared stores.** The workers still share one object-storage key (TM-039), and Redis has no password (TM-013).
