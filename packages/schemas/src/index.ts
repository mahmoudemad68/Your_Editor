import jobEnvelopeSchema from "./job-envelope.schema.json";
import mediaTimeSchema from "./media-time.schema.json";
import workerHealthSchema from "./worker-health.schema.json";

export { jobEnvelopeSchema, mediaTimeSchema, workerHealthSchema };

export { default as jobEventSchema } from "./job-event.schema.json";

export type { JobEvent, JobProgressStage } from "./job-event.generated.js";

export { default as validateJobEvent } from "./job-event-validator.generated.js";

export { default as projectSchema } from "./project.schema.json";
export { default as editCommandSchema } from "./edit-command.schema.json";
export { default as captionTrackV1Schema } from "./caption-track-v1.schema.json";
export { default as projectV1_1Schema } from "./project-v1_1.schema.json";
export { default as editCommandV2Schema } from "./edit-command-v2.schema.json";
export { default as editHistoryV1_1Schema } from "./edit-history-v1_1.schema.json";
export { default as projectV1_3Schema } from "./project-v1_3.schema.json";
export { default as editCommandV4Schema } from "./edit-command-v4.schema.json";
export { default as editHistoryV1_3Schema } from "./edit-history-v1_3.schema.json";
export { default as audioMixV1Schema } from "./audio-mix-v1.schema.json";
export { default as projectV1_4Schema } from "./project-v1_4.schema.json";
export { default as editCommandV5Schema } from "./edit-command-v5.schema.json";
export { default as editHistoryV1_4Schema } from "./edit-history-v1_4.schema.json";
export { default as projectV1_5Schema } from "./project-v1_5.schema.json";
export { default as editCommandV6Schema } from "./edit-command-v6.schema.json";
export { default as editHistoryV1_5Schema } from "./edit-history-v1_5.schema.json";
export { default as reframeV1Schema } from "./reframe-v1.schema.json";
export { default as zoomV1Schema } from "./zoom-v1.schema.json";
export { default as projectV1_6Schema } from "./project-v1_6.schema.json";
export { default as editCommandV7Schema } from "./edit-command-v7.schema.json";
export { default as editHistoryV1_6Schema } from "./edit-history-v1_6.schema.json";
export { default as componentInstanceV1Schema } from "./component-instance-v1.schema.json";
export { default as projectV1_7Schema } from "./project-v1_7.schema.json";
export { default as editCommandV8Schema } from "./edit-command-v8.schema.json";
export { default as editHistoryV1_7Schema } from "./edit-history-v1_7.schema.json";
export { default as projectV1_8Schema } from "./project-v1_8.schema.json";
export { default as editCommandV9Schema } from "./edit-command-v9.schema.json";
export { default as editHistoryV1_8Schema } from "./edit-history-v1_8.schema.json";
export { default as projectV1_9Schema } from "./project-v1_9.schema.json";
export { default as editCommandV10Schema } from "./edit-command-v10.schema.json";
export { default as editHistoryV1_9Schema } from "./edit-history-v1_9.schema.json";
export { default as subjectTrackV1Schema } from "./subject-track-v1.schema.json";
export { default as editCommandV3Schema } from "./edit-command-v3.schema.json";
export { default as editHistoryV1_2Schema } from "./edit-history-v1_2.schema.json";

export { default as assetPackV1Schema } from "./asset-pack-v1.schema.json";

export { default as speechAnalysisSchema } from "./speech-analysis.schema.json";

export { default as mediaAnalysisSchema } from "./media-analysis.schema.json";
export { default as mediaAnalysisV1_1Schema } from "./media-analysis-v1_1.schema.json";
export { default as mediaAnalysisV1_2Schema } from "./media-analysis-v1_2.schema.json";
export {
  MediaAnalysisSchema as MediaAnalysisV1_2Schema,
  TranscriptSchema as TranscriptV1_2Schema,
} from "./media-analysis-v1_2.generated.js";
export type { MediaAnalysis as MediaAnalysisV1_2 } from "./media-analysis-v1_2.generated.js";
export { default as mediaAnalysisV1_3Schema } from "./media-analysis-v1_3.schema.json";
export {
  MediaAnalysisSchema as MediaAnalysisV1_3Schema,
  TranscriptSchema as TranscriptV1_3Schema,
} from "./media-analysis-v1_3.generated.js";
export type { MediaAnalysis as MediaAnalysisV1_3 } from "./media-analysis-v1_3.generated.js";
export {
  MediaAnalysisSchema as MediaAnalysisV1_1Schema,
  AudioAnalysisSchema as AudioAnalysisV1_1Schema,
} from "./media-analysis-v1_1.generated.js";
export type {
  MediaAnalysis as MediaAnalysisV1_1,
  AudioAnalysis as AudioAnalysisV1_1,
} from "./media-analysis-v1_1.generated.js";
export {
  validateMediaAnalysisV1,
  validateMediaAnalysisV1_1,
  validateMediaAnalysisV1_2,
  validateMediaAnalysisV1_3,
  parseMediaAnalysis,
  migrateMediaAnalysisV1ToV1_1,
  migrateMediaAnalysisToV1_2,
  migrateMediaAnalysisToV1_3,
  analysisEvidence,
} from "./media-analysis-versions.js";
export {
  MediaAnalysisSchema,
  SpeechAnalysisSchema,
  TranscriptSchema,
  AudioAnalysisSchema,
  MediaMetadataSchema,
  SceneAnalysisSchema,
  FaceAnalysisSchema,
  ObjectAnalysisSchema,
  AnalyzerProvenanceSchema,
  TimeSchema as AnalysisTimeSchema,
} from "./media-analysis.generated.js";
export type {
  MediaAnalysis,
  SpeechAnalysis,
  Transcript,
  AudioAnalysis,
  MediaMetadata,
  SceneAnalysis,
  FaceAnalysis,
  ObjectAnalysis,
  AnalyzerProvenance,
  Time as AnalysisTime,
} from "./media-analysis.generated.js";

export { default as renderJobSchema } from "./render-job.schema.json";

export { default as toolManifestSchema } from "./tool-manifest.schema.json";
export { default as analysisJobSchema } from "./analysis-job.schema.json";
export * from "./analysis-failure-details.js";
export * from "./agent-run.js";
export * from "./agent-planning.js";
export * from "./platform-presets.js";
export * from "./revision.js";
export * from "./contact-sheets.js";
