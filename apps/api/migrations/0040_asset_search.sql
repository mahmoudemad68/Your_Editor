-- US-412 semantic asset search. The extension comes from infra/postgres/Dockerfile. pgvector is not
-- a trusted extension, so the role that runs the migrations must be a superuser here, or a superuser
-- must create the extension before. A database has one copy of an extension, so its schema is fixed
-- and does not follow the search_path of the first schema that runs this file. The lock is for two
-- schemas that run it at the same time, where IF NOT EXISTS alone can fail.
SELECT pg_advisory_xact_lock(hashtext('create extension vector'));
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

-- One small picture of each b-roll clip: 224x224 pixels of 8-bit RGB, without any container. The
-- media sandbox decodes it at import, so the AI worker never opens the asset file itself.
CREATE TABLE asset_frames (
  asset_id uuid PRIMARY KEY REFERENCES assets (id) ON DELETE CASCADE,
  pixels bytea NOT NULL CHECK (octet_length(pixels) = 150528)
);

-- A vector is meaningful only next to vectors of the same model and revision, so both are in the key.
-- `model` also names the quantization and the version of the input that the AI worker composes.
-- There is no approximate index. It would filter after its cut, and a filter could then lose assets
-- that match. The registry is small, so the search reads the vectors of every asset that matches.
CREATE TABLE asset_embeddings (
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('text', 'image')),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 120),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$'),
  embedding public.vector NOT NULL CHECK (abs(public.vector_norm(embedding) - 1) < 0.001),
  created_at bigint NOT NULL CHECK (created_at >= 0),
  PRIMARY KEY (asset_id, kind, model, revision)
);

-- One search in progress. The AI worker replaces the text with its vectors, and the search deletes
-- the row when it has read them. A row that a stopped search left behind is deleted after minutes.
-- The id is also the id of the job that embeds the text.
CREATE TABLE asset_search_queries (
  id uuid PRIMARY KEY CHECK (substring(id::text, 15, 1) = '7'),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- Null when embedded. 200 is MAX_ASSET_SEARCH_TEXT in the tool SDK.
  text text CHECK (length(text) BETWEEN 1 AND 200),
  -- True for a category whose pictures are compared too.
  pictures boolean NOT NULL,
  created_at bigint NOT NULL CHECK (created_at >= 0),
  text_model text,
  text_revision text,
  text_embedding public.vector,
  image_model text,
  image_revision text,
  image_embedding public.vector,
  CONSTRAINT asset_search_queries_state CHECK (
    (text IS NOT NULL AND num_nonnulls(text_model, text_revision, text_embedding,
      image_model, image_revision, image_embedding) = 0) OR
    (text IS NULL AND num_nonnulls(text_model, text_revision, text_embedding) = 3
      AND num_nonnulls(image_model, image_revision, image_embedding) = CASE WHEN pictures THEN 3 ELSE 0 END)
  )
);
CREATE INDEX asset_search_queries_created_at ON asset_search_queries (created_at);
