-- US-223, creator-reviewed silence removal: one receipt for each confirmed edit.
-- The row is the audit record of who confirmed which proposed silences, and when. Additive only.
-- 0029 is reserved by another change.
CREATE TABLE editing_silence_commands (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id),
  timeline_id uuid NOT NULL REFERENCES editing_timelines(id),
  -- The signed-in Owner or Editor who confirmed the cuts.
  actor_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
  basis_sha256 text NOT NULL CHECK(basis_sha256 ~ '^[0-9a-f]{64}$'),
  result_sha256 text NOT NULL CHECK(result_sha256 ~ '^[0-9a-f]{64}$'),
  -- Clip, padding, analysis hash and the confirmed cut IDs with their ranges.
  confirmation jsonb NOT NULL CHECK(
    confirmation->>'mode' IS NOT DISTINCT FROM 'creator-reviewed'
    AND jsonb_typeof(confirmation->'cuts') IS NOT DISTINCT FROM 'array'),
  command jsonb NOT NULL CHECK(command->>'type' IS NOT DISTINCT FROM 'RemoveRanges'),
  inverse jsonb NOT NULL,
  status text NOT NULL DEFAULT 'committed' CHECK(status IN ('committed','undone')),
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  UNIQUE(project_id,actor_id,request_id),
  CHECK((status='undone') = (undone_at IS NOT NULL))
);
CREATE INDEX editing_silence_history ON editing_silence_commands(project_id,timeline_id,created_at,id);
