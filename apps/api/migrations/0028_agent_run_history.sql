-- The project run list reads one project's newest runs first. Without this
-- index each request reads and sorts every run of the project.
CREATE INDEX agent_runs_project_history
  ON agent_runs (project_id, created_at_ms DESC, id DESC);
