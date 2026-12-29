-- FU-208-2: a Timeline keeps each distinct state once, and a bounded number of them. The versions of
-- 0034 stay, immutable and complete, but name their state by its hash. A version whose state is no
-- longer kept can still be listed, and not read, compared or restored.
-- 0035 to 0037 are reserved by other changes.

-- A change that is being saved finishes with the old function, and the next one waits for the new one.
LOCK TABLE editing_timelines IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE editing_timeline_snapshots (
  timeline_id uuid NOT NULL REFERENCES editing_timelines(id),
  state_sha256 text NOT NULL CHECK(state_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  -- The newest version with this state. Retention goes by it, so undo, redo and restore renew a state.
  last_version integer NOT NULL CHECK(last_version>0),
  PRIMARY KEY(timeline_id,state_sha256)
);
INSERT INTO editing_timeline_snapshots(timeline_id,state_sha256,snapshot,last_version)
  SELECT DISTINCT ON (timeline_id,state_sha256) timeline_id,state_sha256,snapshot,version
  FROM editing_timeline_versions ORDER BY timeline_id,state_sha256,version DESC;

-- The second change only makes PostgreSQL rewrite the table. Dropping a column alone frees no space,
-- and rows that never change would keep their old snapshots on disk for good.
ALTER TABLE editing_timeline_versions DROP COLUMN snapshot,
  ALTER COLUMN created_at TYPE timestamptz USING created_at+interval '0';

-- Only the retention rule below, which runs inside the trigger on editing_timelines, may delete.
CREATE FUNCTION editing_timeline_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' AND pg_trigger_depth()>1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Timeline snapshots are immutable' USING ERRCODE='23514';
END; $$;
CREATE TRIGGER editing_timeline_snapshot_immutable
  BEFORE DELETE OR UPDATE OF timeline_id,state_sha256,snapshot ON editing_timeline_snapshots
  FOR EACH ROW EXECUTE FUNCTION editing_timeline_snapshot_immutable();

-- As in 0034, except for the snapshot at the end.
CREATE OR REPLACE FUNCTION editing_timeline_version_append() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  run uuid := nullif(current_setting('editagent.agent_run',true),'')::uuid;
  actor uuid := nullif(current_setting('editagent.timeline_actor',true),'')::uuid;
  change jsonb := coalesce(nullif(current_setting('editagent.timeline_change',true),''),'{}')::jsonb;
  entry_kind text := CASE WHEN TG_OP='INSERT' THEN 'created' ELSE coalesce(change->>'kind','edit') END;
  entry_commands jsonb := coalesce(change->'commands','[]'::jsonb);
  source integer := (change->>'source')::integer;
  head editing_timeline_versions;
  target editing_timeline_versions;
  receipt record;
  undo_to integer;
  redo_to integer;
BEGIN
  SELECT * INTO head FROM editing_timeline_versions WHERE timeline_id=NEW.id
    ORDER BY version DESC LIMIT 1;
  IF run IS NOT NULL THEN
    actor := NULL;
    SELECT coalesce(s.commands,'[]'::jsonb) INTO entry_commands FROM agent_steps s
      WHERE s.run_id=run AND s.outcome='succeeded' AND s.result_sha256=NEW.state_sha256
      ORDER BY s.ordinal DESC LIMIT 1;
  ELSIF TG_OP='UPDATE' AND change='{}'::jsonb THEN
    -- Only a receipt that this transaction wrote: an older one can have the same hashes.
    SELECT r.* INTO receipt FROM (
      SELECT id,status,command,basis_sha256,result_sha256 FROM editing_caption_commands
        WHERE project_id=NEW.project_id AND timeline_id=NEW.id AND xmin=pg_current_xact_id()::xid
      UNION ALL
      SELECT id,status,command,basis_sha256,result_sha256 FROM editing_silence_commands
        WHERE project_id=NEW.project_id AND timeline_id=NEW.id AND xmin=pg_current_xact_id()::xid) r
      WHERE (r.status='committed' AND r.result_sha256=NEW.state_sha256)
        OR (r.status='undone' AND r.basis_sha256=NEW.state_sha256) LIMIT 1;
    IF receipt.status='committed' THEN
      entry_commands := jsonb_build_array(receipt.command);
    ELSIF receipt.status='undone' THEN
      -- The caption and silence undo routes check hashes, not this stack. Normally the edit is on
      -- top of it. Otherwise the old state returns as a new change, and nothing leaves the stack.
      IF EXISTS(SELECT 1 FROM editing_timeline_versions v WHERE v.timeline_id=NEW.id
        AND v.version=CASE WHEN head.kind IN ('undo','redo') THEN head.source_version ELSE head.version END
        AND v.commands->0->>'id'=receipt.id::text) THEN
        entry_kind := 'undo';
      ELSE
        entry_kind := 'restore';
        SELECT max(version) INTO source FROM editing_timeline_versions
          WHERE timeline_id=NEW.id AND state_sha256=NEW.state_sha256;
      END IF;
    END IF;
  END IF;
  IF entry_kind IN ('undo','redo') THEN
    SELECT * INTO target FROM editing_timeline_versions WHERE timeline_id=NEW.id
      AND version=CASE entry_kind WHEN 'undo' THEN head.undo_version ELSE head.redo_version END;
    IF target.state_sha256 IS DISTINCT FROM NEW.state_sha256 THEN
      RAISE EXCEPTION 'Timeline state is not its % target',entry_kind USING ERRCODE='23514'; END IF;
    source := CASE WHEN target.kind IN ('undo','redo') THEN target.source_version ELSE target.version END;
    undo_to := CASE entry_kind WHEN 'undo' THEN target.undo_version ELSE head.version END;
    redo_to := CASE entry_kind WHEN 'undo' THEN head.version ELSE target.redo_version END;
  ELSE
    undo_to := head.version;
  END IF;
  INSERT INTO editing_timeline_versions(timeline_id,version,kind,author_kind,actor_id,agent_run_id,
    commands,state_sha256,undo_version,redo_version,source_version,personal_edits)
  VALUES(NEW.id,coalesce(head.version,0)+1,entry_kind,
    CASE WHEN run IS NOT NULL THEN 'agent' WHEN actor IS NOT NULL THEN 'user' ELSE 'system' END,
    actor,run,coalesce(entry_commands,'[]'::jsonb),NEW.state_sha256,undo_to,redo_to,source,
    editing_timeline_personal_edits(NEW.project_id,NEW.id));
  -- New since 0034, whose version row held the snapshot itself.
  INSERT INTO editing_timeline_snapshots(timeline_id,state_sha256,snapshot,last_version)
    VALUES(NEW.id,NEW.state_sha256,NEW.snapshot,coalesce(head.version,0)+1)
    ON CONFLICT(timeline_id,state_sha256) DO UPDATE SET last_version=EXCLUDED.last_version;
  -- Retention: the 500 most recently current states, and at most 32 MiB of them as stored.
  DELETE FROM editing_timeline_snapshots s USING (
    SELECT state_sha256,row_number() OVER recent AS place,
      sum(pg_column_size(snapshot)) OVER recent AS bytes
    FROM editing_timeline_snapshots WHERE timeline_id=NEW.id
    WINDOW recent AS (ORDER BY last_version DESC)) kept
    WHERE s.timeline_id=NEW.id AND s.state_sha256=kept.state_sha256
      AND kept.place>1 AND (kept.place>500 OR kept.bytes>32*1024*1024);
  RETURN NULL;
END; $$;
