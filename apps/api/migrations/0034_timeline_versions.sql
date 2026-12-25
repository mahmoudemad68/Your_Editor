-- US-417: the version history of a Timeline. One immutable row for each saved state, with its
-- author, the commands that produced it and its undo and redo targets. Additive only.
-- 0033 is reserved by another change.

-- The personal edits (timed captions and reviewed silence removals) that are in effect now. One that
-- left the state as it was is left out: no version records it.
CREATE FUNCTION editing_timeline_personal_edits(project uuid,timeline uuid) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(r.id ORDER BY r.id),'{}') FROM (
    SELECT id FROM editing_caption_commands WHERE project_id=project AND timeline_id=timeline
      AND status='committed' AND result_sha256<>basis_sha256
    UNION ALL
    SELECT id FROM editing_silence_commands WHERE project_id=project AND timeline_id=timeline
      AND status='committed' AND result_sha256<>basis_sha256) r;
$$;

CREATE TABLE editing_timeline_versions (
  timeline_id uuid NOT NULL REFERENCES editing_timelines(id),
  version integer NOT NULL CHECK(version>0),
  kind text NOT NULL CHECK(kind IN ('created','edit','undo','redo','restore')),
  -- 'system' is a state whose author was never recorded, such as one from before this migration.
  author_kind text NOT NULL CHECK(author_kind IN ('user','agent','system')),
  actor_id uuid REFERENCES users(id),
  agent_run_id uuid REFERENCES agent_runs(id),
  -- The canonical edit commands of an 'edit', in order.
  commands jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(commands)='array'),
  -- The change summary. Generated, so it cannot differ from the commands.
  summary jsonb NOT NULL GENERATED ALWAYS AS (jsonb_path_query_array(commands,'$[*].type')) STORED,
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  state_sha256 text NOT NULL CHECK(state_sha256 ~ '^[0-9a-f]{64}$'),
  -- The versions that undo and redo go to from here. Together they are the undo stack, so moving
  -- along it appends rows and never changes one.
  undo_version integer CHECK(undo_version<version),
  redo_version integer CHECK(redo_version<version),
  -- 'undo' and 'redo': the version whose state and edit this row repeats. 'restore': the version
  -- that was restored, when it is known.
  source_version integer CHECK(source_version<version),
  -- The caption and silence receipts that are in effect in this state. Only their authors may move
  -- between two versions that differ here.
  personal_edits uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(timeline_id,version),
  CHECK((author_kind='user')=(actor_id IS NOT NULL)),
  CHECK((author_kind='agent')=(agent_run_id IS NOT NULL)),
  CHECK(kind NOT IN ('undo','redo') OR source_version IS NOT NULL)
);
INSERT INTO editing_timeline_versions(timeline_id,version,kind,author_kind,snapshot,state_sha256,
    personal_edits)
  SELECT id,1,'created','system',snapshot,state_sha256,
    editing_timeline_personal_edits(project_id,id) FROM editing_timelines;

CREATE FUNCTION editing_timeline_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Timeline versions are immutable' USING ERRCODE='23514'; END; $$;
CREATE TRIGGER editing_timeline_version_immutable BEFORE UPDATE OR DELETE ON editing_timeline_versions
  FOR EACH ROW EXECUTE FUNCTION editing_timeline_version_immutable();

-- Every writer of editing_timelines gets its version here, so none can forget it. The trigger is
-- deferred because caption, silence and agent edits store their command after the Timeline.
-- The Timeline row lock orders the versions. Transaction-local settings name the author:
--   editagent.agent_run        the run of an agent step (0022), which wins over an actor
--   editagent.timeline_actor   the signed-in user
--   editagent.timeline_change  {"kind", "commands" | "source"} of the plain edits, undo, redo and
--                              restore. Without it the command comes from the receipt.
CREATE FUNCTION editing_timeline_version_append() RETURNS trigger LANGUAGE plpgsql AS $$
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
    commands,snapshot,state_sha256,undo_version,redo_version,source_version,personal_edits)
  VALUES(NEW.id,coalesce(head.version,0)+1,entry_kind,
    CASE WHEN run IS NOT NULL THEN 'agent' WHEN actor IS NOT NULL THEN 'user' ELSE 'system' END,
    actor,run,coalesce(entry_commands,'[]'::jsonb),NEW.snapshot,NEW.state_sha256,undo_to,redo_to,source,
    editing_timeline_personal_edits(NEW.project_id,NEW.id));
  RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER editing_timeline_version_created AFTER INSERT ON editing_timelines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION editing_timeline_version_append();
CREATE CONSTRAINT TRIGGER editing_timeline_version_changed AFTER UPDATE ON editing_timelines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state_sha256 IS DISTINCT FROM OLD.state_sha256)
  EXECUTE FUNCTION editing_timeline_version_append();
