/**
 * US-422 per-job quotas. The container limits in compose.yaml bound all jobs together; these
 * bound one job, so an abusive input stops its own job before it starves the others.
 * They are sampled, not kernel-enforced: a fast enough job can briefly pass them, and a process
 * that leaves the job's process group is not counted. The container limits cover both cases.
 */
import { readdirSync, readFileSync } from "node:fs";
import { lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";

export interface JobLimits {
  /** Bytes allocated under the job's scratch directory. */
  readonly scratchBytes: number;
  /** Summed resident memory of the job's processes; shared pages count once per process. */
  readonly memoryBytes: number;
  /** Processes and threads together, as the cgroup pids controller counts them. */
  readonly tasks: number;
}

/**
 * Scratch fits the largest accepted input: a 4 GiB source plus 30 minutes of 8-channel 192 kHz
 * float mix (10.3 GiB), the proxy and the ASR audio.
 */
export const JOB_LIMITS: JobLimits = {
  scratchBytes: 16 * 1024 ** 3,
  memoryBytes: 2.5 * 1024 ** 3,
  tasks: 128,
};

export const JOB_LIMIT_MESSAGE = "Job resource limit exceeded.";

const PREFIX = "editagent-job-";
const SAMPLE_MS = 250;
const PAGE_BYTES = 4096;
/** Unit of st_blocks, whatever the filesystem's own block size is. */
const BLOCK_BYTES = 512;

interface ProcessStat {
  readonly group: number;
  readonly tasks: number;
  readonly startTime: string;
  readonly residentBytes: number;
}

function processStat(pid: number | string): ProcessStat | null {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Fields after the command name, which may itself contain spaces and parentheses.
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    return {
      group: Number(fields[2]),
      tasks: Number(fields[17]),
      startTime: fields[19] ?? "",
      residentBytes: Number(fields[21]) * PAGE_BYTES,
    };
  } catch {
    return null;
  }
}

/** One private directory per job. Its name records the owner, for removeStaleJobScratch. */
export async function createJobScratch(root: string): Promise<string> {
  const start = processStat(process.pid)?.startTime ?? "0";
  return mkdtemp(path.join(root, `${PREFIX}${process.pid}-${start}-`));
}

/**
 * Removes scratch left by a worker that was killed before its own cleanup. The owner must be
 * gone, so workers that share a host directory do not remove each other's live jobs. Containers
 * have separate PID namespaces: never mount one scratch volume into two of them.
 */
export async function removeStaleJobScratch(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    const [, pid, start] = /^editagent-job-(\d+)-(\d+)-/.exec(name) ?? [];
    if (pid === undefined || processStat(pid)?.startTime === start) continue;
    await rm(path.join(root, name), { recursive: true, force: true });
  }
}

function groupUsage(group: number): { tasks: number; memoryBytes: number } {
  let tasks = 0,
    memoryBytes = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = processStat(entry);
    if (stat?.group !== group) continue;
    tasks += stat.tasks;
    memoryBytes += stat.residentBytes;
  }
  return { tasks, memoryBytes };
}

async function allocatedBlocks(directory: string): Promise<number> {
  let total = 0;
  // The job may remove any entry while it is being measured.
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await allocatedBlocks(file);
    else total += (await lstat(file).catch(() => null))?.blocks ?? 0;
  }
  return total;
}

/** Calls onExceeded at most once. The returned function stops the sampling. */
export function watchJob(
  group: number,
  scratch: string,
  limits: JobLimits,
  onExceeded: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const overLimit = async (): Promise<boolean> => {
    const used = groupUsage(group);
    return (
      used.tasks > limits.tasks ||
      used.memoryBytes > limits.memoryBytes ||
      (await allocatedBlocks(scratch)) * BLOCK_BYTES > limits.scratchBytes
    );
  };
  const sample = async (): Promise<void> => {
    // A failed measurement must not stop the worker. The next sample tries again, and the
    // container limits hold meanwhile.
    const exceeded = await overLimit().catch(() => false);
    if (stopped) return;
    if (exceeded) {
      stopped = true;
      onExceeded();
      return;
    }
    timer = setTimeout(() => void sample(), SAMPLE_MS);
  };
  void sample();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
