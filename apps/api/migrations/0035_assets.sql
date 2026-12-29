-- US-411 asset registry. It is shared by every Project. A row exists only for bytes that passed
-- hostile-file validation, and never without a license and a source. created_at is Unix
-- milliseconds. duration_us is integer microseconds.
CREATE TABLE assets (
  id uuid PRIMARY KEY CHECK (substring(id::text, 15, 1) = '7'),
  category text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text CHECK (length(description) BETWEEN 1 AND 500),
  tags text[] NOT NULL CHECK (cardinality(tags) <= 20 AND array_position(tags, NULL) IS NULL),
  bpm integer CHECK (bpm BETWEEN 20 AND 300),
  moods text[] CHECK (cardinality(moods) BETWEEN 1 AND 5 AND array_position(moods, NULL) IS NULL),
  license_kind text NOT NULL CHECK (license_kind IN ('spdx', 'named')),
  license_id text NOT NULL CHECK (length(license_id) BETWEEN 1 AND 100 AND license_id = btrim(license_id)),
  license_url text CHECK (license_url ~ '^https://' AND length(license_url) <= 500),
  -- A credit has a letter, of any script: something other than ASCII controls, digits and marks.
  attribution text CHECK (length(attribution) BETWEEN 1 AND 500 AND attribution = btrim(attribution)
    AND attribution COLLATE "C" ~ '[^\x01-\x40\x5B-\x60\x7B-\x7F]'),
  source_name text NOT NULL CHECK (length(source_name) BETWEEN 1 AND 200 AND source_name = btrim(source_name)),
  source_url text CHECK (source_url ~ '^https://' AND length(source_url) <= 500),
  trust_level text NOT NULL CHECK (trust_level IN ('first_party', 'curated', 'untrusted')),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 209715200),
  duration_us bigint CHECK (duration_us > 0),
  width integer CHECK (width > 0),
  height integer CHECK (height > 0),
  video_codec text,
  audio_codec text,
  sample_rate integer CHECK (sample_rate > 0),
  audio_channels integer CHECK (audio_channels > 0),
  validator text NOT NULL CHECK (validator ~ '^[a-z0-9-]{1,80}$'),
  created_at bigint NOT NULL CHECK (created_at >= 0),
  -- The same file is one asset, also when two imports run at once.
  CONSTRAINT assets_content UNIQUE (content_sha256),
  -- Only categories with a validator. image, lut and template get a branch with their validator.
  CONSTRAINT assets_category_type CHECK (
    (category IN ('music', 'sound_effect') AND mime_type = 'audio/mp4') OR
    (category = 'broll' AND mime_type IN ('video/mp4', 'video/quicktime', 'video/webm')) OR
    (category = 'icon' AND mime_type = 'image/svg+xml')
  ),
  CONSTRAINT assets_music CHECK (
    (category = 'music') = (bpm IS NOT NULL) AND (bpm IS NULL) = (moods IS NULL)
  ),
  -- Commercial use and edited copies must be allowed. A named license links to its terms, and its
  -- name is not a placeholder, an accepted SPDX id or a refused license. The patterns are those of
  -- REFUSED_LICENSE_NAMES in the domain, tested on the name without case, digits and separators.
  CONSTRAINT assets_license CHECK (
    (license_kind = 'spdx' AND license_id IN
      ('CC0-1.0', 'CC-BY-3.0', 'CC-BY-4.0', 'MIT', 'ISC', 'Apache-2.0')) OR
    (license_kind = 'named' AND license_url IS NOT NULL
      AND license_id COLLATE "C" ~ '^[ -~]*[A-Za-z][ -~]*$'
      AND btrim(regexp_replace(lower(license_id COLLATE "C"), '[^a-z]+', ' ', 'g')) !~ ALL (ARRAY[
        '^((the |a )?licen[cs]e )?(unknown|none|null|nil|n ?a|no ?assertion|unlicensed|undefined|unspecified|tb[acd]|todo|pending|missing|other|custom|various)( licen[cs]e)?$',
        '^((the |a )?licen[cs]e )?(is )?not (known|specified|stated|provided|given|available|applicable|sure)$',
        '^([a-z]|(the |a |no |without )?(a )?licen[cs]e|to be (determined|confirmed|announced)|all rights reserved)$',
        '^(the )?(c ?c( ?zero)?|c ?c ?b ?y|mit|isc|apache)( v)?( licen[cs]e)?( v)?$',
        '(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)*n ?[cd]( ?(b ?y|n ?[cd]|s ?a))*( ?v)?( |$)',
        '(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)+s ?a( ?b ?y)?( ?v)?( |$)',
        'no[nt]?comm?er[cs]|(^| )(no|non|not) (for )?comm?er[cs]',
        'non?deriv|(^| )(no|non) deriv',
        'share ?alike|copy ?left',
        '(^| )([al] ?)?gpl ?v?( |$)|(^| )(gnu|gfdl)( |$)|general public licen[cs]e',
        '(^| )(editorial|personal|educational) (use|only)( |$)'
      ]))
  ),
  CONSTRAINT assets_attribution CHECK (
    attribution IS NOT NULL OR (license_kind = 'spdx' AND license_id = 'CC0-1.0')
  ),
  CONSTRAINT assets_first_party CHECK (
    (source_name = 'project-generated') = (trust_level = 'first_party')
  ),
  CONSTRAINT assets_owned_key CHECK (
    storage_key = 'assets/sha256/' || content_sha256 || '.' || CASE mime_type
      WHEN 'audio/mp4' THEN 'm4a' WHEN 'video/mp4' THEN 'mp4' WHEN 'video/quicktime' THEN 'mov'
      WHEN 'video/webm' THEN 'webm' WHEN 'image/svg+xml' THEN 'svg' END
  )
);
CREATE INDEX assets_category ON assets (category, created_at, id);
CREATE INDEX assets_tags ON assets USING gin (tags);

-- A license, a source and the bytes they describe never drift apart.
CREATE FUNCTION reject_asset_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Registered assets are immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER assets_immutable BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION reject_asset_mutation();
