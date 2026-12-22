-- Issue 51 (QA49-L2/L3, QA53-L3): a tool budget reservation is released only on durable
-- evidence, and the original reservation stays in the audit beside its one settlement.
--
-- In-process start evidence. 'not_started' is written only by coordinators that also
-- commit 'started' BEFORE calling an implementation. Rows from older coordinators, and
-- remote rows (their marker is tool_remote_calls.cleanup_status), stay 'unknown', which
-- never proves that nothing ran.
ALTER TABLE tool_executions ADD COLUMN execution_start text NOT NULL DEFAULT 'unknown'
  CONSTRAINT tool_executions_execution_start_check
  CHECK (execution_start IN ('unknown','not_started','started'));
-- 'validation' is the declared charge for work that ended in a confirmed input rejection.
ALTER TABLE tool_executions DROP CONSTRAINT tool_executions_cost_basis_check;
ALTER TABLE tool_executions ADD CONSTRAINT tool_executions_cost_basis_check
  CHECK (cost_basis IN ('actual','validation','reserved','none'));

-- Admission can start once, while it is live. A coordinator that resumes after its
-- deadline, a stop request or a recovery settlement cannot begin work on released budget.
CREATE FUNCTION tool_execution_start_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.execution_start IS NOT DISTINCT FROM OLD.execution_start THEN RETURN NEW; END IF;
  IF OLD.execution_start<>'not_started' OR NEW.execution_start<>'started'
    OR OLD.outcome<>'running' OR OLD.stop_code IS NOT NULL
    OR OLD.admission_deadline_at_ms <= (extract(epoch FROM clock_timestamp())*1000)::bigint THEN
    RAISE EXCEPTION 'execution_start_closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tool_execution_start_fence BEFORE UPDATE OF execution_start ON tool_executions
  FOR EACH ROW EXECUTE FUNCTION tool_execution_start_fence();

-- start_count is NULL for calls that predate this migration: their starts were not counted.
ALTER TABLE tool_remote_calls ADD COLUMN start_count integer
  CONSTRAINT tool_remote_calls_start_count_check CHECK (start_count >= 0);
ALTER TABLE tool_remote_calls ALTER COLUMN start_count SET DEFAULT 0;
-- A rejection receipt says that the implementation refused its input after acknowledged
-- cleanup. It carries the charge that the hash-bound call declared at admission, never a
-- later default, and excludes a result.
ALTER TABLE tool_remote_calls ADD COLUMN rejection_code text
  CONSTRAINT tool_remote_calls_rejection_code_check CHECK (rejection_code='invalid_input');
ALTER TABLE tool_remote_calls ADD COLUMN rejection_cost_micros bigint
  CONSTRAINT tool_remote_calls_rejection_cost_check CHECK (rejection_cost_micros > 0);
ALTER TABLE tool_remote_calls ADD CONSTRAINT tool_remote_calls_rejection_complete CHECK (
  (rejection_code IS NULL)=(rejection_cost_micros IS NULL)
  AND (rejection_code IS NULL OR (result IS NULL
    AND COALESCE(rejection_cost_micros=(call->>'validationCostMicros')::bigint,false))));

-- 'unconfirmed' is committed before every remote start. Take the audit lock used by
-- settlement, so a start and a release cannot both win. A rejected start is rowCount=0,
-- which existing workers already treat as a failure before calling the implementation.
-- A receipt closes starts for good. It is written to this same row, so a concurrent start
-- either commits first (and the receipt is refused) or sees the receipt here.
CREATE FUNCTION tool_remote_start_fence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE execution tool_executions%ROWTYPE;
BEGIN
  IF NEW.cleanup_status='not_required' AND OLD.cleanup_status<>'not_required' THEN
    RAISE EXCEPTION 'remote_start_evidence_immutable';
  END IF;
  IF NEW.cleanup_status<>'unconfirmed' THEN RETURN NEW; END IF;
  IF OLD.rejection_code IS NOT NULL THEN RETURN NULL; END IF;
  SELECT * INTO execution FROM tool_executions WHERE id=NEW.execution_id FOR UPDATE;
  IF NOT FOUND OR execution.outcome<>'running' OR execution.stop_code IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM jobs WHERE id=execution.job_id AND status='Running') THEN
    RETURN NULL;
  END IF;
  NEW.start_count := OLD.start_count+1;
  RETURN NEW;
END $$;
CREATE TRIGGER tool_remote_start_fence BEFORE UPDATE OF cleanup_status ON tool_remote_calls
  FOR EACH ROW EXECUTE FUNCTION tool_remote_start_fence();
