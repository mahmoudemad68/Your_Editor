-- FU-223RB-1: the hash that captions, silence reviews and agent runs pin is computed once, by the
-- writer of the analysis, and not on every request.
ALTER TABLE media_analyses
  -- SHA-256 of the document's canonical JSON: the pin. Null until the media worker has recorded it,
  -- as for every row from before this migration; readers then compute it themselves.
  ADD COLUMN document_sha256 text CHECK(document_sha256 ~ '^[0-9a-f]{64}$'),
  -- SHA-256 of document::text, the exact stored bytes that the pin was recorded for. A reader compares
  -- it with the text it received, so a pin never vouches for a document that changed under it.
  ADD COLUMN document_text_sha256 text CHECK(document_text_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT media_analyses_hash_pair
    CHECK((document_sha256 IS NULL)=(document_text_sha256 IS NULL));
CREATE INDEX media_analyses_hash_missing ON media_analyses(media_asset_id)
  WHERE document_sha256 IS NULL;

CREATE FUNCTION media_analysis_hash_fence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stored text := NEW.document::text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF stored = OLD.document::text THEN
      IF OLD.document_sha256 IS NOT NULL THEN
        IF NEW.document_sha256 IS DISTINCT FROM OLD.document_sha256 THEN
          RAISE EXCEPTION 'Analysis hash is immutable' USING ERRCODE='23514';
        END IF;
        -- Never computed again for an unchanged document: that would vouch for bytes that were
        -- changed behind this trigger.
        NEW.document_text_sha256 := OLD.document_text_sha256;
        RETURN NEW;
      END IF;
    ELSIF NEW.document_sha256 IS NOT DISTINCT FROM OLD.document_sha256 THEN
      -- The writer gave no hash for the new document, such as a worker of the previous release.
      NEW.document_sha256 := NULL;
    END IF;
  END IF;
  NEW.document_text_sha256 := CASE WHEN NEW.document_sha256 IS NOT NULL
    THEN encode(sha256(convert_to(stored,'UTF8')),'hex') END;
  RETURN NEW;
END $$;
CREATE TRIGGER media_analysis_hash_fence
  BEFORE INSERT OR UPDATE OF document,document_sha256,document_text_sha256 ON media_analyses
  FOR EACH ROW EXECUTE FUNCTION media_analysis_hash_fence();
