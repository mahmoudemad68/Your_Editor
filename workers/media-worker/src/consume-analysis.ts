import { randomBytes } from "node:crypto";
import path from "node:path";
import { PostgresAnalysis, type AnalysisConfiguration } from "@editagent/analysis-core";
import { createUuidV7, instant, type JobQueue } from "@editagent/domain";
import { ffmpegVersion } from "@editagent/media-core";
import { runNextJob, PostgresJobRepository } from "@editagent/job-queue";
import { recordError } from "@editagent/shared";
import { type Pool } from "pg";
import { ChildProcessJobSupervisor } from "./infrastructure/child-job-supervisor.js";

export async function consumeAnalysis(
  pool: Pool,
  queue: JobQueue,
  mediaQueue: string,
  signal: AbortSignal,
  configuration: AnalysisConfiguration,
  ffmpegPath: string,
): Promise<void> {
  const store = new PostgresAnalysis(pool);
  const deps = {
    jobs: new PostgresJobRepository(pool),
    queue,
    supervisor: {
      run: (
        envelope: Parameters<ChildProcessJobSupervisor["run"]>[0],
        handler: Parameters<ChildProcessJobSupervisor["run"]>[1],
        jobSignal: AbortSignal,
      ) =>
        new ChildProcessJobSupervisor().run(
          envelope,
          handler,
          AbortSignal.any([signal, jobSignal]),
        ),
    },
    now: () => instant(BigInt(Date.now())),
    newAttemptId: () => createUuidV7(Date.now(), randomBytes(10)),
  };
  let acoustic: { ffmpegVersion: string } | undefined;
  while (!signal.aborted) {
    try {
      await store.scheduleDerivations(queue, mediaQueue);
      await store.discover(configuration);
      // This process's own FFmpeg runs the acoustic jobs, so its version is known before dispatch.
      // Without it, requests wait: a receipt that cannot be checked must not trigger a rerun.
      acoustic ??= await ffmpegVersion(ffmpegPath, signal).then(
        (version) => ({ ffmpegVersion: version }),
        () => undefined,
      );
      if (acoustic) await store.reconcile(configuration, acoustic);
      await store.recover(queue);
      await store.recordMissingHashes();
      await runNextJob(deps, "media-analysis-v1-audio", {
        modulePath: path.join(__dirname, "handlers/analysis-audio.js"),
        exportName: "handleAudioAnalysis",
      });
    } catch (error) {
      recordError("analysis.consumer", error);
      /* Fixed retry; durable intents/results remain recoverable. */
    }
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, 250);
      signal.addEventListener("abort", end, { once: true });
    });
  }
}
