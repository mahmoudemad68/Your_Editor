-- US-409 the style decisions that a Project keeps. A change adds a row and the highest revision is
-- the current memory, so every row stays tied to the timeline state that it was decided for.
-- timeline_id and timeline_sha256 are empty for a change that a person made without a timeline.
-- execution_id is the audited tool execution of a decision that the agent wrote.
CREATE TABLE project_creative_memory (
  project_id uuid NOT NULL REFERENCES projects (id),
  revision integer NOT NULL CHECK (revision > 0),
  memory jsonb NOT NULL CHECK (
    memory @> '{"schemaVersion": "1.0.0"}' AND octet_length(memory::text) <= 8192
  ),
  timeline_id uuid REFERENCES editing_timelines (id),
  timeline_sha256 text CHECK (timeline_sha256 ~ '^[0-9a-f]{64}$'),
  origin text NOT NULL CHECK (origin IN ('agent_decision', 'user_request', 'user_settings')),
  actor_id uuid NOT NULL REFERENCES users (id),
  execution_id uuid UNIQUE REFERENCES tool_executions (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, revision),
  CHECK ((timeline_id IS NULL) = (timeline_sha256 IS NULL)),
  CHECK ((execution_id IS NULL) = (origin = 'user_settings'))
);
