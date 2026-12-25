import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { analysisConfiguration } from "@editagent/analysis-core";
import { type JobQueue } from "@editagent/domain";
import { createServiceLogger } from "@editagent/shared";
import { type Pool } from "pg";
import { consumeAnalysis } from "./consume-analysis.js";

const ASSET = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";

/** Runs a few passes of the loop with one stored request that always fails. */
async function passes(ffmpegPath: string, count: number) {
  const stop = new AbortController();
  const lines: Record<string, unknown>[] = [];
  const logger = createServiceLogger(
    "media-worker",
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(JSON.parse(chunk.toString("utf8")) as Record<string, unknown>);
        done();
      },
    }),
  );
  const pool = {
    query: async (text: string, values: unknown[] = []) => {
      const requested =
        text.includes("reanalysis_requested_by IS NOT NULL") &&
        !(values[1] as string[]).includes(ASSET);
      return { rows: requested ? [{ media_asset_id: ASSET }] : [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (text: string) => {
        if (text.includes("FOR UPDATE")) throw new Error("SECRET_CANARY relation detail");
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    }),
  };
  let reserved = 0;
  const queue = {
    reserve: async () => {
      if (++reserved === count) stop.abort();
      return null;
    },
  };
  await consumeAnalysis(
    pool as unknown as Pool,
    queue as unknown as JobQueue,
    "media",
    stop.signal,
    analysisConfiguration({}),
    ffmpegPath,
    logger,
  );
  assert.equal(reserved, count);
  assert.ok(!JSON.stringify(lines).includes("SECRET_CANARY"));
  return lines.map(({ message, errorCode, subjectId }) => ({ message, errorCode, subjectId }));
}

test("a request that cannot be answered is logged with its asset, not its error", async () => {
  assert.deepEqual(await passes("ffmpeg", 3), [
    {
      message: "analysis.reanalysis.failed",
      errorCode: "analysis_reconcile_failed",
      subjectId: ASSET,
    },
  ]);
});

test("a failing FFmpeg version probe is logged once while requests wait", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "consume-analysis-"));
  try {
    const executable = path.join(directory, "ffmpeg");
    await writeFile(executable, "#!/bin/sh\nexit 1\n");
    await chmod(executable, 0o755);
    assert.deepEqual(await passes(executable, 3), [
      {
        message: "analysis.reanalysis.paused",
        errorCode: "ffmpeg_version_unavailable",
        subjectId: undefined,
      },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
