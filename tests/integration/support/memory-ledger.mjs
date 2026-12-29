/**
 * The job ledger and the queue in memory. The SQL text and the envelope code are the real
 * ones: rows are filled from the column list of each INSERT, and a message crosses the queue
 * as JSON, as it does in Redis.
 */
import {
  jobEnvelope,
  receivedEnvelope,
  traceEnqueue,
} from "../../../packages/job-queue/dist/index.js";

/** Maps `INSERT INTO t (a, b) VALUES ($1, now())` and its values to a row. */
export function insertedRow(sql, values) {
  const parts = /INSERT INTO \w+\s*\(([^)]*)\)\s*VALUES\s*\(([\s\S]*)\)/.exec(sql);
  const columns = parts[1].split(",").map((name) => name.trim());
  const expressions = parts[2].split(")")[0].includes("$")
    ? parts[2].split(",").map((part) => part.trim())
    : [];
  return Object.fromEntries(
    columns.map((column, index) => {
      const parameter = /^\$(\d+)/.exec(expressions[index] ?? "");
      return [column, parameter ? values[Number(parameter[1]) - 1] : null];
    }),
  );
}

/** `answer` handles the statements of the code under test that are not about jobs. */
export function memoryLedger(answer = () => []) {
  const jobs = new Map();
  const messages = [];
  const query = async (sql, values = []) => {
    const rows = jobRows(sql, values) ?? answer(sql, values);
    return { rows, rowCount: rows.length };
  };
  const jobRows = (sql, values) => {
    if (sql.startsWith("INSERT INTO jobs")) {
      const row = insertedRow(sql, values);
      const known = jobs.get(row.id);
      // ON CONFLICT updates the state only.
      if (known) Object.assign(known, { status: row.status, attempt_count: row.attempt_count });
      else jobs.set(row.id, { ...row, payload: JSON.parse(row.payload) });
      return [jobs.get(row.id)];
    }
    if (sql.startsWith("INSERT INTO job_")) return [{}];
    if (/FROM jobs\s+WHERE idempotency_key = \$1/.test(sql))
      return [...jobs.values()].filter((job) => job.idempotency_key === values[0]);
    if (/FROM jobs\s+WHERE id = \$1/.test(sql))
      return jobs.has(values[0]) ? [jobs.get(values[0])] : [];
    if (sql.includes("FROM job_attempts")) return [];
    return undefined;
  };
  const pool = { options: { max: 10 }, query, connect: async () => ({ query, release() {} }) };
  const queue = {
    async enqueue(command) {
      if (messages.some((message) => message.id === command.id))
        return { jobId: command.id, duplicate: true };
      await traceEnqueue(jobEnvelope(command), async (envelope) => {
        messages.push({ id: command.id, queue: command.queueName, data: JSON.stringify(envelope) });
      });
      return { jobId: command.id, duplicate: false };
    },
    async reserve(queueName) {
      const message = messages.find((item) => item.queue === queueName && !item.taken);
      if (!message) return null;
      message.taken = true;
      const envelope = receivedEnvelope(JSON.parse(message.data), 1);
      return { envelope, receipt: { jobId: envelope.jobId, queueName, token: envelope.jobId } };
    },
    complete: async () => undefined,
    fail: async () => undefined,
    release: async () => undefined,
    requestCancel: async () => undefined,
    isCancelRequested: async () => false,
    whenLockLost: () => undefined,
    ownsReservation: async () => true,
    discardQueued: async () => undefined,
    close: async () => undefined,
  };
  return { jobs, messages, pool, queue };
}
