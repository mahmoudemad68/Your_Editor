-- MediaAnalysis 1.3.0 adds optional transcript disfluencies (US-203). Stored documents keep their version.
ALTER TABLE media_analyses DROP CONSTRAINT media_analyses_document_check;
ALTER TABLE media_analyses ADD CONSTRAINT media_analyses_document_check
  CHECK(document->>'schemaVersion' IN ('1.0.0','1.1.0','1.2.0','1.3.0'));
