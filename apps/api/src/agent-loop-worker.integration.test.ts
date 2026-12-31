/** Highlight, short-form and revision runs through the composition that agent-worker ships. Only the
 * model and the renderer are replaced. */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import {
  AgentError,
  PostgresAgentRuns,
  newAgentId,
  replayAgentCommands,
  PostgresAgentContextSource,
  type AgentRunView,
  type AgentExport,
  runControlledAgentLoop,
  type AgentRenderPort,
  type LanguageModel,
} from "@editagent/agent-core";
import {
  AgentAuditPageSchema,
  AgentRunSchema,
  AgentExportSchema,
  type EditPlanV1_3,
  type HighlightScoresV1,
  type LoopConfiguration,
  type RevisionReading,
  type ShortFormReading,
} from "@editagent/schemas";
import {
  OPENING_LINE,
  RATIONALE,
  highlightAnalysis,
  highlightConfiguration,
  highlightLines,
  highlightModel,
  highlightTranscript,
  shortFormConfiguration,
} from "./fixtures/highlight-run.test.js";
import {
  CommandBus,
  Timeline,
  mediaAssetId,
  projectId,
  parseCommand,
  type TimelineSnapshot,
} from "@editagent/domain";
import {
  contentHash,
  ToolRegistry,
  registerCaptionTools,
  registerEditingTools,
  registerHighlightTools,
  registerReframeTool,
  PostgresCaptionEvidence,
  PostgresCreativeMemoryStore,
} from "@editagent/tool-sdk";
import { BullMqJobQueue } from "@editagent/job-queue";
import { PostgresCreditedFootage } from "./infrastructure/postgres-credited-footage.js";
import { PostgresTimelineVersions } from "./infrastructure/postgres-timeline-versions.js";
import { controlledLoopTest } from "./fixtures/controlled-loop-harness.test.js";
import { until, type AgentFixture } from "./fixtures/agent-runs-harness.test.js";

