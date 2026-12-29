import {
  type EditCommand,
  type ProjectId,
  type ProjectRepository,
  type TimelineSnapshot,
  type UserId,
} from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import {
  SilenceReviewConflict,
  confirmSilence,
  reviewSilence,
  silenceClip,
  silencePadding,
  type SilenceConflictCode,
  type ProposedSilenceCut,
  type SilenceEvidence,
} from "./silence-review.js";
import { TimelineConflict, type StoredTimeline, type TimelineStore } from "./timeline-editor.js";

export interface SilenceProposalRequest {
  readonly clipId: string;
  readonly paddingUs?: string;
}
export interface SilenceConfirmationRequest {
  /** Client identity of this confirmation. A repeat returns the same edit. */
  readonly requestId: string;
  readonly stateSha256: string;
  readonly analysisSha256: string;
  readonly clipId: string;
  readonly paddingUs: string;
  readonly confirmedIds: readonly string[];
}
/** What the creator confirmed. Stored with the command, next to the actor and the time. */
export interface SilenceConfirmation {
  readonly mode: "creator-reviewed";
  readonly clipId: string;
  readonly paddingUs: string;
  readonly sourceSha256: string;
  readonly analysisSha256: string;
  /** Composition time of the timeline version that was reviewed. */
  readonly cuts: readonly { id: string; startUs: string; endUs: string }[];
}
export interface SilenceDecision {
  readonly command: EditCommand;
  readonly confirmation: SilenceConfirmation;
}
export type ReadSilenceEvidence = (asset: string) => Promise<SilenceEvidence | null>;
export interface SilenceReceipt {
  readonly id: string;
  readonly status: "committed" | "undone";
  readonly createdAt: string;
  readonly confirmation: SilenceConfirmation;
  /** The caller's own edit, and still the latest change of the timeline. */
  readonly undoable: boolean;
}
export interface SilenceEditPort {
  /** Current analysis of a validated asset of the project, or null. */
  evidence(project: ProjectId, asset: string): Promise<SilenceEvidence | null>;
  /**
   * One transaction: locks the timeline and the actor's Owner/Editor membership, replays an equal
   * earlier request, and otherwise runs `decide` on the locked state, applies its command and
   * stores command, inverse and confirmation.
   */
  commit(
    edit: {
      readonly actor: UserId;
      readonly project: ProjectId;
      readonly timeline: string;
      readonly commandId: string;
      readonly requestId: string;
      readonly inputSha256: string;
    },
    decide: (stored: StoredTimeline, read: ReadSilenceEvidence) => Promise<SilenceDecision>,
  ): Promise<{ stored: StoredTimeline; commandId: string; confirmation: SilenceConfirmation }>;
  /** Restores the timeline exactly, while the actor's edit is still its latest change. */
  undo(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    commandId: string,
    expectedSha256: string,
  ): Promise<StoredTimeline>;
  history(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    stateSha256: string,
  ): Promise<readonly SilenceReceipt[]>;
}
const wire = ({ startUs, endUs }: { startUs: bigint; endUs: bigint }) => ({
  startUs: String(startUs),
  endUs: String(endUs),
});
const proposedCut = (cut: ProposedSilenceCut) => ({
  id: cut.id,
  timeline: wire(cut.timeline),
  source: wire(cut.source),
  silence: wire(cut.silence),
  loudestRmsDbfs: cut.loudestRmsDbfs,
});
const summary = ({ cuts }: SilenceConfirmation) => ({
  cutCount: cuts.length,
  removedUs: String(cuts.reduce((sum, c) => sum + BigInt(c.endUs) - BigInt(c.startUs), 0n)),
});
const editor = (stored: StoredTimeline): { timeline: TimelineSnapshot; stateSha256: string } => ({
  timeline: stored.timeline.toSnapshot(),
  stateSha256: stored.stateSha256,
});

/** Gives the shared, uncoded timeline conflict the closed code of this route. */
const conflictAs =
  (code: SilenceConflictCode) =>
  (error: unknown): never => {
    throw error instanceof TimelineConflict ? new SilenceReviewConflict(code) : error;
  };

/**
 * US-223, creator-reviewed silence removal. The application proposes, a signed-in Owner or Editor
 * confirms, and only then is the timeline edited. No tool, agent run or job calls this class.
 */
