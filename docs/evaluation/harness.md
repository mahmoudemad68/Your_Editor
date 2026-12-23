# Evaluation harness

The harness (US-320) edits a fixed set of videos with the agent's planning and editing code, renders
the results, scores them and writes one HTML report. It is offline by default: no language model, no
database, no queue, no Docker.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm evaluation:harness run --suite synthetic-fixtures
```

It needs FFmpeg, FFprobe and Python 3.11 or later on the `PATH`. The dataset videos have to be
downloaded once, about 150 MB:

```sh
python3 tools/evaluation/obtain.py --root .local/evaluation --keep-going \
  --source commons-148215183 --source commons-161311468 --source commons-165959826 \
  --source commons-28956463 --source commons-7740925 --source commons-82236797
pnpm evaluation:harness run --suite nightly-dataset --root .local/evaluation
```

| Suite                | Videos                                                   | Needs a download |
| -------------------- | -------------------------------------------------------- | ---------------- |
| `nightly-dataset`    | Six videos of `evaluation-dataset-v1`                    | Yes              |
| `synthetic-fixtures` | The five valid synthetic clips in `tests/fixtures/media` | No               |

A run writes a new directory, `.local/evaluation-harness/<suite>-<time>` unless you pass `--out`:

- `report.html`: every metric per video, the flagged regressions, and the commit, model and prompt
  versions. One static file without scripts or external resources.
- `metrics.json`: the same data for tools.
- `items/<video>/audit.json`: the audit trail, with the context hash, each model reply's receipt, the
  accepted plan, each command and the timeline hash after it.
- `items/<video>/timeline.json` and `output.mp4`: the edited timeline and the rendered video.

| Exit code | Meaning                                                                            |
| --------- | ---------------------------------------------------------------------------------- |
| 0         | Every video completed and nothing regressed above its limit                        |
| 3         | The report needs attention: a flagged regression, or a video that did not complete |
| 1         | The harness itself failed, for example on an invalid suite                         |

## What a run covers

For each video the harness checks the pinned SHA-256, builds the agent context, asks the planner for
a plan, validates the plan, applies its commands to the timeline and renders the timeline. All of
that is production code from `agent-core`, `domain`, `tool-sdk` and the render worker's FFmpeg cut
renderer. The harness does not cover the API, the database lease, the queue or the tool executor;
`pnpm render:test` does. It does not run the Remotion renderer: a timeline that needs it has no
render metrics, and the report says so.

## Which planner runs

The **fixture planner** is the default, and CI uses it. It replays the hand-written plans of the
suite file. Its results show whether planning validation, editing, rendering and scoring still work.
They say nothing about the quality of a model or a prompt, and the report states that at the top.

A **live planner** runs only with `EVALUATION_PLANNER=live` and all of these variables. A missing one
stops the run before any request.

| Variable                                                                                            | Value                                                    |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `EVALUATION_LLM_PROVIDER`                                                                           | `openai-compatible` or `anthropic`                       |
| `EVALUATION_LLM_ENDPOINT`                                                                           | HTTPS URL. Its origin is the only one allowed            |
| `EVALUATION_LLM_ALLOWED_ADDRESSES`                                                                  | Comma-separated IP addresses the endpoint may resolve to |
| `EVALUATION_LLM_API_KEY`                                                                            | The key. Set it from a secret manager                    |
| `EVALUATION_LLM_MODEL_ID`, `EVALUATION_LLM_MODEL_VERSION`                                           | Shown in the report as you declare them                  |
| `EVALUATION_LLM_CONTEXT_WINDOW`, `EVALUATION_LLM_MAX_OUTPUT_TOKENS`                                 | Tokens                                                   |
| `EVALUATION_LLM_PRICING_VERSION`                                                                    | A label for the prices below                             |
| `EVALUATION_LLM_INPUT_MICROS_PER_MILLION_TOKENS`, `EVALUATION_LLM_OUTPUT_MICROS_PER_MILLION_TOKENS` | Price in millionths of the currency unit                 |
| `EVALUATION_LLM_BUDGET_TOKENS`, `EVALUATION_LLM_BUDGET_COST_MICROS`                                 | Hard limits for the whole run                            |

The harness never prints the key, and removes it from its environment before it starts FFmpeg. A live
run sends the suite's request text and timeline metadata to the provider. It sends no media and no
transcript. No live run has been made yet.

## Metrics

The names, formulas and directions come from [METRICS.md](METRICS.md). `duration_accuracy` is not in
that registry, so `tools/evaluation/harness/metrics.mjs` defines it. Media time is integer
microseconds. Only the final ratio is a floating-point number.

| Metric                     | Reference                                                 | State today                                               |
| -------------------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| `render_success_rate`      | None                                                      | Measured                                                  |
| `duration_accuracy`        | The item's `targetDurationUs`                             | Measured from the rendered file                           |
| `silence_removal_accuracy` | Approved silence labels, or silence known by construction | Two of the six dataset videos and one synthetic clip      |
| `caption_wer`              | Approved word labels                                      | `NOT_AVAILABLE`: the agent has no tool that adds captions |
| `caption_sync_error`       | Approved word labels                                      | `NOT_AVAILABLE`: same reason                              |
| `content_retention`        | Required spans that a person selected before the run      | `NOT_AVAILABLE`: nobody has selected any                  |

A metric without its reference is `NOT_AVAILABLE` with the reason. It is never zero and never
estimated. The silence and word labels are generated labels that the Owner accepted
([OWNER_DECISION.md](OWNER_DECISION.md)), not human labels, and the report names that basis.

Captions are scored in source time, as the persisted caption track has them. A word that the edit
cut out is therefore not a caption error.

## Regressions

`tools/evaluation/harness/thresholds.json` holds one limit per metric and the reason for it. The
baseline is a committed file per suite and planner kind, in `tools/evaluation/harness/baselines/`. A
committed file was chosen over the previous night's report because it is reviewed, it works offline,
and a slow decline over many nights cannot move it.

| Flag in the report | Meaning                                                                 |
| ------------------ | ----------------------------------------------------------------------- |
| `REGRESSION`       | Worse than the baseline by more than the limit                          |
| `LOST`             | The baseline has a value and this run has none                          |
| `Not comparable`   | The video, window, request or fixture plan changed. Nothing is compared |

A fixture baseline is never used for a live run. A changed prompt or model is compared, because its
effect is what a run measures.

To accept new values, commit your change first, run the suite on the clean checkout, and store the
result:

```sh
pnpm evaluation:harness run --suite nightly-dataset --root .local/evaluation --out .local/new-run
pnpm evaluation:harness baseline --from .local/new-run/metrics.json
```

The command refuses a run with uncommitted changes or with a video that did not complete. Review the
diff of the baseline file, and explain a worse value in the pull request. Raise a limit in
`thresholds.json` only with a reason, and increase its `version`.

## Add a metric

1. If the dataset registry should own the metric, add it to `metrics.json` and run
   `pnpm evaluation:docs`. That changes the dataset fingerprint, so it needs the Owner's agreement.
   Otherwise write a `definition` in the metric's entry, as `duration_accuracy` does.
2. Add an entry to `METRICS` in `tools/evaluation/harness/metrics.mjs`. `measure(run)` scores one
   video and returns `measured(value, diagnostics)` or `notAvailable(reason)`. `pool(parts)` combines
   videos from their diagnostics: add numerators and denominators, do not average ratios. Keep both
   pure. If the metric needs a new input, read it in `run.mjs` and pass it in `run`.
3. Add its limit and rationale to `thresholds.json`. The harness refuses to start without one.
4. To show a new diagnostic in the report, add its label to `DETAILS` in `report.mjs`.
5. Test it in `tests/integration/evaluation-harness.test.mjs`, including the missing reference.
6. Commit, then store new baselines for both suites. Until then the metric shows as new.

## Add a dataset item

A **dataset video** must already be in [manifest.json](manifest.json) with its license, size and
SHA-256. [README.md](README.md) describes how a source gets there.

1. Add an item to `tools/evaluation/harness/suites/nightly-dataset.json`:

   ```json
   {
     "id": "commons-7740925",
     "source": { "kind": "dataset", "id": "commons-7740925" },
     "window": { "startUs": "0", "endUs": "30000000" },
     "targetDurationUs": "30000000",
     "scenario": "tighten",
     "fixturePlan": "tighten-30s"
   }
   ```

   `window` is the part of the source on the timeline. It must cover the whole label scope for the
   silence and caption metrics to be measured, which is 30 to 90 seconds in version 1 of the dataset.
   `targetDurationUs` must equal the window length for now, because the agent's tools cannot resize a
   timeline.

2. Reuse a `scenario` (the request) and a `fixturePlan`, or add new ones to the same file. Plan times
   start at the beginning of the window and must lie on frame boundaries.
3. Increase the suite's `version`.
4. Add the source to the download step in `.github/workflows/evaluation-nightly.yml`. A test compares
   that list with the suite.
5. Commit, then store a new baseline. A test fails while an item has no current baseline.

A **synthetic clip** comes from `tests/fixtures/media` (`"kind": "fixture"`) and goes into
`synthetic-fixtures.json`. If its silence is known by construction, add `constructedSilence`.

**Required content** makes `content_retention` measurable. A person selects the spans before the run,
and they go in `docs/evaluation/required-content/<source ID>.json`:

```json
{
  "type": "required_content",
  "datasetVersion": "evaluation-dataset-v1",
  "sourceId": "commons-7740925",
  "sourceSha256": "<the source's SHA-256 from manifest.json>",
  "createdBy": "human",
  "spans": [{ "startUs": "2000000", "endUs": "5000000", "rationale": "States the main result" }],
  "review": {
    "status": "approved",
    "evidence": {
      "humanAttestation": true,
      "decision": "approved",
      "reviewedAt": "<UTC time>",
      "reviewedContentSha256": "<contentSha256 of this document>"
    }
  }
}
```

`contentSha256` is in `tools/evaluation/validate.mjs`. The harness rejects a file that a person did
not create and approve, or that changed after its approval. Never generate one.

## Nightly run

`.github/workflows/evaluation-nightly.yml` runs both suites every night and on demand, and uploads
the reports, metrics, audit trails and timelines as the artifact `evaluation-report` for 30 days. The
rendered videos are not uploaded, because they are derived from third-party works. The workflow has
read-only access, uses no secret and is not a required check. A flagged regression fails the job
after the upload.

The six videos come straight from Wikimedia, because CI has no credentials for the private dataset
bucket. A cache keeps them between nights, and their SHA-256 is checked again on every run. If a
download fails, the video is reported as `SOURCE_UNAVAILABLE` and the job fails. No other video takes
its place.

Two sources cannot be used this way. On 2026-12-23 Wikimedia returned 404 for the pinned files of
`commons-98650286` and `commons-98579899`. Their bytes exist only in private storage. The nightly
suite therefore has no `talking_head` video, and it leaves out one of the three videos with silence
and word labels. To add them, give CI read access to a durable dataset bucket.
