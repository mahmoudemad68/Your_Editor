/**
 * Forks one child per reservation in its own Linux process group.
 * Cooperative abort is requested first. SIGTERM and SIGKILL then go to that
 * group, so a descendant cannot outlive the child and write after Cancelled.
 * Each job has its own scratch directory, removed after its group is gone, and
 * its own resource limits; a job that passes one is killed and not retried.
 */

import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { type JobEnvelope } from "@editagent/domain";

import {
  JobCancelledError,
  JobExecutionUnconfirmedError,
  JobTimeoutError,
  LockLostError,
  PermanentJobError,
} from "../application/job-errors.js";
import { type IsolatedHandler, type JobSupervisor } from "../application/job-supervisor.js";
import { jobProcessEnvironment, jobScratchRoot } from "./config.js";
import {
  createJobScratch,
  JOB_LIMIT_MESSAGE,
  JOB_LIMITS,
  watchJob,
  type JobLimits,
} from "./job-resources.js";

const GRACE_MS = 400;
const TERM_MS = 200;
const REAP_MS = 1_000;

type ChildResult = { type: "completed" } | { type: "failed"; name: string; message: string };

export class ChildProcessJobSupervisor implements JobSupervisor {
  constructor(private readonly limits: JobLimits = JOB_LIMITS) {}

  async run(envelope: JobEnvelope, handler: IsolatedHandler, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      throw abortReason(signal);
    }
    const scratch = await createJobScratch(jobScratchRoot());
    try {
      await this.supervise(envelope, handler, signal, scratch);
    } finally {
      // The job's own result stands if this fails; the next worker start retries the removal.
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async supervise(
    envelope: JobEnvelope,
    handler: IsolatedHandler,
    signal: AbortSignal,
    scratch: string,
  ): Promise<void> {
    if (signal.aborted) {
      throw abortReason(signal);
    }
    const child = fork(path.join(__dirname, "job-child.js"), [], {
      env: jobProcessEnvironment(scratch),
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      detached: true,
    });
    const stderr: Buffer[] = [];
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
    });
    const pgid = await dedicatedGroup(child, signal);
    if (signal.aborted) {
      await reapUnstarted(child, pgid);
      throw abortReason(signal);
    }
    if (pgid == null) {
      await reapUnstarted(child, null);
      throw new JobExecutionUnconfirmedError();
    }
    const exited = once(child, "exit").then(([code, signalName]) => ({
      code: code as number | null,
      signal: signalName as NodeJS.Signals | null,
    }));
    let message: ChildResult | undefined;
    child.on("message", (value: unknown) => {
      message = value as ChildResult;
    });
    if (signal.aborted) {
      await reapUnstarted(child, pgid);
      throw abortReason(signal);
    }
    child.send({
      type: "start",
      envelope,
      modulePath: handler.modulePath,
      exportName: handler.exportName,
    });
    let limitExceeded = false;
    const stopWatching = watchJob(pgid, scratch, this.limits, () => {
      limitExceeded = true;
      signalGroup(pgid, "SIGKILL");
    });
    let termTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const requestStop = () => {
      const reason = signal.reason instanceof Error ? signal.reason.message : "cancelled";
      if (child.connected) {
        child.send({ type: "abort", reason });
      }
      termTimer = setTimeout(() => {
        signalGroup(pgid, "SIGTERM");
        killTimer = setTimeout(() => {
          signalGroup(pgid, "SIGKILL");
        }, TERM_MS);
      }, GRACE_MS);
    };
    if (signal.aborted) {
      requestStop();
    } else {
      signal.addEventListener("abort", requestStop, { once: true });
    }
    try {
      await Promise.race([once(child, "message"), exited]);
      stopWatching();
      if (termTimer) {
        clearTimeout(termTimer);
      }
      if (killTimer) {
        clearTimeout(killTimer);
      }
      if (signal.aborted) {
        signalGroup(pgid, "SIGKILL");
      }
      await ensureGroupGone(pgid, exited);
    } finally {
      stopWatching();
      if (termTimer) {
        clearTimeout(termTimer);
      }
      if (killTimer) {
        clearTimeout(killTimer);
      }
      child.removeAllListeners();
    }

    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new JobCancelledError();
    }
    if (message?.type === "completed") {
      return;
    }
    if (message?.type === "failed") {
      if (message.name === "PermanentJobError") {
        throw new PermanentJobError(message.message);
      }
      if (message.name === "JobCancelledError") {
        throw new JobCancelledError();
      }
      if (message.name === "LockLostError") {
        throw new LockLostError();
      }
      if (message.name === "JobTimeoutError") {
        throw new JobTimeoutError();
      }
      throw new Error(message.message);
    }
    if (limitExceeded) {
      throw new PermanentJobError(JOB_LIMIT_MESSAGE);
    }
    const detail = Buffer.concat(stderr).toString("utf8").trim();
    throw new Error(detail.length > 0 ? detail : "job process exited before reporting a result");
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new LockLostError();
}

async function reapUnstarted(child: ChildProcess, pgid: number | null): Promise<void> {
  if (pgid != null) {
    signalGroup(pgid, "SIGKILL");
  } else if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
  if (child.exitCode === null && child.signalCode === null) {
    await Promise.race([once(child, "exit"), delay(REAP_MS)]);
  }
  child.removeAllListeners();
  if (pgid != null && !(await groupGone(pgid))) {
    throw new JobExecutionUnconfirmedError();
  }
}

async function dedicatedGroup(child: ChildProcess, signal: AbortSignal): Promise<number | null> {
  const pid = child.pid;
  if (pid == null || pid <= 1) {
    return null;
  }
  // setpgid runs in the detached child after it is scheduled. A short cutoff
  // treats that delay as an unconfirmed execution and the handler never starts.
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && !signal.aborted) {
    const group = observedGroup(pid);
    if (group != null) {
      return group;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      return null;
    }
    await delay(10);
  }
  return observedGroup(pid);
}

function observedGroup(pid: number): number | null {
  const group = processGroupId(pid);
  const own = processGroupId(process.pid);
  if (group === pid && group !== own && group > 1) {
    return group;
  }
  return null;
}

async function ensureGroupGone(
  pgid: number,
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>,
): Promise<void> {
  await Promise.race([exited.then(() => undefined), delay(REAP_MS)]);
  if (!(await groupGone(pgid))) {
    signalGroup(pgid, "SIGKILL");
  }
  if (!(await groupGone(pgid))) {
    throw new JobExecutionUnconfirmedError();
  }
}

async function groupGone(pgid: number): Promise<boolean> {
  const deadline = Date.now() + REAP_MS;
  while (Date.now() < deadline) {
    if (!groupAlive(pgid)) {
      return true;
    }
    await delay(20);
  }
  return !groupAlive(pgid);
}

function processGroupId(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    if (end < 0) {
      return null;
    }
    const fields = stat.slice(end + 2).split(" ");
    const group = Number(fields[2]);
    return Number.isInteger(group) ? group : null;
  } catch {
    return null;
  }
}

function groupAlive(pgid: number): boolean {
  if (pgid <= 1) {
    return false;
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  const own = processGroupId(process.pid);
  if (pgid <= 1 || pgid === own || pgid === process.pid) {
    return;
  }
  try {
    process.kill(-pgid, signal);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return;
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
