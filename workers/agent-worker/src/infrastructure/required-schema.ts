/** The newest parts of the schema that a run reads: migrations 0044, 0045 and 0046. The worker takes no
 * run before the database has them. */
export const REQUIRED_SCHEMA = [
  "project_asset_credits.asset_id",
  "assets.loop_start_us",
  "agent_runs.target_music_mood",
] as const;
