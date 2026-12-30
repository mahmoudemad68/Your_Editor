-- US-207: the faces analyzer has durable tasks and terminal fencing like the other analyzers.
ALTER TABLE analysis_tasks DROP CONSTRAINT analysis_tasks_analyzer_check;
ALTER TABLE analysis_tasks ADD CONSTRAINT analysis_tasks_analyzer_check
  CHECK(analyzer IN ('transcript','audio','speech','faces'));

CREATE OR REPLACE FUNCTION analysis_terminal_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.job_type IN ('analysis.transcript.v1','analysis.speech.v1','analysis.audio.v1','analysis.faces.v1')
    AND OLD.status IN ('Completed','Failed','Cancelled') AND NEW.status<>OLD.status THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
