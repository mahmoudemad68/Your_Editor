-- US-308: the render wait has its own budget, and a short-form run keeps the stages it left out and
-- the reason why it refused a request. 0029 belongs to the font registry branch.
ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_planning_stop_reason_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_planning_stop_reason_check CHECK(planning_stop_reason IN (
 'PROVIDER_INVALID_RESPONSE','PROVIDER_UNAVAILABLE','PROVIDER_OUTCOME_UNCONFIRMED','PROVIDER_REFUSED',
 'PLAN_INVALID','CAPABILITY_UNAVAILABLE','ITERATION_BUDGET','TOOL_BUDGET','TOKEN_BUDGET','COST_BUDGET',
 'RENDER_FAILED','RENDER_UNCONFIRMED','OUTPUT_INVALID','ANALYSIS_UNAVAILABLE','RENDER_BUDGET'));
-- Sessions that asked for their render before this migration have no render deadline and keep the
-- run deadline.
ALTER TABLE agent_loop_sessions
 ADD COLUMN render_started_at_ms bigint,
 ADD COLUMN render_deadline_at_ms bigint,
 ADD COLUMN skipped_stages jsonb CHECK(skipped_stages IS NULL
  OR (jsonb_typeof(skipped_stages)='array' AND octet_length(skipped_stages::text)<=1024)),
 ADD COLUMN refusal jsonb CHECK(refusal IS NULL
  OR (jsonb_typeof(refusal)='object' AND octet_length(refusal::text)<=1024)),
 ADD CONSTRAINT agent_loop_render_budget CHECK(
  (render_started_at_ms IS NULL)=(render_deadline_at_ms IS NULL)
  AND (render_started_at_ms IS NULL OR render_receipt_id IS NOT NULL)
  AND (render_started_at_ms IS NULL OR render_deadline_at_ms>render_started_at_ms));
CREATE OR REPLACE FUNCTION agent_loop_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW.run_id<>OLD.run_id OR NEW.profile_sha256<>OLD.profile_sha256
 OR NEW.configuration<>OLD.configuration OR NEW.schema_version<>OLD.schema_version
 OR (OLD.context_snapshot IS NOT NULL AND NEW.context_snapshot IS DISTINCT FROM OLD.context_snapshot)
 OR (OLD.plan IS NOT NULL AND (NEW.plan IS DISTINCT FROM OLD.plan OR NEW.plan_sha256 IS DISTINCT FROM OLD.plan_sha256))
 OR (OLD.render_receipt_id IS NOT NULL AND NEW.render_receipt_id IS DISTINCT FROM OLD.render_receipt_id)
 -- A restart must not start the render budget again.
 OR (OLD.render_receipt_id IS NOT NULL AND (NEW.render_started_at_ms IS DISTINCT FROM OLD.render_started_at_ms
  OR NEW.render_deadline_at_ms IS DISTINCT FROM OLD.render_deadline_at_ms))
 OR (OLD.refusal IS NOT NULL AND NEW.refusal IS DISTINCT FROM OLD.refusal)
 THEN RAISE EXCEPTION 'Agent loop identity is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
