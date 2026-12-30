-- US-608: the W3C traceparent of the request or job that created a row. A loop that publishes the
-- row later continues that trace. It is telemetry only: no query may authorize, route or deduplicate
-- by it, and it is null whenever tracing is off.
ALTER TABLE jobs ADD COLUMN trace_parent text
  CONSTRAINT jobs_trace_parent CHECK (trace_parent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');
ALTER TABLE agent_runs ADD COLUMN trace_parent text
  CONSTRAINT agent_runs_trace_parent CHECK (trace_parent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');
ALTER TABLE inspect_publication_outbox ADD COLUMN trace_parent text
  CONSTRAINT inspect_publication_outbox_trace_parent
  CHECK (trace_parent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

-- The queue-depth metric reads the unfinished jobs on every scrape.
CREATE INDEX jobs_unfinished ON jobs (queue_name, status)
  WHERE status IN ('Queued', 'Retrying', 'Running');
