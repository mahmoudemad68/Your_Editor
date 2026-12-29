import { type EnqueueJobCommand, type JobEnvelope } from "@editagent/domain";
import { acceptTraceContext, currentTraceContext, withSpan } from "@editagent/shared";

/** The shared JSON envelope of a new job. */
export function jobEnvelope(command: EnqueueJobCommand): JobEnvelope {
  return {
    schemaVersion: 1,
    jobId: command.id,
    queueName: command.queueName,
    jobType: command.jobType,
    idempotencyKey: command.idempotencyKey,
    payload: command.payload,
    timeoutMs: command.timeoutMs,
    maxAttempts: command.maxAttempts,
    attempt: 1,
    backoffBaseMs: command.backoffBaseMs,
    subject: subjectOf(command),
  };
}

/** Adds a producer span and hands `add` the envelope that names it. */
export function traceEnqueue<T>(
  envelope: JobEnvelope,
  add: (traced: JobEnvelope) => Promise<T>,
): Promise<T> {
  return withSpan(
    `enqueue ${envelope.jobType}`,
    { kind: "producer", attributes: jobAttributes(envelope) },
    () => {
      const traceContext = currentTraceContext();
      return add(traceContext === undefined ? envelope : { ...envelope, traceContext });
    },
  );
}

/**
 * The envelope of a reserved message. A malformed trace context is dropped here, before
 * the schema check, so that telemetry can never send a job to the dead-letter queue.
 */
export function receivedEnvelope(data: JobEnvelope, attempt: number): JobEnvelope {
  const { traceContext, ...work } = data;
  const accepted = acceptTraceContext(traceContext);
  return { ...work, attempt, ...(accepted === undefined ? {} : { traceContext: accepted }) };
}

export function jobAttributes(envelope: JobEnvelope): Record<string, string | number> {
  return {
    "messaging.system": "bullmq",
    "messaging.destination.name": envelope.queueName,
    "messaging.message.id": envelope.jobId,
    "job.type": envelope.jobType,
    "job.subject.kind": envelope.subject.kind,
    "job.subject.id": envelope.subject.id,
  };
}

function subjectOf(command: EnqueueJobCommand): JobEnvelope["subject"] {
  if (command.subject.kind === "project") {
    return { kind: "project", id: command.subject.projectId };
  }
  if (command.subject.kind === "media-asset") {
    return { kind: "media-asset", id: command.subject.mediaAssetId };
  }
  return { kind: "derived-asset", id: command.subject.derivedAssetId };
}
