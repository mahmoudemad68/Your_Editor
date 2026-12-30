import { MediaInspectionJobs, type InspectionJobs } from "./application/inspection-job.js";
import { AGENT_RUNS, type AgentRenderTraces, type AgentRuns } from "./application/agent-runs.js";
import { AgentRunsController } from "./presentation/agent-runs.controller.js";
import { TimelineEditor } from "./application/timeline-editor.js";
import { TimelineCaptions } from "./application/timeline-captions.js";
import { TimelineCaptionsController } from "./presentation/timeline-captions.controller.js";
import { TimelineSilence } from "./application/timeline-silence.js";
import { TimelineSilenceController } from "./presentation/timeline-silence.controller.js";
import { TimelineVersions } from "./application/timeline-versions.js";
import { TimelineVersionsController } from "./presentation/timeline-versions.controller.js";
import { TimelineEditorController } from "./presentation/timeline-editor.controller.js";
import { TimelineExports } from "./application/timeline-exports.js";
import { TimelineExportsController } from "./presentation/timeline-exports.controller.js";
import { type AnalysisReader } from "@editagent/analysis-core";
import { GetMediaAnalysis } from "./application/media-analysis.js";
import { MediaAnalysisController } from "./presentation/media-analysis.controller.js";
import { InspectionJobController } from "./presentation/inspection-job.controller.js";
import { ProjectJobEvents } from "./application/job-events.js";
import { JobEventsController } from "./presentation/job-events.controller.js";
import { type JobEventSubscriber } from "@editagent/domain";
import { MultipartUploads } from "./application/multipart-uploads.js";
import { MultipartController } from "./presentation/multipart.controller.js";
import type { UploadSessionRepository } from "@editagent/domain";
import { GetCurrentUser } from "./application/current-user.js";
import { type DynamicModule, Module } from "@nestjs/common";
import { type MediaAssetRepository, type ProjectRepository } from "@editagent/domain";
import {
  type Clock,
  type MediaAssetIdGenerator,
  type ProjectIdGenerator,
} from "./application/clock.js";
import {
  CreateProject,
  DeleteProject,
  ListProjects,
  RenameProject,
} from "./application/projects.js";
import { FontRegistry } from "./application/fonts.js";
import { ProjectCreativeMemory } from "./application/creative-memory.js";
import { CreativeMemoryController } from "./presentation/creative-memory.controller.js";
import { FontsController } from "./presentation/fonts.controller.js";
import { GetMediaDetails } from "./application/media-details.js";
import { SpeechBudget } from "./application/speech-budget.js";
import {
  MediaLibrary,
  type DerivedAssetReader,
  type PreviewObjectStorage,
} from "./application/media-library.js";
import { type ReadinessProbe } from "./application/health.js";
import {
  BeginMediaUpload,
  CompleteMediaUpload,
  type UploadPublication,
} from "./application/uploads.js";
import { createServiceLogger, type JsonLogger } from "@editagent/shared";
import { ApiRequestLog } from "./presentation/api-request-log.js";
import {
  HealthController,
  READINESS_PROBE,
  ReadyController,
} from "./presentation/health.controller.js";
import { MediaController } from "./presentation/media.controller.js";
import { ProjectsController } from "./presentation/projects.controller.js";
import { UploadsController } from "./presentation/uploads.controller.js";
import {
  AUTH_COOKIE_SECURE,
  AUTH_NOW,
  AUTH_TRUSTED_PROXIES,
  AuthController,
} from "./presentation/auth.controller.js";
import { AUTH_TRUSTED_ORIGINS, LoginOriginGuard } from "./presentation/login-origin.js";
import {
  type LiveSessions,
  LoginUser,
  LogoutUser,
  RefreshAccess,
  RegisterUser,
} from "./application/authentication.js";
import { type SessionTokens } from "./application/session-tokens.js";