export class TimelineSilence {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly timelines: TimelineStore,
    private readonly edits: SilenceEditPort,
    private readonly newId: () => string,
  ) {}

  private async access(actor: UserId, project: ProjectId, write: boolean) {
    const loaded = await this.projects.findById(project);
    const role = loaded?.project.roleOf(actor);
    if (!loaded?.project.isListed() || !role) throw new ProjectNotFoundError();
    const canEdit = role === "owner" || role === "editor";
    if (write && !canEdit)
      throw new ProjectForbiddenError("Only an Owner or Editor can edit a timeline.");
    return canEdit;
  }

  /** Reads only. Any member who can read the timeline can see its proposal. */
  async propose(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    request: SilenceProposalRequest,
  ) {
    await this.access(actor, project, false);
    const paddingUs = silencePadding(request.paddingUs),
      stored = await this.timelines.load(project, timeline),
      evidence = await this.edits.evidence(
        project,
        silenceClip(stored.timeline, request.clipId).sourceId,
      ),
      review = reviewSilence(stored, request.clipId, paddingUs, evidence);
    await this.access(actor, project, false);
    return {
      mode: "creator-reviewed" as const,
      timelineId: timeline,
      clipId: request.clipId,
      stateSha256: stored.stateSha256,
      // reviewSilence refuses missing evidence.
      analysisSha256: evidence!.analysisSha256,
      paddingUs: String(paddingUs),
      cuts: review.cuts.map(proposedCut),
      remaining: review.remaining,
    };
  }

  async apply(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    request: SilenceConfirmationRequest,
  ) {
    await this.access(actor, project, true);
    // A timeline of another project is not found. Under the lock below it would be a conflict.
    await this.timelines.load(project, timeline);
    const paddingUs = silencePadding(request.paddingUs),
      confirmedIds = [...request.confirmedIds].sort(),
      commandId = this.newId();
    const result = await this.edits
      .commit(
        {
          actor,
          project,
          timeline,
          commandId,
          requestId: request.requestId,
          inputSha256: contentHash({
            timeline,
            stateSha256: request.stateSha256,
            analysisSha256: request.analysisSha256,
            clipId: request.clipId,
            paddingUs: String(paddingUs),
            confirmedIds,
          }),
        },
        async (stored, read) => {
          if (stored.stateSha256 !== request.stateSha256)
            throw new SilenceReviewConflict("stale_proposal");
          const evidence = await read(silenceClip(stored.timeline, request.clipId).sourceId);
          if (evidence?.analysisSha256 !== request.analysisSha256)
            throw new SilenceReviewConflict("stale_proposal");
          const { command, cuts } = confirmSilence(
            stored,
            request.clipId,
            paddingUs,
            evidence,
            confirmedIds,
            commandId,
          );
          return {
            command,
            confirmation: {
              mode: "creator-reviewed",
              clipId: request.clipId,
              paddingUs: String(paddingUs),
              sourceSha256: evidence.sourceSha256,
              analysisSha256: evidence.analysisSha256,
              cuts: cuts.map((c) => ({ id: c.id, ...wire(c.timeline) })),
            },
          };
        },
      )
      .catch(conflictAs("stale_proposal"));
    await this.access(actor, project, false);
    return {
      ...editor(result.stored),
      commandId: result.commandId,
      ...summary(result.confirmation),
    };
  }

  async undo(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    commandId: string,
    stateSha256: string,
  ) {
    await this.access(actor, project, true);
    await this.timelines.load(project, timeline);
    const stored = await this.edits
      .undo(actor, project, timeline, commandId, stateSha256)
      .catch(conflictAs("not_undoable"));
    await this.access(actor, project, false);
    return editor(stored);
  }

  /** Shared by all members and names no actor. The stored receipt keeps who confirmed what. */
  async history(actor: UserId, project: ProjectId, timeline: string) {
    await this.access(actor, project, false);
    const { stateSha256 } = await this.timelines.load(project, timeline),
      receipts = await this.edits.history(actor, project, timeline, stateSha256),
      canEdit = await this.access(actor, project, false);
    return receipts.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt,
      confirmedIds: r.confirmation.cuts.map((c) => c.id),
      ...summary(r.confirmation),
      undoable: r.undoable && canEdit,
    }));
  }
}
