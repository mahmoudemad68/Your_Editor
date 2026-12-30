-- The platform and the length that a creator set for the finished video. Both are stored or neither.
-- 0042 belongs to another branch. Runs from before this migration have no target and keep NULL.
ALTER TABLE agent_runs
 ADD COLUMN target_platform text CHECK(target_platform ~ '^[a-z][a-z0-9-]{0,31}$'),
 -- ADR-008: integer microseconds. The unit is a whole second, up to one hour.
 ADD COLUMN target_duration_us bigint CHECK(target_duration_us BETWEEN 1000000 AND 3600000000
  AND target_duration_us%1000000=0),
 ADD CONSTRAINT agent_run_target_pair CHECK((target_platform IS NULL)=(target_duration_us IS NULL)
  AND (target_platform IS NULL OR source_timeline_id IS NOT NULL));
CREATE FUNCTION agent_run_target_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.target_platform IS DISTINCT FROM OLD.target_platform
  OR NEW.target_duration_us IS DISTINCT FROM OLD.target_duration_us
 THEN RAISE EXCEPTION 'Agent run target is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER agent_run_target_immutable BEFORE UPDATE OF target_platform,target_duration_us
 ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_run_target_identity();