export interface ApiComposition {
  readonly fonts?: FontRegistry;
  readonly creativeMemory?: ProjectCreativeMemory;
  readonly timelineCaptions?: TimelineCaptions;
  readonly timelineSilence?: Pick<TimelineSilence, "propose" | "apply" | "undo" | "history">;
  readonly timelineVersions?: Pick<TimelineVersions, "list" | "read" | "diff" | "move">;
  readonly agentRuns?: AgentRuns;
  /** Lets the render request of an agent run join the trace of the run. */
  readonly renderTraces?: AgentRenderTraces;
  readonly editor?: Pick<TimelineEditor, "create" | "read" | "edit">;
  readonly timelineExports?: Pick<TimelineExports, "start" | "read" | "cancel" | "download">;
  readonly analysis?: AnalysisReader;
  readonly jobEvents?: JobEventSubscriber;
  readonly inspectionJobs?: InspectionJobs;
  readonly projects: ProjectRepository;
  readonly clock: Clock;
  readonly ids: ProjectIdGenerator;
  readonly media: MediaAssetRepository;
  readonly derivedAssets?: DerivedAssetReader;
  readonly objects: PreviewObjectStorage;
  readonly mediaIds: MediaAssetIdGenerator;
  readonly presignTtlSeconds: number;
  readonly uploadSessions?: UploadSessionRepository;
  readonly logger?: JsonLogger;
  readonly publication?: UploadPublication;
  readonly readiness?: ReadinessProbe;
  readonly auth?: {
    readonly currentUser: GetCurrentUser;
    readonly register: RegisterUser;
    readonly login: LoginUser;
    readonly refresh: RefreshAccess;
    readonly logout: LogoutUser;
    readonly tokens: SessionTokens;
    readonly sessions: LiveSessions;
    readonly now: () => bigint;
    readonly cookieSecure: boolean;
    readonly trustedOrigins: readonly string[];
    readonly trustedProxies: readonly string[];
  };
}

function createFallbackLogger(): JsonLogger {
  return createServiceLogger("api");
}

