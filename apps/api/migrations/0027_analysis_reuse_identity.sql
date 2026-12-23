-- US-423: reuse of a project's own analysis results.
-- Null means the identity is not provable (every earlier row), which is a cache miss.
ALTER TABLE analysis_tasks ADD COLUMN identity_sha256 text
  CHECK(identity_sha256 ~ '^[0-9a-f]{64}$');

-- One pending request per asset. The media worker answers it with the deployed settings.
ALTER TABLE media_analyses ADD COLUMN reanalysis_requested_by uuid
  REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX media_analyses_reanalysis_requested ON media_analyses(media_asset_id)
  WHERE reanalysis_requested_by IS NOT NULL;

-- 0019's fence, extended: the identity is part of the immutable intent.
CREATE OR REPLACE FUNCTION analysis_result_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.configuration IS DISTINCT FROM OLD.configuration OR NEW.configuration_sha256 IS DISTINCT FROM OLD.configuration_sha256
    OR NEW.generation IS DISTINCT FROM OLD.generation OR NEW.input_artifact_id IS DISTINCT FROM OLD.input_artifact_id
    OR NEW.media_asset_id IS DISTINCT FROM OLD.media_asset_id OR NEW.analyzer IS DISTINCT FROM OLD.analyzer
    OR NEW.initiated_by IS DISTINCT FROM OLD.initiated_by OR NEW.identity_sha256 IS DISTINCT FROM OLD.identity_sha256
    OR NEW.deadline_at_ms IS DISTINCT FROM OLD.deadline_at_ms OR NEW.job_id IS DISTINCT FROM OLD.job_id THEN
    RAISE EXCEPTION 'Analysis intent is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.result IS NOT NULL AND (NEW.result IS DISTINCT FROM OLD.result
    OR NEW.result_attempt IS DISTINCT FROM OLD.result_attempt
    OR NEW.inference_parameters IS DISTINCT FROM OLD.inference_parameters) THEN
    RAISE EXCEPTION 'Analysis result is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