CREATE FUNCTION tool_remote_rejection_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.rejection_code IS NOT NULL AND (NEW.rejection_code IS DISTINCT FROM OLD.rejection_code
    OR NEW.rejection_cost_micros IS DISTINCT FROM OLD.rejection_cost_micros) THEN
    RAISE EXCEPTION 'remote_rejection_immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tool_remote_rejection_fence
  BEFORE UPDATE OF rejection_code,rejection_cost_micros ON tool_remote_calls
  FOR EACH ROW EXECUTE FUNCTION tool_remote_rejection_fence();

-- The hash-bound call carries the terms that admission agreed: identity, input, manifest
-- fingerprint, queue, timeout and validation charge. Settlement prices from it, so no writer
-- may replace it, not even together with a matching hash.
CREATE FUNCTION tool_remote_binding_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.execution_id IS DISTINCT FROM OLD.execution_id OR NEW.call IS DISTINCT FROM OLD.call
    OR NEW.binding_hash IS DISTINCT FROM OLD.binding_hash THEN
    RAISE EXCEPTION 'remote_binding_immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tool_remote_binding_fence
  BEFORE UPDATE OF execution_id,call,binding_hash ON tool_remote_calls
  FOR EACH ROW EXECUTE FUNCTION tool_remote_binding_fence();

-- Append-only budget history: sequence 1 is the reservation, sequence 2 its only
-- settlement. The primary key makes a second release impossible for any writer.
CREATE TABLE tool_budget_transitions (
  execution_id uuid NOT NULL REFERENCES tool_executions(id),
  sequence integer NOT NULL,
  project_id uuid NOT NULL,
  kind text NOT NULL,
  previous_micros bigint NOT NULL,
  cost_micros bigint NOT NULL,
  cost_basis text NOT NULL,
  evidence text NOT NULL,
  recorded_at_ms bigint NOT NULL,
  PRIMARY KEY (execution_id,sequence),
  CONSTRAINT tool_budget_transitions_amounts CHECK (previous_micros>=0 AND cost_micros>=0),
  CONSTRAINT tool_budget_transitions_shape CHECK (
    (kind='reserved' AND sequence=1 AND previous_micros=0 AND cost_basis='reserved'
      AND evidence IN ('admission','admission_backfill'))
    OR (kind='settled' AND sequence=2 AND cost_micros<=previous_micros AND (
      (cost_basis='none' AND cost_micros=0 AND evidence IN
        ('remote_not_admitted','remote_not_started','in_process_not_started'))
      OR (cost_basis='actual' AND evidence='cost_receipt')
      OR (cost_basis='validation' AND cost_micros>0 AND evidence='validation_receipt')
      OR (evidence='effects_unconfirmed' AND cost_micros=previous_micros
        AND (cost_basis='reserved' OR (cost_basis='none' AND cost_micros=0))))))
);
CREATE FUNCTION tool_budget_transition_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'budget_transition_immutable'; END $$;
CREATE TRIGGER tool_budget_transition_append_only BEFORE UPDATE OR DELETE ON tool_budget_transitions
  FOR EACH ROW EXECUTE FUNCTION tool_budget_transition_append_only();
CREATE FUNCTION tool_reservation_opened() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO tool_budget_transitions VALUES (NEW.execution_id,1,NEW.project_id,'reserved',0,
    NEW.cost_micros,'reserved','admission',(extract(epoch FROM clock_timestamp())*1000)::bigint);
  RETURN NULL;
END $$;
CREATE TRIGGER tool_reservation_opened AFTER INSERT ON tool_cost_reservations
  FOR EACH ROW EXECUTE FUNCTION tool_reservation_opened();
-- Live reservations still hold their original amount. Terminal ones may already have been
-- reduced, so their original amount is unknown and no history is invented for them.
INSERT INTO tool_budget_transitions
  SELECT r.execution_id,1,r.project_id,'reserved',0,r.cost_micros,'reserved','admission_backfill',
    (extract(epoch FROM clock_timestamp())*1000)::bigint
  FROM tool_cost_reservations r JOIN tool_executions e ON e.id=r.execution_id
  WHERE e.outcome='running';

-- A reservation changes only together with its terminal audit, and never after settlement.
-- Increases are still refused first by tool_reservation_admission_fence.
CREATE FUNCTION tool_reservation_settled_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cost_micros=OLD.cost_micros THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM tool_budget_transitions
    WHERE execution_id=OLD.execution_id AND kind='settled') THEN
    RAISE EXCEPTION 'reservation_already_settled';
  END IF;
  IF EXISTS (SELECT 1 FROM tool_executions WHERE id=OLD.execution_id AND outcome='running') THEN
    RAISE EXCEPTION 'reservation_not_settled';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tool_reservation_settled_fence BEFORE UPDATE ON tool_cost_reservations
  FOR EACH ROW EXECUTE FUNCTION tool_reservation_settled_fence();