/** Composition root. It wires use cases to a repository. It does not contain Project rules. */
@Module({})
export class AppModule {
  static register(composition: ApiComposition): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        ReadyController,
        ProjectsController,
        UploadsController,
        MediaController,
        ...(composition.fonts === undefined ? [] : [FontsController]),
        ...(composition.creativeMemory === undefined ? [] : [CreativeMemoryController]),
        ...(composition.agentRuns === undefined ? [] : [AgentRunsController]),
        ...(composition.editor === undefined ? [] : [TimelineEditorController]),
        ...(composition.timelineCaptions === undefined ? [] : [TimelineCaptionsController]),
        ...(composition.timelineSilence === undefined ? [] : [TimelineSilenceController]),
        ...(composition.timelineVersions === undefined ? [] : [TimelineVersionsController]),
        ...(composition.timelineExports === undefined ? [] : [TimelineExportsController]),
        ...(composition.analysis === undefined ? [] : [MediaAnalysisController]),
        ...(composition.inspectionJobs === undefined ? [] : [InspectionJobController]),
        ...(composition.jobEvents === undefined ? [] : [JobEventsController]),
        ...(composition.uploadSessions === undefined ? [] : [MultipartController]),
        ...(composition.auth === undefined ? [] : [AuthController]),
      ],
      providers: [
        ...(composition.fonts === undefined
          ? []
          : [{ provide: FontRegistry, useValue: composition.fonts }]),
        ...(composition.creativeMemory === undefined
          ? []
          : [{ provide: ProjectCreativeMemory, useValue: composition.creativeMemory }]),
        ...(composition.timelineCaptions === undefined
          ? []
          : [{ provide: TimelineCaptions, useValue: composition.timelineCaptions }]),
        ...(composition.timelineSilence === undefined
          ? []
          : [{ provide: TimelineSilence, useValue: composition.timelineSilence }]),
        ...(composition.timelineVersions === undefined
          ? []
          : [{ provide: TimelineVersions, useValue: composition.timelineVersions }]),
        ...(composition.agentRuns === undefined
          ? []
          : [{ provide: AGENT_RUNS, useValue: composition.agentRuns }]),
        ...(composition.timelineExports === undefined
          ? []
          : [{ provide: TimelineExports, useValue: composition.timelineExports }]),
        ...(composition.editor === undefined
          ? []
          : [{ provide: TimelineEditor, useValue: composition.editor }]),
        ...(composition.analysis === undefined
          ? []
          : [
              {
                provide: GetMediaAnalysis,
                useValue: new GetMediaAnalysis(
                  new GetMediaDetails(composition.projects, composition.media),
                  composition.analysis,
                  composition.media,
                ),
              },
            ]),
        ...(composition.inspectionJobs === undefined
          ? []
          : [
              {
                provide: MediaInspectionJobs,
                useValue: new MediaInspectionJobs(
                  new GetMediaDetails(composition.projects, composition.media),
                  composition.projects,
                  composition.inspectionJobs,
                ),
              },
            ]),
        ...(composition.jobEvents === undefined
          ? []
          : [
              {
                provide: ProjectJobEvents,
                useValue: new ProjectJobEvents(composition.projects, composition.jobEvents),
              },
            ]),
        ...(composition.uploadSessions === undefined
          ? []
          : [
              {
                provide: MultipartUploads,
                useValue: new MultipartUploads(
                  composition.projects,
                  composition.uploadSessions,
                  composition.objects,
                  composition.media,
                  composition.mediaIds,
                  composition.clock,
                  composition.presignTtlSeconds,
                  composition.publication,
                  composition.analysis,
                ),
              },
            ]),
        ...(composition.auth === undefined
          ? []
          : [
              { provide: GetCurrentUser, useValue: composition.auth.currentUser },
              { provide: RegisterUser, useValue: composition.auth.register },
              { provide: LoginUser, useValue: composition.auth.login },
              { provide: RefreshAccess, useValue: composition.auth.refresh },
              { provide: LogoutUser, useValue: composition.auth.logout },
              { provide: AUTH_NOW, useValue: composition.auth.now },
              { provide: AUTH_COOKIE_SECURE, useValue: composition.auth.cookieSecure },
              { provide: AUTH_TRUSTED_PROXIES, useValue: composition.auth.trustedProxies },
              { provide: AUTH_TRUSTED_ORIGINS, useValue: composition.auth.trustedOrigins },
              LoginOriginGuard,
            ]),
        {
          provide: CreateProject,
          useValue: new CreateProject(composition.projects, composition.ids, composition.clock),
        },
        {
          provide: RenameProject,
          useValue: new RenameProject(composition.projects, composition.clock),
        },
        {
          provide: ListProjects,
          useValue: new ListProjects(composition.projects),
        },
        {
          provide: DeleteProject,
          useValue: new DeleteProject(composition.projects, composition.clock),
        },
        {
          provide: BeginMediaUpload,
          useValue: new BeginMediaUpload(
            composition.projects,
            composition.objects,
            composition.clock,
            composition.presignTtlSeconds,
          ),
        },
        {
          provide: MediaLibrary,
          useValue: new MediaLibrary(
            composition.projects,
            composition.media,
            composition.derivedAssets ?? {
              async listByMediaAsset() {
                return [];
              },
            },
            composition.objects,
            composition.presignTtlSeconds,
            new SpeechBudget(composition.clock),
          ),
        },
        {
          provide: GetMediaDetails,
          useValue: new GetMediaDetails(composition.projects, composition.media),
        },
        {
          provide: READINESS_PROBE,
          useValue: composition.readiness ?? {
            async check(): Promise<boolean> {
              return false;
            },
          },
        },
        {
          provide: ApiRequestLog,
          useValue: new ApiRequestLog(composition.logger ?? createFallbackLogger()),
        },
        {
          provide: CompleteMediaUpload,
          useValue: new CompleteMediaUpload(
            composition.projects,
            composition.media,
            composition.objects,
            composition.mediaIds,
            composition.clock,
            composition.publication,
            composition.analysis,
          ),
        },
      ],
    };
  }
}
