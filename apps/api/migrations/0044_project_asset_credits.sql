-- US-414: the license and the credit of every registry asset that a Project has used. A saved
-- Timeline that names an asset of the registry adds its row, whoever saves it and with whatever tool.
-- The row is a copy: a takedown deletes the asset, and the published video still needs its credit.
CREATE TABLE project_asset_credits (
  project_id uuid NOT NULL REFERENCES projects (id),
  -- No reference to assets, for the same reason.
  asset_id uuid NOT NULL,
  content_sha256 text NOT NULL,
  name text NOT NULL,
  license_kind text NOT NULL,
  license_id text NOT NULL,
  license_url text,
  attribution text,
  source_name text NOT NULL,
  source_url text,
  credited_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, asset_id)
);

CREATE FUNCTION project_asset_credits_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_asset_credits (project_id, asset_id, content_sha256, name, license_kind,
    license_id, license_url, attribution, source_name, source_url)
  SELECT NEW.project_id, a.id, a.content_sha256, a.name, a.license_kind,
    a.license_id, a.license_url, a.attribution, a.source_name, a.source_url
  FROM assets a WHERE a.id IN (
    SELECT CASE WHEN s->>'id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      THEN (s->>'id')::uuid END
    FROM jsonb_array_elements(CASE jsonb_typeof(NEW.snapshot->'sources')
      WHEN 'array' THEN NEW.snapshot->'sources' ELSE '[]'::jsonb END) s)
  -- An asset is immutable, so the first copy stays right.
  ON CONFLICT (project_id, asset_id) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_asset_credits_record AFTER INSERT OR UPDATE OF snapshot ON editing_timelines
  FOR EACH ROW EXECUTE FUNCTION project_asset_credits_record();
