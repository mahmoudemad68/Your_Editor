-- US-413: a creator asked for B-roll with a short-form run, or NULL for a video without it. It is part
-- of the target like the music of 0046, so it needs one and never changes. There is no `false`: a run
-- without the wish is the same run as before this migration.
ALTER TABLE agent_runs
 ADD COLUMN target_broll boolean CHECK(target_broll),
 ADD CONSTRAINT agent_run_broll_target CHECK(target_broll IS NULL OR target_platform IS NOT NULL);
CREATE OR REPLACE FUNCTION agent_run_target_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.target_platform IS DISTINCT FROM OLD.target_platform
  OR NEW.target_duration_us IS DISTINCT FROM OLD.target_duration_us
  OR NEW.target_music_mood IS DISTINCT FROM OLD.target_music_mood
  OR NEW.target_broll IS DISTINCT FROM OLD.target_broll
 THEN RAISE EXCEPTION 'Agent run target is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER agent_run_target_immutable ON agent_runs;
CREATE TRIGGER agent_run_target_immutable
 BEFORE UPDATE OF target_platform,target_duration_us,target_music_mood,target_broll
 ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_run_target_identity();
