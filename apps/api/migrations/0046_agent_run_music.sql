-- US-414: the mood of the background music that a creator asked for with a short-form run, or NULL for
-- a video without music. It is part of the target, so it needs one and never changes. The list of moods
-- is in the domain. Runs from before this migration have none.
ALTER TABLE agent_runs
 ADD COLUMN target_music_mood text CHECK(target_music_mood ~ '^[a-z]{1,12}$'),
 ADD CONSTRAINT agent_run_music_target CHECK(target_music_mood IS NULL OR target_platform IS NOT NULL);
CREATE OR REPLACE FUNCTION agent_run_target_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.target_platform IS DISTINCT FROM OLD.target_platform
  OR NEW.target_duration_us IS DISTINCT FROM OLD.target_duration_us
  OR NEW.target_music_mood IS DISTINCT FROM OLD.target_music_mood
 THEN RAISE EXCEPTION 'Agent run target is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER agent_run_target_immutable ON agent_runs;
CREATE TRIGGER agent_run_target_immutable
 BEFORE UPDATE OF target_platform,target_duration_us,target_music_mood
 ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_run_target_identity();
