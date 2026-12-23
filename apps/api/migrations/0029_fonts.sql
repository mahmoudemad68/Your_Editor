-- US-406 font registry. A row exists only for a font that passed validation and was rewritten.
-- A rejected upload leaves no row, so no reader can select one. created_at and updated_at are
-- Unix milliseconds.
CREATE TABLE fonts (
  id uuid PRIMARY KEY CHECK (substring(id::text, 15, 1) = '7'),
  project_id uuid NOT NULL REFERENCES projects (id),
  display_filename text NOT NULL CHECK (length(display_filename) BETWEEN 1 AND 255),
  source_format text NOT NULL CHECK (source_format IN ('ttf', 'otf', 'woff2')),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  format text NOT NULL CHECK (format IN ('ttf', 'otf')),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 16777216),
  storage_key text NOT NULL,
  family text NOT NULL CHECK (length(family) BETWEEN 1 AND 128),
  weights integer[] NOT NULL CHECK (
    cardinality(weights) BETWEEN 1 AND 10 AND 1 <= ALL (weights) AND 1000 >= ALL (weights)
  ),
  styles text[] NOT NULL CHECK (
    cardinality(styles) >= 1 AND styles <@ ARRAY['normal', 'italic', 'oblique']
  ),
  scripts text[] NOT NULL CHECK (scripts <@ ARRAY['Latn', 'Arab', 'Cyrl', 'Grek', 'Hebr']),
  variable boolean NOT NULL,
  license_description text CHECK (length(license_description) BETWEEN 1 AND 2000),
  license_url text CHECK (license_url ~ '^https?://' AND length(license_url) <= 500),
  tags text[] NOT NULL CHECK (tags <@ ARRAY['modern', 'clean', 'educational']),
  validator text NOT NULL CHECK (validator ~ '^[a-z0-9-]{1,64}$'),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  CONSTRAINT fonts_source UNIQUE (project_id, source_sha256),
  CONSTRAINT fonts_format CHECK (source_format IN ('woff2', format)),
  CONSTRAINT fonts_owned_key CHECK (
    storage_key = 'projects/' || project_id::text || '/fonts/sha256/' || content_sha256 || '.' || format
  ),
  CONSTRAINT fonts_audit_order CHECK (created_at <= updated_at)
);
CREATE INDEX fonts_project ON fonts (project_id, created_at, id);

-- Tags are the only thing a member can change. Metadata always describes the validated bytes.
CREATE FUNCTION reject_font_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'tags' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'tags' - 'updated_at') THEN
    RAISE EXCEPTION 'Validated fonts are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fonts_immutable BEFORE UPDATE ON fonts
  FOR EACH ROW EXECUTE FUNCTION reject_font_mutation();
