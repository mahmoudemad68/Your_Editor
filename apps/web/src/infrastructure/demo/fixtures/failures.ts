import { buildFixture } from "./build";

/**
 * Failure rehearsal: every scripted operation fails or conflicts so the UI can show
 * error, conflict and unavailable states without a live service.
 */
export const failures = buildFixture({
  scenarioId: "failures",
  key: "failures",
  title: "Failure and recovery rehearsal",
  description:
    "Analysis, caption export, rendering and the AI plan fail. An edit conflicts and one upload is rejected.",
  languages: ["en"],
  projectName: "Sample recovery rehearsal",
  mediaFilename: "sample-recovery-clip.mp4",
  durationUs: "50000000",
  transcriptLanguage: "en",
  direction: "ltr",
  segments: [["0", "50000000", "This sample has no usable transcript."]],
  transcriptStatus: "failed",
  rejectedMedia: { filename: "sample-unsupported-codec.mkv", code: "unsupported_codec" },
  script: {
    "analysis.retry": "failure",
    "editor.edit": "conflict",
    "captions.sidecar": "failure",
    "exports.render": "failure",
    "agent.start": "failure",
    "settings.update": "forbidden",
  },
  note: "Simulated failures. No real service was contacted and nothing was lost.",
});
