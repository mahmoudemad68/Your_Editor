-- US-408 the fonts the AI may use in a Project. No row means that nobody chose, so every font is
-- allowed. `fonts` maps each allowed font id to its role hints: {"inter": ["captions"]}. An id is a
-- fonts.id of the same Project or the name of a default font. updated_at is Unix milliseconds.
CREATE TABLE project_font_selections (
  project_id uuid PRIMARY KEY REFERENCES projects (id),
  fonts jsonb NOT NULL CHECK (jsonb_typeof(fonts) = 'object'),
  updated_at bigint NOT NULL
);