controlledLoopTest(
  "US301/305 controlled loop through the real agent-worker: highlights, short-form videos and revisions",
  15,
  async (
    t,
    { pool, queue, runs, owner, fixture, root, headers, post, permit, compose, enable },
  ) => {
    const highlightFixture = async (hesitant = false, heard = false, seen = false) => {
      const f = await fixture(highlightTranscript(hesitant).durationUs),
        asset = f.snapshot.sources[0]!.id,
        sha = "a".repeat(64);
      await pool.query(
        `UPDATE media_assets SET duration=$2,inspection_status='completed',frame_rate_mode='constant',
                 validation_status='validated',validation_policy_signature=$3,validation_source_sha256=$3,validation_checked_at=1 WHERE id=$1`,
        [asset, f.snapshot.composition.durationUs, sha],
      );
      await pool.query(
        "INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document) VALUES($1,$2,$3,$4::jsonb)",
        [
          asset,
          f.project,
          sha,
          JSON.stringify(highlightAnalysis(asset, sha, hesitant, heard, seen)),
        ],
      );
      return f;
    };
    /** The composition that agent-worker ships: its registry, evidence reader, context
     * sources, executor and queue consumer. Only the model and the renderer are passed in. */
    const runThroughWorker = async (
      f: AgentFixture,
      start: LoopConfiguration | ((model: LanguageModel) => Promise<Pick<AgentRunView, "id">>),
      reading?: ShortFormReading | RevisionReading,
    ) => {
      const { model, requests } = highlightModel(f.snapshot, reading),
        { render, starts } = await compose(f, model),
        run = typeof start === "function" ? await start(model) : await enable(f, model, start),
        stop = new AbortController();
      const { consumeControlledWorker } = (await import(
        pathToFileURL(path.resolve(__dirname, "../../../workers/agent-worker/dist/controlled.js"))
          .href
      )) as {
        consumeControlledWorker: (
          composition: {
            pool: Pool;
            queue: BullMqJobQueue;
            permit: typeof permit;
            render: AgentRenderPort;
            modelForRun: (runId: string) => Promise<LanguageModel>;
          },
          signal: AbortSignal,
          onError: () => void,
        ) => Promise<void>;
      };
      let errors = 0;
      const consuming = consumeControlledWorker(
        { pool, queue, permit, render, modelForRun: async () => model },
        stop.signal,
        () => {
          errors++;
        },
      );
      try {
        await until(
          async () =>
            (await pool.query("SELECT status FROM jobs WHERE id=$1", [run.id])).rows[0]?.status ===
            "Completed",
          30_000,
        );
      } finally {
        stop.abort();
        await consuming;
      }
      assert.equal(errors, 0);
      return {
        id: run.id,
        result: await runs.get(owner, f.project, run.id),
        requests: requests(),
        renders: starts(),
      };
    };
    /** The 1.1 run view as the authenticated API returns it. */
    const planningOf = async (f: AgentFixture, id: string) => {
      const response = await fetch(`${root}/${f.project}/agent-runs/${id}`, {
        headers: await headers(),
      });
      assert.equal(response.status, 200);
      const view = AgentRunSchema.parse(await response.json());
      assert(view.schemaVersion === "1.1.0");
      return view.planning;
    };
    const storedTimeline = async (f: AgentFixture) =>
      (
        await pool.query<{ snapshot: TimelineSnapshot; state_sha256: string }>(
          "SELECT snapshot,state_sha256 FROM editing_timelines WHERE id=$1",
          [f.id],
        )
      ).rows[0]!;
    await t.test(
      "US-307 a highlight run through the real agent-worker stores its steps, audit, undoable commands and rationale",
      async () => {
        const f = await highlightFixture(),
          targetUs = 20_000_000,
          { id, result, requests, renders } = await runThroughWorker(
            f,
            highlightConfiguration(String(targetUs)),
          );
        assert.deepEqual(
          [result.state, result.stopReason, result.checkpoint],
          ["Completed", null, 1],
        );
        // One plan call and three batches of at most six units.
        assert.deepEqual([requests, renders, result.planning?.toolAttempts], [4, 1, 1]);

        // The step, its receipt and the published timeline agree.
        const timeline = await storedTimeline(f),
          steps = (
            await pool.query<{
              receipt_id: string;
              tool_name: string;
              tool_version: string;
              outcome: string;
              input_sha256: string;
              basis_sha256: string;
              result_sha256: string;
              commands: { id: string; type: string }[];
            }>("SELECT * FROM agent_steps WHERE run_id=$1", [id])
          ).rows,
          step = steps[0]!;
        assert.equal(steps.length, 1);
        assert.deepEqual(
          [step.tool_name, step.tool_version, step.outcome],
          ["editing.select-highlights", "1.0.0", "succeeded"],
        );
        assert.deepEqual([step.basis_sha256, step.result_sha256], [f.hash, timeline.state_sha256]);
        assert.notEqual(timeline.state_sha256, f.hash);
        assert.equal(contentHash(timeline.snapshot), timeline.state_sha256);
        assert.deepEqual(
          (
            await pool.query(
              "SELECT id,outcome,caller_id,tool_name,input_hash FROM tool_executions WHERE project_id=$1",
              [f.project],
            )
          ).rows,
          [
            {
              id: step.receipt_id,
              outcome: "succeeded",
              caller_id: owner,
              tool_name: step.tool_name,
              input_hash: step.input_sha256,
            },
          ],
        );

        // The configuration and the plan are stored in their 1.1 form.
        const session = (
          await pool.query(
            "SELECT configuration->>'schemaVersion' AS configuration,plan->>'schemaVersion' AS plan,render_outcome FROM agent_loop_sessions WHERE run_id=$1",
            [id],
          )
        ).rows[0];
        assert.deepEqual(session, {
          configuration: "1.1.0",
          plan: "1.1.0",
          render_outcome: "succeeded",
        });

        // The authenticated audit has the whole run, without a gap.
        const response = await fetch(`${root}/${f.project}/agent-runs/${id}/audit?limit=100`, {
          headers: await headers(),
        });
        assert.equal(response.status, 200);
        const audit = AgentAuditPageSchema.parse(await response.json()),
          count = (kind: string) => audit.events.filter((e) => e.kind === kind).length;
        assert.equal(audit.nextCursor, null);
        assert.deepEqual(
          audit.events.map((e) => e.sequence),
          audit.events.map((_, i) => i + 1),
        );
        assert.deepEqual(
          [
            "model_intent",
            "model_result",
            "plan_committed",
            "tool_intent",
            "tool_result",
            "render_intent",
            "render_result",
            "planning_feedback",
          ].map(count),
          [4, 4, 1, 1, 1, 1, 1, 0],
        );
        const receipt = audit.events.find((e) => e.kind === "tool_result")!.tool!;
        assert.deepEqual(
          [receipt.name, receipt.receiptId, receipt.outcome],
          ["editing.select-highlights", step.receipt_id, "succeeded"],
        );

        // The stored commands give the published timeline, and undo gives the original.
        assert.deepEqual(
          step.commands.map((c) => c.type),
          [...step.commands.slice(1).map(() => "InsertClip"), "DeleteRange"],
        );
        assert.equal(step.commands[0]!.id, step.receipt_id);
        const bus = new CommandBus(Timeline.restore(f.snapshot));
        for (const command of step.commands) bus.apply(command);
        assert.equal(contentHash(bus.timeline.toSnapshot()), timeline.state_sha256);
        while (bus.canUndo) bus.undo();
        assert.equal(contentHash(bus.timeline.toSnapshot()), f.hash);
        const pages: AgentExport[] = [];
        let cursor: string | undefined;
        do {
          const page = await runs.export(owner, f.project, id, cursor, 5);
          assert(AgentExportSchema.safeParse(page).success);
          pages.push(page);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        assert.equal(
          contentHash(replayAgentCommands(f.snapshot, pages).toSnapshot()),
          timeline.state_sha256,
        );

        // Each scoring reply keeps its reasons; the last one also holds the decision.
        const replies = (
          await pool.query<{
            validated_result: HighlightScoresV1 & {
              decision?: {
                status: string;
                durationUs: string;
                pieces: {
                  startUs: string;
                  endUs: string;
                  units: { unit: number; role: string }[];
                }[];
              };
            };
          }>(
            "SELECT validated_result FROM agent_model_calls WHERE run_id=$1 AND outcome='succeeded' ORDER BY ordinal",
            [id],
          )
        ).rows
          .slice(1)
          .map((r) => r.validated_result);
        assert.deepEqual(
          replies.flatMap((r) => r.scores).map((s) => [s.unit, s.rationale]),
          highlightLines.map(([, relevance], unit) => [
            unit,
            relevance > 50 ? RATIONALE.kept : RATIONALE.other,
          ]),
        );
        assert.deepEqual(
          replies.map((r) => r.decision?.status),
          [undefined, undefined, "selected"],
        );
        const decision = replies.at(-1)!.decision!,
          { composition, tracks } = timeline.snapshot;
        assert.equal(decision.durationUs, composition.durationUs);
        assert.deepEqual(
          decision.pieces.map((p) => [p.startUs, p.endUs]),
          tracks[0]!.clips.map((c) => [c.inPoint, c.outPoint]),
        );
        assert.equal(decision.pieces[0]!.units[0]!.unit, OPENING_LINE);
        assert.equal(decision.pieces[0]!.units[0]!.role, "hook");
        assert(Math.abs(Number(composition.durationUs) - targetUs) <= targetUs / 10);
        // The reasons are private to the ledger: no audit page or export returns them.
        for (const text of Object.values(RATIONALE))
          assert(!JSON.stringify([audit, pages]).includes(text));
      },
    );
    await t.test(
      "US-307 an impossible highlight duration stops in the real agent-worker without a model call or an edit",
      async () => {
        const f = await highlightFixture(),
          { id, result, requests, renders } = await runThroughWorker(
            f,
            highlightConfiguration("300000000"),
          );
        assert.deepEqual(
          [result.state, result.planning?.stopReason, result.checkpoint],
          ["Failed", "CAPABILITY_UNAVAILABLE", 0],
        );
        assert.deepEqual([requests, renders], [0, 0]);
        for (const [table, column, value] of [
          ["agent_model_calls", "run_id", id],
          ["agent_steps", "run_id", id],
          ["tool_executions", "project_id", f.project],
        ])
          assert.equal(
            (await pool.query(`SELECT id FROM ${table} WHERE ${column}=$1`, [value])).rowCount,
            0,
          );
        assert.equal((await storedTimeline(f)).state_sha256, f.hash);
      },
    );
    const reel = {
      platform: "reels",
      durationSeconds: 30,
      captions: true,
      framing: "fill",
    } as const;
    for (const hesitant of [false, true])
      await t.test(
        `US-308 a short-form run through the real agent-worker stores one plan and its undoable steps, ${hesitant ? "with" : "without"} cleanup`,
        async () => {
          const f = await highlightFixture(hesitant),
            { id, result, renders } = await runThroughWorker(
              f,
              shortFormConfiguration("A 30-second Reel about pricing"),
              reel,
            ),
            // One call per clip. The third hesitation would leave less than 27 seconds.
            cuts = hesitant ? 2 : 0;
          assert.deepEqual(
            [result.state, result.stopReason, result.checkpoint, renders],
            ["Completed", null, 3 + cuts, 1],
          );
          const { snapshot, state_sha256 } = await storedTimeline(f),
            { width, height, durationUs } = snapshot.composition;
          assert.deepEqual([width, height], [1080, 1920]);
          assert(Math.abs(Number(durationUs) - 30_000_000) <= 3_000_000, durationUs);
          assert.equal(Timeline.restore(snapshot).captionsV1.length, 1);
          const audio = { stage: "audio", reason: "tool_unavailable" } as const,
            planned = hesitant
              ? [audio]
              : [{ stage: "cleanup", reason: "evidence_unavailable" } as const, audio];
          const { plan } = (
            await pool.query<{ plan: EditPlanV1_3 }>(
              "SELECT plan FROM agent_loop_sessions WHERE run_id=$1",
              [id],
            )
          ).rows[0]!;
          assert.deepEqual(
            [plan.schemaVersion, plan.constraints.platform, plan.skipped],
            ["1.3.0", "reels", planned],
          );
          // The run view says what was left out, also after the plan was stored.
          assert.deepEqual(
            (await planningOf(f, id)).skippedStages,
            hesitant ? [...planned, { stage: "cleanup", reason: "length_limit" }] : planned,
          );
          const steps = (
            await pool.query<{ tool_name: string; outcome: string; commands: unknown[] }>(
              "SELECT tool_name,outcome,commands FROM agent_steps WHERE run_id=$1 ORDER BY ordinal",
              [id],
            )
          ).rows;
          assert.deepEqual(
            steps.map((s) => [s.tool_name, s.outcome]),
            [
              "editing.select-highlights",
              ...Array.from({ length: cuts }, () => "editing.remove-ranges"),
              "editing.reframe-video",
              "editing.add-caption",
            ].map((tool) => [tool, "succeeded"]),
          );
          const page = await runs.export(owner, f.project, id, undefined, 100);
          assert(AgentExportSchema.safeParse(page).success);
          assert.equal(page.nextCursor, null);
          // The export has no spoken word. Replay takes them from the pinned analysis.
          const { segments, durationUs: sourceUs } = highlightTranscript(hesitant),
            words = segments.flatMap((x) => x.words),
            text = JSON.stringify(page);
          for (const word of words) assert(!text.includes(`:${JSON.stringify(word.text)}`));
          assert.throws(() => replayAgentCommands(f.snapshot, [page]), AgentError);
          const document = contentHash(
            (
              await pool.query("SELECT document FROM media_analyses WHERE project_id=$1", [
                f.project,
              ])
            ).rows[0]!.document,
          );
          const replayed = replayAgentCommands(f.snapshot, [page], (pin) =>
            pin.documentSha256 === document
              ? {
                  version: "1.2.0",
                  durationUs: sourceUs,
                  words: words.map((w) => ({ ...w, confidence: null })),
                }
              : undefined,
          );
          assert.equal(contentHash(replayed.toSnapshot()), state_sha256);
          const waited = page.events.find((e) => e.kind === "render_result");
          assert(waited?.schemaVersion === "1.1.0" && typeof waited.renderWaitMs === "number");
          const bus = new CommandBus(Timeline.restore(f.snapshot));
          for (const { commands } of steps)
            for (const command of commands) bus.apply(parseCommand(command));
          assert.equal(contentHash(bus.timeline.toSnapshot()), state_sha256);
          while (bus.canUndo) bus.undo();
          assert.equal(contentHash(bus.timeline.toSnapshot()), f.hash);
        },
      );
    await t.test(
      "QA-414-1 a creator asks for music in the run request, and the real agent-worker saves the bed and its credit",
      async () => {
        const track = {
          id: newAgentId(),
          name: "Paper Kite",
          license_id: "CC-BY-4.0",
          attribution: "Paper Kite by Ada Example, CC BY 4.0",
          content_sha256: contentHash(newAgentId()),
        };
        await pool.query(
          `INSERT INTO assets(id,category,name,tags,bpm,moods,license_kind,license_id,license_url,attribution,
                     source_name,source_url,trust_level,content_sha256,storage_key,mime_type,byte_size,duration_us,
                     loop_start_us,loop_end_us,audio_codec,sample_rate,audio_channels,validator,created_at)
                   VALUES($1,'music',$2,'{}',100,'{dreamy}','spdx',$3,'https://creativecommons.org/licenses/by/4.0/',$4,
                     'Example Library','https://example.com/paper-kite','curated',$5,'assets/sha256/'||$5||'.m4a',
                     'audio/mp4',1000,24000000,0,19200000,'aac',48000,2,'test',0)`,
          Object.values(track),
        );
        const config = shortFormConfiguration("Make a video about pricing", null),
          body = (f: AgentFixture, more: object = {}) => ({
            idempotencyKey: newAgentId(),
            timelineId: f.id,
            stateSha256: f.hash,
            targetPlatform: "reels",
            targetDurationUs: "30000000",
            ...more,
          }),
          /** The request over HTTP, then the shipped worker with the recorded replies. */
          finish = (f: AgentFixture, asked: object) =>
            runThroughWorker(
              f,
              async (model) => {
                const response = await post(`/${f.project}/agent-runs`, asked);
                assert.equal(response.status, 201);
                const run = AgentRunSchema.parse(await response.json());
                await runs.enableControlledReplay(
                  owner,
                  f.project,
                  run.id,
                  config,
                  contentHash(model.capabilities),
                );
                return run;
              },
              reel,
            ),
          stepsOf = async (id: string) =>
            (
              await pool.query<{
                tool_name: string;
                tool_version: string;
                outcome: string;
                commands: { type: string; schemaVersion: number }[] | null;
              }>(
                "SELECT tool_name,tool_version,outcome,commands FROM agent_steps WHERE run_id=$1 ORDER BY ordinal",
                [id],
              )
            ).rows,
          creditsOf = async (f: AgentFixture) =>
            (
              await pool.query(
                "SELECT asset_id AS id,name,license_id,attribution,content_sha256 FROM project_asset_credits WHERE project_id=$1",
                [f.project],
              )
            ).rows,
          configurationOf = async (id: string) =>
            (
              await pool.query<{ configuration: LoopConfiguration }>(
                "SELECT configuration FROM agent_loop_sessions WHERE run_id=$1",
                [id],
              )
            ).rows[0]!.configuration;

        const f = await highlightFixture(false, true),
          asked = body(f, { targetMusicMood: "dreamy" }),
          { id, result, renders } = await finish(f, asked);
        assert.deepEqual(
          [result.state, result.stopReason, result.checkpoint, renders],
          ["Completed", null, 4, 1],
        );
        // The choice is part of the stored request: the same key cannot ask for something else.
        for (const [other, status] of [
          [asked, 201],
          [{ ...asked, targetMusicMood: "calm" }, 409],
          [{ ...asked, targetMusicMood: undefined }, 409],
          [body(f, { targetMusicMood: "polka" }), 400],
          [body(f, { targetMusicMood: "Paper Kite" }), 400],
          [body(f, { targetMusicMood: "calm", targetPlatform: undefined }), 400],
        ] as const)
          assert.equal((await post(`/${f.project}/agent-runs`, other)).status, status);
        for (const change of ["'calm'", "NULL"])
          await assert.rejects(
            pool.query(`UPDATE agent_runs SET target_music_mood=${change} WHERE id=$1`, [id]),
            /Agent run target is immutable/,
          );
        const stored = await configurationOf(id);
        assert(stored.schemaVersion === "1.3.0");
        assert.deepEqual(stored.shortForm.target, {
          platform: "reels",
          durationUs: "30000000",
          musicMood: "dreamy",
        });
        assert.deepEqual(stored.requiredCapabilities, [...config.requiredCapabilities, "music"]);

        // The exact tool ran last, once, and proposed one command.
        const steps = await stepsOf(id),
          last = steps.at(-1)!;
        assert.deepEqual(
          steps.map((s) => `${s.tool_name}@${s.tool_version} ${s.outcome}`),
          [
            "editing.select-highlights@1.0.0 succeeded",
            "editing.reframe-video@1.0.0 succeeded",
            "editing.add-caption@1.0.0 succeeded",
            "editing.select-music@1.0.0 succeeded",
          ],
        );
        assert.deepEqual(
          last.commands!.map((c) => [c.type, c.schemaVersion]),
          [["AddMusic", 5]],
        );

        // The saved bed covers the video, is ducked under the speech and has its credit row.
        const { snapshot, state_sha256 } = await storedTimeline(f),
          mix = snapshot.audioMixV1!,
          bed = snapshot.tracks.find((t) => t.id === mix.music!.trackId)!.clips,
          end = (clip: (typeof bed)[number]) =>
            BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint);
        assert.ok(bed.length > 1 && bed.every((clip) => clip.sourceId === track.id));
        assert.equal(bed[0]!.timelineStartUs, "0");
        for (const [n, clip] of bed.slice(1).entries())
          assert.equal(end(bed[n]!), BigInt(clip.timelineStartUs));
        assert.equal(String(end(bed.at(-1)!)), snapshot.composition.durationUs);
        assert.deepEqual(await creditsOf(f), [track]);

        // The run can be replayed from its export, and no text of the asset pack is in it.
        const page = await runs.export(owner, f.project, id, undefined, 100);
        assert(AgentExportSchema.safeParse(page).success);
        for (const text of [track.name, track.attribution, "Example Library"])
          assert.ok(!JSON.stringify(page).includes(text));
        const document = contentHash(
            (
              await pool.query("SELECT document FROM media_analyses WHERE project_id=$1", [
                f.project,
              ])
            ).rows[0]!.document,
          ),
          { segments, durationUs } = highlightTranscript(),
          replayed = replayAgentCommands(f.snapshot, [page], (pin) =>
            pin.documentSha256 === document
              ? {
                  version: "1.2.0",
                  durationUs,
                  words: segments.flatMap((s) => s.words).map((w) => ({ ...w, confidence: null })),
                }
              : undefined,
          );
        assert.equal(contentHash(replayed.toSnapshot()), state_sha256);
        const bus = new CommandBus(Timeline.restore(f.snapshot));
        for (const { commands } of steps)
          for (const command of commands!) bus.apply(parseCommand(command));
        assert.equal(contentHash(bus.timeline.toSnapshot()), state_sha256);
        while (bus.canUndo) bus.undo();
        assert.equal(contentHash(bus.timeline.toSnapshot()), f.hash);

        // Off by default: the same request without a mood gets no tool, no bed and no credit.
        const plain = await highlightFixture(false, true),
          silent = await finish(plain, body(plain));
        assert.equal(silent.result.state, "Completed");
        assert.deepEqual((await configurationOf(silent.id)).requiredCapabilities, [
          ...config.requiredCapabilities,
        ]);
        assert.ok(!(await stepsOf(silent.id)).some((s) => /music/.test(s.tool_name)));
        assert.equal((await storedTimeline(plain)).snapshot.audioMixV1, undefined);
        assert.deepEqual(await creditsOf(plain), []);

        // No track of this mood, or no speech evidence to duck under: the video is finished
        // without music, and the run view says so.
        for (const [heard, musicMood, reason] of [
          [true, "tense", "tool_rejected"],
          [false, "dreamy", "evidence_unavailable"],
        ] as const) {
          const without = await highlightFixture(false, heard),
            run = await finish(without, body(without, { targetMusicMood: musicMood }));
          assert.deepEqual([run.result.state, run.renders], ["Completed", 1]);
          assert.deepEqual(
            (await planningOf(without, run.id)).skippedStages!.filter((s) => s.stage === "music"),
            [{ stage: "music", reason }],
          );
          assert.equal((await storedTimeline(without)).snapshot.audioMixV1, undefined);
          assert.deepEqual(await creditsOf(without), []);
        }

        // QA-413-2: the takedown comes after the tool succeeded and before its bed is saved.
        await pool.query(
          `CREATE FUNCTION test_takedown() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM assets WHERE id='${track.id}'; RETURN NULL; END; $$;
                   CREATE TRIGGER test_takedown AFTER UPDATE ON tool_executions FOR EACH ROW
                     WHEN (NEW.tool_name='editing.select-music' AND NEW.outcome='succeeded') EXECUTE FUNCTION test_takedown()`,
        );
        try {
          const late = await highlightFixture(false, true),
            run = await finish(late, body(late, { targetMusicMood: "dreamy" }));
          assert.deepEqual([run.result.state, run.renders], ["Completed", 1]);
          assert.equal((await stepsOf(run.id)).at(-1)!.outcome, "failed");
          assert.equal((await storedTimeline(late)).snapshot.audioMixV1, undefined);
          assert.deepEqual(await creditsOf(late), []);
        } finally {
          await pool.query(
            "DROP TRIGGER test_takedown ON tool_executions; DROP FUNCTION test_takedown()",
          );
        }
        assert.deepEqual(await creditsOf(f), [track]);
      },
    );
    await t.test(
      "US-413 a creator asks for B-roll in the run request, and the real agent-worker saves licensed footage on an overlay track, after the hook, with its credit",
      async () => {
        const footage = (name: string, trust: string, topic: string) => ({
          id: newAgentId(),
          name,
          attribution: `${name} by Ada Example, CC BY 4.0`,
          trust_level: trust,
          content_sha256: contentHash(newAgentId()),
          topic,
        });
        // The untrusted clip fits as well as the curated one, and is older.
        const stranger = footage("Unreviewed Oven", "untrusted", "bread"),
          oven = footage("Bakery Oven", "curated", "bread"),
          model = { name: "recorded-text", revision: "1".repeat(40) },
          picture = { name: "recorded-picture", revision: "2".repeat(40) },
          /** Recorded vectors in place of the models of the AI worker. */
          vector = (text: string) => (/bread|loaf|loses|baking/.test(text) ? "[1,0,0]" : "[0,0,1]");
        for (const [createdAt, clip] of [stranger, oven].entries()) {
          await pool.query(
            `INSERT INTO assets(id,category,name,tags,license_kind,license_id,license_url,attribution,
                       source_name,source_url,trust_level,content_sha256,storage_key,mime_type,byte_size,duration_us,
                       width,height,video_codec,validator,created_at)
                     VALUES($1,'broll',$2,'{}','spdx','CC-BY-4.0','https://creativecommons.org/licenses/by/4.0/',$3,
                       'Example Library','https://example.com/oven',$4,$5,'assets/sha256/'||$5||'.mp4',
                       'video/mp4',1000,6000000,1920,1080,'h264','test',$6)`,
            [
              clip.id,
              clip.name,
              clip.attribution,
              clip.trust_level,
              clip.content_sha256,
              createdAt,
            ],
          );
          for (const [kind, by] of [
            ["text", model],
            ["image", picture],
          ] as const)
            await pool.query(
              `INSERT INTO asset_embeddings(asset_id,kind,model,revision,embedding,created_at)
                       VALUES($1,$2,$3,$4,$5::vector,0)`,
              [clip.id, kind, by.name, by.revision, vector(clip.topic)],
            );
        }
        const searched: string[] = [];
        /** Answers each query as the AI worker does, while `work` runs. */
        const answering = async <T>(work: () => Promise<T>): Promise<T> => {
          let ended = false;
          const answers = (async () => {
            while (!ended) {
              const { rows } = await pool.query<{ id: string; text: string }>(
                "SELECT id::text,text FROM asset_search_queries WHERE text IS NOT NULL",
              );
              for (const { id, text } of rows) {
                searched.push(text);
                await pool.query(
                  `UPDATE asset_search_queries SET text=NULL,text_model=$2,text_revision=$3,text_embedding=$6::vector,
                             image_model=$4,image_revision=$5,image_embedding=$6::vector WHERE id=$1`,
                  [id, model.name, model.revision, picture.name, picture.revision, vector(text)],
                );
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          })();
          try {
            return await work();
          } finally {
            ended = true;
            await answers;
          }
        };
        const config = shortFormConfiguration("Make a video about pricing", null),
          body = (f: AgentFixture, more: object = {}) => ({
            idempotencyKey: newAgentId(),
            timelineId: f.id,
            stateSha256: f.hash,
            targetPlatform: "reels",
            targetDurationUs: "30000000",
            ...more,
          }),
          /** The request over HTTP, then the shipped worker with the recorded replies. */
          finish = (f: AgentFixture, asked: object) =>
            answering(() =>
              runThroughWorker(
                f,
                async (planner) => {
                  const response = await post(`/${f.project}/agent-runs`, asked);
                  assert.equal(response.status, 201);
                  const run = AgentRunSchema.parse(await response.json());
                  await runs.enableControlledReplay(
                    owner,
                    f.project,
                    run.id,
                    config,
                    contentHash(planner.capabilities),
                  );
                  return run;
                },
                reel,
              ),
            ),
          stepsOf = async (id: string) =>
            (
              await pool.query<{
                tool_name: string;
                outcome: string;
                commands: { type: string; schemaVersion: number }[] | null;
              }>(
                "SELECT tool_name,outcome,commands FROM agent_steps WHERE run_id=$1 ORDER BY ordinal",
                [id],
              )
            ).rows,
          creditsOf = async (f: AgentFixture) =>
            (
              await pool.query(
                "SELECT asset_id AS id,name,license_id,attribution,content_sha256 FROM project_asset_credits WHERE project_id=$1",
                [f.project],
              )
            ).rows;

        const f = await highlightFixture(false, false, true),
          asked = body(f, { targetBroll: true }),
          { id, result, renders } = await finish(f, asked);
        assert.deepEqual(
          [result.state, result.stopReason, result.checkpoint, renders],
          ["Completed", null, 4, 1],
        );
        for (const [other, status] of [
          [asked, 201],
          [{ ...asked, targetBroll: undefined }, 409],
          [{ ...asked, targetBroll: false }, 409],
          [body(f, { targetBroll: "true" }), 400],
          [body(f, { targetBroll: "Bakery Oven" }), 400],
          [body(f, { targetBroll: true, targetPlatform: undefined }), 400],
        ] as const)
          assert.equal((await post(`/${f.project}/agent-runs`, other)).status, status);
        await assert.rejects(
          pool.query("UPDATE agent_runs SET target_broll=NULL WHERE id=$1", [id]),
          /Agent run target is immutable/,
        );
        const steps = await stepsOf(id);
        assert.deepEqual(
          steps.map((s) => `${s.tool_name} ${s.outcome}`),
          [
            "editing.select-highlights succeeded",
            "editing.reframe-video succeeded",
            "editing.add-caption succeeded",
            "editing.insert-broll succeeded",
          ],
        );
        assert.deepEqual(
          steps.at(-1)!.commands!.map((c) => [c.type, c.schemaVersion]),
          [["AddBroll", 9]],
        );

        // Acceptance 1: only on the overlay track, and never in the hook.
        const { snapshot, state_sha256 } = await storedTimeline(f),
          { trackId, hookEndUs } = snapshot.brollV1!,
          shows = (track: (typeof snapshot.tracks)[number]) =>
            track.clips.some((clip) => clip.sourceId === oven.id || clip.sourceId === stranger.id),
          track = snapshot.tracks.find((t) => t.id === trackId)!;
        assert.deepEqual(snapshot.tracks.filter(shows), [track]);
        assert.equal(track.kind, "overlay");
        assert.ok(BigInt(hookEndUs) >= 3_000_000n);
        assert.ok(track.clips.length > 0);
        for (const clip of track.clips) {
          const lengthUs = BigInt(clip.outPoint) - BigInt(clip.inPoint);
          assert.equal(clip.sourceId, oven.id);
          assert.ok(BigInt(clip.timelineStartUs) >= BigInt(hookEndUs));
          assert.ok(lengthUs >= 2_000_000n && lengthUs <= 4_000_000n);
        }
        // Acceptance 2: the license and the credit are recorded with the project.
        assert.deepEqual(await creditsOf(f), [
          {
            id: oven.id,
            name: oven.name,
            license_id: "CC-BY-4.0",
            attribution: oven.attribution,
            content_sha256: oven.content_sha256,
          },
        ]);

        // The preview may read the file of this project, and no other file of the registry.
        const previewed = (at: string, asset: string) =>
            new PostgresCreditedFootage(pool).storageKey(projectId(at), mediaAssetId(asset)),
          elsewhere = await fixture();
        assert.equal(
          await previewed(f.project, oven.id),
          `assets/sha256/${oven.content_sha256}.mp4`,
        );
        assert.equal(await previewed(f.project, stranger.id), null);
        assert.equal(await previewed(elsewhere.project, oven.id), null);

        // The words of the speaker are gone from the search, and reached no other place.
        assert.ok(searched.length > 0);
        assert.equal((await pool.query("SELECT 1 FROM asset_search_queries")).rowCount, 0);
        const jobs = await pool.query<{ payload: unknown }>(
          "SELECT payload FROM jobs WHERE job_type='asset.embed-query.v1' AND subject_id=$1",
          [f.project],
        );
        assert.ok(jobs.rows.length > 0);
        for (const { payload } of jobs.rows) assert.deepEqual(payload, { schemaVersion: 1 });

        // The run can be replayed from its export and undone.
        const page = await runs.export(owner, f.project, id, undefined, 100);
        assert(AgentExportSchema.safeParse(page).success);
        for (const text of [oven.name, oven.attribution, "Example Library", ...searched])
          assert.ok(!JSON.stringify(page).includes(text));
        const bus = new CommandBus(Timeline.restore(f.snapshot));
        for (const { commands } of steps)
          for (const command of commands!) bus.apply(parseCommand(command));
        assert.equal(contentHash(bus.timeline.toSnapshot()), state_sha256);
        while (bus.canUndo) bus.undo();
        assert.equal(contentHash(bus.timeline.toSnapshot()), f.hash);

        // QA-413-2: a takedown that is not committed yet. The search, the authority and the
        // credit trigger still see the footage, and the run waits before it saves the clip.
        const late = await highlightFixture(false, false, true),
          takedown = await pool.connect();
        let finishing: ReturnType<typeof finish> | undefined;
        try {
          await takedown.query("BEGIN");
          await takedown.query("DELETE FROM assets WHERE id=$1", [oven.id]);
          finishing = finish(late, body(late, { targetBroll: true }));
          finishing.catch(() => undefined);
          await until(
            async () =>
              (
                await pool.query(
                  `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                             AND wait_event_type='Lock' AND query LIKE '%FOR SHARE OF a%'`,
                )
              ).rowCount === 1,
            20_000,
          );
          await takedown.query("COMMIT");
        } finally {
          await takedown.query("ROLLBACK");
          takedown.release();
          await finishing?.catch(() => undefined);
        }
        const { id: lateId, result: finished, renders: rendered } = await finishing;
        assert.deepEqual(
          [finished.state, finished.stopReason, finished.checkpoint, rendered],
          ["Completed", null, 3, 1],
        );
        assert.deepEqual(
          (
            await pool.query(
              `SELECT s.outcome AS step,s.commands,e.outcome AS tool FROM agent_steps s
                         JOIN tool_executions e ON e.id=s.receipt_id
                       WHERE s.run_id=$1 AND s.tool_name='editing.insert-broll'`,
              [lateId],
            )
          ).rows,
          [{ step: "failed", commands: null, tool: "succeeded" }],
        );
        assert.deepEqual(
          (await planningOf(late, lateId)).skippedStages!.filter((s) => s.stage === "broll"),
          [{ stage: "broll", reason: "tool_rejected" }],
        );
        const saved = (await storedTimeline(late)).snapshot;
        assert.equal(saved.brollV1, undefined);
        assert.ok(!saved.sources.some((s) => s.id === oven.id));
        assert.deepEqual(await creditsOf(late), []);
        assert(
          AgentExportSchema.safeParse(
            await runs.export(owner, late.project, lateId, undefined, 100),
          ).success,
        );

        // The only footage that is left and fits has no review: the video is finished without
        // B-roll, and the run view says so.
        const without = await highlightFixture(false, false, true),
          run = await finish(without, body(without, { targetBroll: true }));
        assert.deepEqual([run.result.state, run.renders], ["Completed", 1]);
        assert.deepEqual(
          (await planningOf(without, run.id)).skippedStages!.filter((s) => s.stage === "broll"),
          [{ stage: "broll", reason: "tool_rejected" }],
        );
        assert.equal((await storedTimeline(without)).snapshot.brollV1, undefined);
        assert.deepEqual(await creditsOf(without), []);
        // A takedown keeps the credit of the video that already has the footage.
        assert.equal((await creditsOf(f)).length, 1);
        assert.equal(await previewed(f.project, oven.id), null);
      },
    );
    /** A worker for short-form runs that this test drives itself. */
    const shortFormWorker = async (f: AgentFixture, model: LanguageModel) => {
      const deps = await compose(f, model),
        evidence = new PostgresCaptionEvidence(pool),
        registry = registerHighlightTools(
          registerEditingTools(new ToolRegistry(), deps.authority, undefined, evidence),
          deps.authority,
          evidence,
        );
      registerCaptionTools(registry, deps.authority, evidence);
      registerReframeTool(registry, deps.authority, {
        read: async () => assert.fail("no subject track exists"),
      });
      const source = new PostgresAgentContextSource(pool, registry, {
        pins: [
          { name: "editing.select-highlights", version: "1.0.0" },
          { name: "editing.remove-ranges", version: "1.0.0" },
          { name: "editing.reframe-video", version: "1.0.0" },
          { name: "editing.add-caption", version: "1.0.0" },
        ],
        creativity: ["balanced"],
      });
      return { ...deps, registry, source, evidence };
    };
    const expireLease = (id: string) =>
      pool.query(
        "UPDATE agent_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
        [id],
      );
    const feedbackEvents = async (id: string) =>
      (
        await pool.query(
          "SELECT 1 FROM agent_events WHERE run_id=$1 AND event->>'kind'='planning_feedback'",
          [id],
        )
      ).rowCount;
    for (const [name, stop, outputTokens, legacy] of [
      ["tokens", "TOKEN_BUDGET", 10_000_000, false],
      ["cost", "COST_BUDGET", 3 * 1024 + 1, false],
      ["cost, stored by an older build", "COST_BUDGET", 3 * 1024 + 1, true],
    ] as const)
      await t.test(
        `QA-PRELLM-R2-1 a valid reply above its reservation stops the run after two restarts: ${name}`,
        async () => {
          const f = await highlightFixture(),
            base = shortFormConfiguration("A 30-second Reel about pricing"),
            config = {
              ...base,
              limits: { ...base.limits, reservedCostMicros: 1_000_000 },
            },
            honest = highlightModel(f.snapshot, reel).model,
            // One micro for each output token. A call reserves three times 1024 of them.
            capabilities = {
              ...honest.capabilities,
              pricing: {
                ...honest.capabilities.pricing!,
                inputMicrosPerMillionTokens: 0,
                outputMicrosPerMillionTokens: 1_000_000,
              },
            };
          let asked = 0;
          const model: LanguageModel = {
              ...honest,
              capabilities,
              structured: async (request, signal) => {
                asked++;
                const reply = await honest.structured(request, signal);
                return {
                  ...reply,
                  receipt: {
                    ...reply.receipt,
                    profileSha256: contentHash(capabilities),
                    usage: { ...reply.receipt.usage, outputTokens },
                  },
                };
              },
            },
            deps = await shortFormWorker(f, model),
            run = await enable(f, model, config);
          /** The worker is lost after the reply is stored and before the run is stopped. */
          class Lost extends PostgresAgentRuns {
            override async finishModelCall(
              ...[lease, audit, result]: Parameters<PostgresAgentRuns["finishModelCall"]>
            ): Promise<void> {
              const { budgetStop, ...unmarked } = audit;
              assert.equal(budgetStop, stop);
              assert.equal(result, null);
              // The store keeps no reply next to a stop, and no token overrun without one.
              await assert.rejects(super.finishModelCall(lease, audit, reel), {
                code: "invalid_input",
              });
              if (stop === "TOKEN_BUDGET")
                await assert.rejects(super.finishModelCall(lease, unmarked, reel), {
                  code: "invalid_input",
                });
              if (legacy) await super.finishModelCall(lease, unmarked, reel);
              else await super.finishModelCall(lease, audit, result);
            }
            override async planningStop(): Promise<void> {
              throw new AgentError("fenced");
            }
          }
          const drive = (store: PostgresAgentRuns) =>
              runControlledAgentLoop(
                { ...deps, runs: store },
                run.id,
                new AbortController().signal,
              ),
            rows = async () =>
              (
                await pool.query<{
                  outcome: string;
                  stop: string | null;
                  kept: boolean;
                  tokens: string;
                }>(
                  "SELECT outcome,audit->>'budgetStop' AS stop,validated_result IS NOT NULL AS kept,audit->'receipt'->'usage'->>'outputTokens' AS tokens FROM agent_model_calls WHERE run_id=$1",
                  [run.id],
                )
              ).rows,
            stored = [
              {
                outcome: "succeeded",
                stop: legacy ? null : stop,
                kept: legacy,
                tokens: String(outputTokens),
              },
            ];
          for (let worker = 0; worker < 2; worker++) {
            await assert.rejects(drive(new Lost(pool, permit)), { code: "fenced" });
            assert.deepEqual(await rows(), stored);
            await expireLease(run.id);
          }
          if (!legacy) {
            const lease = (await runs.claim(run.id))!,
              [call] = await runs.modelCalls(lease);
            assert.equal(await runs.validatedModelResult(lease, call!.requestSha256), null);
            // Nobody can take the stop back.
            await assert.rejects(
              pool.query("UPDATE agent_model_calls SET audit=audit-'budgetStop' WHERE run_id=$1", [
                run.id,
              ]),
            );
            await expireLease(run.id);
          }
          await drive(runs);
          const result = await runs.get(owner, f.project, run.id);
          assert.deepEqual(
            [result.state, result.planning?.stopReason, result.checkpoint],
            ["Failed", stop, 0],
          );
          assert.deepEqual(await rows(), stored);
          assert.equal(asked, 1);
          assert.equal(deps.starts(), 0);
          assert.equal(await feedbackEvents(run.id), 0);
          assert.equal((await storedTimeline(f)).state_sha256, f.hash);
          // The owner sees in the audit why the reply was not used.
          const { events } = await runs.audit(owner, f.project, run.id, undefined, 100);
          assert.deepEqual(
            events.flatMap((e) =>
              e.kind === "model_result" && e.schemaVersion === "1.1.0"
                ? [[e.model?.outcome, e.model?.budgetStop]]
                : [],
            ),
            [["succeeded", legacy ? undefined : stop]],
          );
        },
      );
    await t.test(
      "QA-PRELLM-R2-3 a failed reading and its feedback event are stored together",
      async () => {
        const f = await highlightFixture(),
          malformed = highlightModel(f.snapshot, "It is a Reel." as never).model,
          deps = await shortFormWorker(f, malformed),
          run = await enable(
            f,
            malformed,
            shortFormConfiguration("A 30-second Reel about pricing"),
          );
        /** The worker is lost right after the reply is stored. */
        class Lost extends PostgresAgentRuns {
          override async finishModelCall(
            ...result: Parameters<PostgresAgentRuns["finishModelCall"]>
          ): Promise<void> {
            await super.finishModelCall(...result);
            throw new AgentError("fenced");
          }
        }
        await assert.rejects(
          runControlledAgentLoop(
            { ...deps, runs: new Lost(pool, permit) },
            run.id,
            new AbortController().signal,
          ),
          { code: "fenced" },
        );
        assert.equal(await feedbackEvents(run.id), 1);
        await expireLease(run.id);
        const { id, result } = await runThroughWorker(f, async () => run, reel);
        assert.deepEqual([result.state, result.stopReason], ["Completed", null]);
        assert.equal(await feedbackEvents(id), 1);
      },
    );
    await t.test(
      "QA-PRELLM-1 the ledger keeps what a warning was for, and a resumed short-form run asks nothing again",
      async () => {
        const f = await highlightFixture(),
          config = shortFormConfiguration("A 30-second Reel about pricing");
        await new PostgresCreativeMemoryStore(pool).record({
          projectId: f.project,
          actorId: owner,
          timelineId: null,
          executionId: null,
          origin: "user_settings",
          change: { aspectRatio: "16:9" },
        });
        // The first reading is valid. The answer to the warning is not.
        const honest = highlightModel(f.snapshot, reel).model,
          malformed = highlightModel(f.snapshot, "It is a Reel." as never).model;
        let asked = 0;
        const model: LanguageModel = {
          ...honest,
          structured: (request, signal) =>
            (asked++ ? malformed : honest).structured(request, signal),
        };
        const deps = await shortFormWorker(f, model),
          run = await enable(f, model, config);
        /** The worker is lost right before it stores the plan. */
        class Lost extends PostgresAgentRuns {
          override async commitPlan(): Promise<void> {
            throw new AgentError("fenced");
          }
        }
        await assert.rejects(
          runControlledAgentLoop(
            { ...deps, runs: new Lost(pool, permit) },
            run.id,
            new AbortController().signal,
          ),
          AgentError,
        );
        const calls = async () =>
            (
              await pool.query<{
                purpose: string | null;
                outcome: string;
                failure: string;
              }>(
                "SELECT audit->>'purpose' AS purpose,outcome,audit->>'failure' AS failure FROM agent_model_calls WHERE run_id=$1 ORDER BY ordinal",
                [run.id],
              )
            ).rows,
          stopped = [
            { purpose: "reading", outcome: "succeeded", failure: null },
            { purpose: "warning", outcome: "failed", failure: "invalid_response" },
          ];
        assert.deepEqual(await calls(), stopped);
        assert.equal(asked, 2);
        await expireLease(run.id);
        // The ledger itself refuses a reading without a purpose, and another purpose at the end.
        const lease = (await runs.claim(run.id))!,
          [first] = await runs.modelCalls(lease),
          { purpose: _purpose, ...unnamed } = first!,
          next = {
            ...unnamed,
            callId: newAgentId(),
            ordinal: 2,
            outcome: "running" as const,
            receipt: null,
          };
        await assert.rejects(runs.beginModelCall(lease, next), { code: "conflict" });
        assert.deepEqual(await calls(), stopped);
        await expireLease(run.id);
        const { id, result, requests } = await runThroughWorker(f, async () => run, reel);
        assert.deepEqual([result.state, result.stopReason], ["Completed", null]);
        const all = await calls(),
          scores = all.slice(2);
        assert.deepEqual(all.slice(0, 2), stopped);
        // Every request of the second worker was a score.
        assert.equal(scores.length, requests);
        assert.ok(scores.every((c) => c.purpose === null && c.outcome === "succeeded"));
        const { plan } = (
          await pool.query<{ plan: EditPlanV1_3 }>(
            "SELECT plan FROM agent_loop_sessions WHERE run_id=$1",
            [id],
          )
        ).rows[0]!;
        assert.deepEqual(plan.warning, {
          call: 1,
          selectedCall: 0,
          rejected: "reply_invalid",
        });
        assert.equal(plan.output.aspect, "9:16");
        // The public audit has the purpose as well.
        const { events } = await runs.audit(owner, f.project, id, undefined, 100);
        assert.deepEqual(
          events.flatMap((e) =>
            e.kind === "model_result" && e.schemaVersion === "1.1.0" && e.model?.purpose
              ? [[e.model.purpose, e.model.outcome]]
              : [],
          ),
          [
            ["reading", "succeeded"],
            ["warning", "failed"],
          ],
        );
      },
    );
    await t.test(
      "US-415 a revision through the real agent-worker is one version and one undo, and a stale state is a conflict",
      async () => {
        const f = await highlightFixture(true),
          versions = new PostgresTimelineVersions(pool),
          body = (request: string, stateSha256 = f.hash) => ({
            idempotencyKey: newAgentId(),
            timelineId: f.id,
            stateSha256,
            revision: { request, creativity: "balanced" },
          }),
          stored = async () =>
            (
              await pool.query<{ version: number; kind: string }>(
                "SELECT version,kind FROM editing_timeline_versions WHERE timeline_id=$1 ORDER BY version",
                [f.id],
              )
            ).rows,
          first = await stored();
        // This server has no planner, so the request is refused and none of it is stored.
        const refused = await post(`/${f.project}/agent-runs`, body("Remove the ending"));
        assert.equal(refused.status, 503);
        assert.equal(((await refused.json()) as { code: string }).code, "PLANNER_NOT_CONFIGURED");
        assert.equal(
          (await pool.query("SELECT 1 FROM agent_runs WHERE project_id=$1", [f.project])).rowCount,
          0,
        );

        const admit = (model: LanguageModel) =>
          new PostgresAgentRuns(pool, permit, {
            profileSha256: contentHash(model.capabilities),
          });
        let model: LanguageModel | undefined;
        const { id, result, requests, renders } = await runThroughWorker(
          f,
          async (used) => {
            model = used;
            const input = body("Remove the part about the coffee machine"),
              run = await admit(used).start(owner, f.project, input, newAgentId());
            // The same key gives the same run, and another request with it is a conflict.
            assert.equal(
              (await admit(used).start(owner, f.project, input, newAgentId())).id,
              run.id,
            );
            await assert.rejects(
              admit(used).start(
                owner,
                f.project,
                { ...input, revision: { ...input.revision, request: "Remove all of it" } },
                newAgentId(),
              ),
              { code: "conflict" },
            );
            return run;
          },
          {
            intent: "remove",
            reference: { kind: "topic", phrase: "coffee machine", which: "only" },
          },
        );
        assert.deepEqual(
          [result.state, result.stopReason, result.checkpoint, requests, renders],
          ["Completed", null, 1, 1, 1],
        );
        const revision = (await planningOf(f, id)).revision;
        assert.equal(revision?.change.kind, "removed");
        assert.match(revision!.summary.en, /It said “coffee”, “machine”\./);
        assert.match(revision!.summary.ar, /ورد فيه «coffee»، «machine»\./);

        const now = await storedTimeline(f);
        assert.notEqual(now.state_sha256, f.hash);
        assert.equal((await stored()).length, first.length + 1);

        // The state that the creator saw is gone, so nothing starts on it.
        await assert.rejects(
          admit(model!).start(
            owner,
            f.project,
            body("Remove the part about the bakery"),
            newAgentId(),
          ),
          { code: "conflict" },
        );
        assert.equal((await storedTimeline(f)).state_sha256, now.state_sha256);

        await versions.move(owner, projectId(f.project), f.id, now.state_sha256, {
          kind: "undo",
        });
        assert.deepEqual(await storedTimeline(f), {
          snapshot: f.snapshot,
          state_sha256: f.hash,
        });
      },
    );
    await t.test(
      "US-308 a duration above the platform cap stops in the real agent-worker, and the API states the cap",
      async () => {
        const f = await highlightFixture(),
          { id, result, requests, renders } = await runThroughWorker(
            f,
            shortFormConfiguration("A short Reel", {
              platform: "reels",
              durationUs: "120000000",
            }),
            reel,
          );
        assert.deepEqual(
          [result.state, result.planning?.stopReason, result.checkpoint],
          ["Failed", "CAPABILITY_UNAVAILABLE", 0],
        );
        assert.deepEqual([requests, renders], [0, 0]);
        assert.equal((await storedTimeline(f)).state_sha256, f.hash);
        const problem = (await planningOf(f, id)).refusal;
        assert.deepEqual(
          [problem?.type, problem?.status, problem?.maximumDurationUs],
          ["urn:editagent:problem:duration-above-cap", 422, "90000000"],
        );
        assert.match(problem!.detail, /90 seconds/);
        await assert.rejects(
          pool.query("UPDATE agent_loop_sessions SET refusal=NULL WHERE run_id=$1", [id]),
        );
      },
    );
    await t.test(
      "QA-PRELLM-R4-2 the target of a run wins over its text, and a run without one does nothing",
      async () => {
        const targeted = (seconds: number) =>
            shortFormConfiguration("Make a 61-second Reel. It must be exactly 61 seconds.", {
              platform: "tiktok",
              durationUs: `${seconds}000000`,
            }),
          capped = ["urn:editagent:problem:duration-above-cap", "61000000", "60000000"],
          unset = ["urn:editagent:problem:target-required", null, null];
        // Every reading would say 45 seconds. No refusal pays for one.
        for (const [start, refusal, platform] of [
          [targeted(61), capped, "tiktok"],
          ...[
            "Make a TikTok about pricing. Match the reference clip's duration.",
            "Make a TikTok about pricing. The finished video must be the length we agreed on.",
            "اصنع تيك توك عن التسعير. يجب أن تكون مدة الفيديو مثل مدة المقطع المرجعي.",
            "Make a 61-second TikTok.",
            "Make a 45-second TikTok.",
          ].map((text) => [shortFormConfiguration(text, null), unset, null] as const),
        ] as const) {
          const f = await highlightFixture(),
            { id, result, requests, renders } = await runThroughWorker(f, start, {
              ...reel,
              platform: "tiktok",
            });
          assert.deepEqual(
            [result.state, result.planning?.stopReason, result.checkpoint],
            ["Failed", "CAPABILITY_UNAVAILABLE", 0],
          );
          assert.deepEqual([requests, renders], [0, 0]);
          assert.equal((await storedTimeline(f)).state_sha256, f.hash);
          const problem = (await planningOf(f, id)).refusal;
          assert.deepEqual(
            [problem?.type, problem?.requestedDurationUs, problem?.maximumDurationUs],
            refusal,
          );
          assert.equal(problem?.platform, platform);
          for (const [table, column, value] of [
            ["agent_model_calls", "run_id", id],
            ["agent_steps", "run_id", id],
            ["tool_executions", "project_id", f.project],
            ["project_creative_memory", "project_id", f.project],
          ])
            assert.equal(
              (await pool.query(`SELECT 1 FROM ${table} WHERE ${column}=$1`, [value])).rowCount,
              0,
            );
        }
        const f = await highlightFixture(),
          {
            id: completed,
            result,
            renders,
          } = await runThroughWorker(f, targeted(45), {
            ...reel,
            platform: "tiktok",
            durationSeconds: 45,
          });
        assert.deepEqual([result.state, result.stopReason, renders], ["Completed", null, 1]);
        // The run records that its fields, and not the text, set the video.
        assert.deepEqual(
          (
            await pool.query(
              `SELECT r.target_platform,r.target_duration_us,s.configuration->'shortForm'->'target' AS target,
                         s.plan->>'targetDurationUs' AS planned FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id=r.id WHERE r.id=$1`,
              [completed],
            )
          ).rows,
          [
            {
              target_platform: "tiktok",
              target_duration_us: "45000000",
              target: { platform: "tiktok", durationUs: "45000000" },
              planned: "45000000",
            },
          ],
        );
        const { durationUs } = (await storedTimeline(f)).snapshot.composition;
        assert.ok(Number(durationUs) >= 40_500_000 && Number(durationUs) <= 49_500_000);
      },
    );
    await t.test(
      "QA-308-1 a render may outlive the model and tool deadline, and the audit has its wait",
      async () => {
        const f = await fixture(),
          deps = await compose(f),
          run = await enable(f, deps.model);
        let polls = 0;
        const render: AgentRenderPort = {
          ...deps.render,
          async inspect(project, id, signal) {
            if (++polls === 1)
              await pool.query("UPDATE agent_runs SET deadline_at_ms=created_at_ms WHERE id=$1", [
                run.id,
              ]);
            if (polls < 5) return { status: "pending" };
            return deps.render.inspect(project, id, signal);
          },
        };
        await runControlledAgentLoop({ ...deps, render }, run.id, new AbortController().signal);
        const result = await runs.get(owner, f.project, run.id);
        assert.deepEqual([result.state, result.stopReason], ["Completed", null]);
        const { events } = await runs.audit(owner, f.project, run.id, undefined, 100),
          waited = events.find((e) => e.kind === "render_result");
        assert(waited?.schemaVersion === "1.1.0" && waited.renderWaitMs! >= 400);
      },
    );
  },
);
