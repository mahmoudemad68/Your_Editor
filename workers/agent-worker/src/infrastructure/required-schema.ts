/** The newest parts of the schema that a run reads: migrations 0044 to 0047. The worker takes
 * no run before the database has them. */
export const REQUIRED_SCHEMA = [
  "project_asset_credits.asset_id",
  "assets.loop_start_us",
  "agent_runs.target_music_mood",
  "agent_runs.target_broll",
] as const;
