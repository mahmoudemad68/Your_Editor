import { buildFixture } from "./build";

/** English talking-head podcast sample. All lines are authored for the demo. */
export const podcastEn = buildFixture({
  scenarioId: "podcast-en",
  key: "podcast_en",
  title: "Podcast clip (English)",
  description: "A 90-second sample podcast segment cut down to a 45-second vertical Reel.",
  languages: ["en"],
  projectName: "Sample podcast highlights",
  mediaFilename: "sample-podcast-episode.mp4",
  durationUs: "90000000",
  transcriptLanguage: "en",
  direction: "ltr",
  segments: [
    ["0", "4200000", "Welcome back to the sample show."],
    ["4200000", "9800000", "Today we talk about editing short videos quickly."],
    ["9800000", "16500000", "The first rule: start with your strongest line."],
    ["16500000", "24000000", "Viewers decide in the first few seconds."],
    ["24000000", "33000000", "Captions help people who watch without sound."],
    ["33000000", "44000000", "Keep each caption short enough to read at a glance."],
    ["44000000", "60000000", "Then trim the pauses between ideas."],
    ["60000000", "90000000", "Thanks for listening to this sample episode."],
  ],
  note: "Simulated podcast project. Transcript, timings and results are authored sample data.",
});
