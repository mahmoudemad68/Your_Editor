import {
  DomainError,
  diffTimelines,
  type ProjectId,
  type ProjectRepository,
  type Timeline,
  type UserId,
} from "@editagent/domain";
import type { Clock } from "./clock.js";
import { LoginRateLimit } from "./login-rate-limit.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";
import type { StoredTimeline } from "./timeline-editor.js";

export type TimelineVersionKind = "created" | "edit" | "undo" | "redo" | "restore";
export type TimelineVersionAuthor =
  | { readonly kind: "user"; readonly id: string }
  | { readonly kind: "agent"; readonly runId: string }
  /** The state is older than the version history, or an operator wrote it. */
  | { readonly kind: "system" };
/** One saved state of a timeline. The database refuses to change or delete it. */
export interface TimelineVersion {
  readonly version: number;
  readonly kind: TimelineVersionKind;
  readonly author: TimelineVersionAuthor;
  /** Types of the edit commands, in order. Empty unless `kind` is `edit`. */
  readonly commands: readonly string[];
  /** The version that an undo, redo or restore brought back. */
  readonly sourceVersion: number | null;
  readonly stateSha256: string;
  /** Its timeline is still kept, so it can be read, compared and restored. */
  readonly available: boolean;
  readonly createdAt: string;
}
/** The change that an undo or a redo would make. */
export interface TimelineStep {
  /**
   * The authors of the personal edits (captions and reviewed silence removals) that it would revert
   * or repeat. Only the author of all of them may make it.
   */
  readonly authors: readonly string[];
}
export interface TimelineHistory {
  readonly stateSha256: string;
  readonly currentVersion: number;
  readonly undo: TimelineStep | null;
  readonly redo: TimelineStep | null;
  /** Newest first. */
  readonly versions: readonly TimelineVersion[];
}
export type TimelineMove =
  | { readonly kind: "undo" }
  | { readonly kind: "redo" }
  | { readonly kind: "restore"; readonly version: number };
export interface TimelineVersionPort {
  /**
   * The history below `before`, read at one moment. Null when the project has no such timeline.
   * `undo` and `redo` are null also when the state that they lead to is no longer kept.
   */
  history(
    project: ProjectId,
    timeline: string,
    before: number | null,
    limit: number,
  ): Promise<TimelineHistory | null>;
  /** Throws `TimelineStateExpired` when the timeline of this version is no longer kept. */
  read(
    project: ProjectId,
    timeline: string,
    version: number,
  ): Promise<{ version: TimelineVersion; timeline: Timeline } | null>;
  /**
   * One transaction: locks the timeline and the actor's Owner/Editor membership, compares the
   * expected state and saves the target state as a new version. A restore of the state that is
   * already current saves nothing. A move that would revert or repeat a personal edit of another user
   * is refused, and so is one to a state that is no longer kept. The receipts of the actor's own
   * personal edits follow the timeline.
   */
  move(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    expectedSha256: string,
    move: TimelineMove,
  ): Promise<{ stored: StoredTimeline; version: number }>;
}

const CONFLICTS = {
  nothing_to_undo: "This timeline has no change to undo.",
  nothing_to_redo: "This timeline has no undone change to redo.",
  not_redoable: "Only your own edit can be redone.",
} as const;
/** A 409 with a closed code. The timeline is unchanged. */
export class TimelineHistoryConflict extends Error {
  constructor(readonly code: keyof typeof CONFLICTS) {
    super(CONFLICTS[code]);
  }
}
/** A 410. The version is in the history, but retention removed its timeline (migration 0038). */
export class TimelineStateExpired extends Error {
  readonly code = "version_expired";
  constructor() {
    super("This version is too old: its timeline is no longer stored.");
  }
}
/** A 429. Nothing was read or changed. */
export class TimelineMovesLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Too many undo, redo and restore requests. Try again shortly.");
  }
}
export const TIMELINE_HISTORY_PAGE = 100;
/** Undo, redo and restore together, over all timelines of the user or the project. */
export const TIMELINE_MOVES_PER_MINUTE = { user: 60, project: 120 } as const;

