-- US-414: the part of a track that can repeat, in integer microseconds of the file. Both are stored or
-- neither. A track without a loop is never repeated: nobody has checked that its sound goes on where
-- it would jump. The import measures the jump before it stores a loop. A registered asset is
-- immutable, so tracks from before this migration have no loop until their pack is imported anew.
ALTER TABLE assets
  ADD COLUMN loop_start_us bigint,
  ADD COLUMN loop_end_us bigint,
  ADD CONSTRAINT assets_music_loop CHECK (
    (loop_start_us IS NULL) = (loop_end_us IS NULL)
    AND (loop_start_us IS NULL OR (category = 'music' AND loop_start_us >= 0
      AND loop_end_us - loop_start_us >= 2000000 AND loop_end_us + 250000 <= duration_us))
  );