/** US-417: earlier versions of a timeline, and undo, redo and restore across all its authors. */
export class TimelineVersions {
  private readonly userMoves = new LoginRateLimit(TIMELINE_MOVES_PER_MINUTE.user, 60_000);
  private readonly projectMoves = new LoginRateLimit(TIMELINE_MOVES_PER_MINUTE.project, 60_000);

  constructor(
    private readonly projects: ProjectRepository,
    private readonly versions: TimelineVersionPort,
    private readonly clock: Clock,
  ) {}

  /** The user first: requests above their own limit must not use up the project's. */
  private limitMoves(actor: UserId, project: ProjectId): void {
    const now = Number(this.clock.now());
    for (const [limit, key] of [
      [this.userMoves, actor],
      [this.projectMoves, project],
    ] as const)
      if (!limit.allow(key, now))
        throw new TimelineMovesLimited(Math.ceil(limit.retryAfterMs(key, now) / 1000));
  }

  private async access(actor: UserId, project: ProjectId, write: boolean) {
    const loaded = await this.projects.findById(project);
    const role = loaded?.project.roleOf(actor);
    if (!loaded?.project.isListed() || !role) throw new ProjectNotFoundError();
    const canEdit = role === "owner" || role === "editor";
    if (write && !canEdit)
      throw new ProjectForbiddenError("Only an Owner or Editor can edit a timeline.");
    return canEdit;
  }

  async list(actor: UserId, project: ProjectId, timeline: string, before: number | null) {
    await this.access(actor, project, false);
    const history = await this.versions.history(project, timeline, before, TIMELINE_HISTORY_PAGE);
    if (!history) throw new ProjectNotFoundError();
    const canEdit = await this.access(actor, project, false),
      allowed = (step: TimelineStep | null) =>
        canEdit && step !== null && step.authors.every((author) => author === actor);
    return {
      stateSha256: history.stateSha256,
      currentVersion: history.currentVersion,
      canUndo: allowed(history.undo),
      canRedo: allowed(history.redo),
      versions: history.versions.map((version) => view(version, actor)),
    };
  }

  private async load(project: ProjectId, timeline: string, version: number) {
    const found = await this.versions.read(project, timeline, version);
    if (!found) throw new ProjectNotFoundError();
    return found;
  }

  async read(actor: UserId, project: ProjectId, timeline: string, version: number) {
    await this.access(actor, project, false);
    const found = await this.load(project, timeline, version);
    await this.access(actor, project, false);
    return { ...view(found.version, actor), timeline: found.timeline.toSnapshot() };
  }

  /** Compares with the version before, unless `from` names another one. */
  async diff(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    version: number,
    from = version - 1,
  ) {
    await this.access(actor, project, false);
    if (from < 1) throw new DomainError("The first version has no version before it.");
    const [before, after] = await Promise.all([
      this.load(project, timeline, from),
      this.load(project, timeline, version),
    ]);
    await this.access(actor, project, false);
    return { from, to: version, ...diffTimelines(before.timeline, after.timeline) };
  }

  async move(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    stateSha256: string,
    move: TimelineMove,
  ) {
    await this.access(actor, project, true);
    this.limitMoves(actor, project);
    // A timeline of another project is not found. Under the lock it would be a conflict.
    if (!(await this.versions.history(project, timeline, null, 1)))
      throw new ProjectNotFoundError();
    const { stored, version } = await this.versions.move(
      actor,
      project,
      timeline,
      stateSha256,
      move,
    );
    await this.access(actor, project, false);
    return {
      timeline: stored.timeline.toSnapshot(),
      stateSha256: stored.stateSha256,
      version,
    };
  }
}

/** Like the caption and silence histories, it does not name another member to the caller. */
function view({ author, ...version }: TimelineVersion, actor: UserId) {
  return {
    ...version,
    commands: [...version.commands],
    author: {
      kind: author.kind,
      self: author.kind === "user" && author.id === actor,
      agentRunId: author.kind === "agent" ? author.runId : null,
    },
  };
}
