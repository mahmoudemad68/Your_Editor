import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  ApiBody,
  ApiConflictResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiQuery,
  ApiTags,
  ApiTooManyRequestsResponse,
} from "@nestjs/swagger";
import { projectId, uuidV7 } from "@editagent/domain";
import {
  TIMELINE_HISTORY_PAGE,
  TIMELINE_MOVES_PER_MINUTE,
  TimelineVersions,
  type TimelineMove,
  type TimelineVersionKind,
} from "../application/timeline-versions.js";
import { requireActor } from "./actor.js";
import { editingBody, EDITING_HASH } from "./editing-body.js";

const HASH = "^[a-f0-9]{64}$";
/** Fits the integer column. */
const VERSION = /^[1-9][0-9]{0,8}$/;
class TimelineVersionAuthorDto {
  @ApiProperty({
    enum: ["user", "agent", "system"],
    description: "`system`: the author was never recorded, as for a state older than the history.",
  })
  kind!: "user" | "agent" | "system";
  @ApiProperty({ description: "The caller made this version. Other members are not named." })
  self!: boolean;
  @ApiProperty({ type: String, format: "uuid", nullable: true }) agentRunId!: string | null;
}
export class TimelineVersionDto {
  @ApiProperty({ type: "integer", minimum: 1 }) version!: number;
  @ApiProperty({ enum: ["created", "edit", "undo", "redo", "restore"] }) kind!: TimelineVersionKind;
  @ApiProperty() author!: TimelineVersionAuthorDto;
  @ApiProperty({
    type: [String],
    description: "Types of the edit commands, in order. Only an `edit` has any.",
  })
  commands!: string[];
  @ApiProperty({
    type: "integer",
    nullable: true,
    description: "The version that an undo, redo or restore brought back.",
  })
  sourceVersion!: number | null;
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
  @ApiProperty({
    description:
      "Its timeline is still kept. Otherwise the version cannot be read, compared or restored.",
  })
  available!: boolean;
  @ApiProperty({ format: "date-time" }) createdAt!: string;
}
export class TimelineVersionSnapshotDto extends TimelineVersionDto {
  @ApiProperty({ type: "object", additionalProperties: true, description: "Canonical timeline." })
  timeline!: object;
}
export class TimelineHistoryDto {
  @ApiProperty({ pattern: HASH, description: "The current state. Send it with the next change." })
  stateSha256!: string;
  @ApiProperty({ type: "integer" }) currentVersion!: number;
  @ApiProperty({ description: "Whether the caller can undo now." }) canUndo!: boolean;
  @ApiProperty({ description: "Whether the caller can redo now." }) canRedo!: boolean;
  @ApiProperty({ type: [TimelineVersionDto] }) versions!: TimelineVersionDto[];
}
class EntityChangesDto {
  @ApiProperty({ type: "integer" }) added!: number;
  @ApiProperty({ type: "integer" }) removed!: number;
  @ApiProperty({ type: "integer" }) changed!: number;
}
class DurationChangeDto {
  @ApiProperty({ description: "Decimal microseconds." }) before!: string;
  @ApiProperty({ description: "Decimal microseconds." }) after!: string;
}
class FrameSizeDto {
  @ApiProperty({ type: "integer" }) width!: number;
  @ApiProperty({ type: "integer" }) height!: number;
}
class FrameChangeDto {
  @ApiProperty() before!: FrameSizeDto;
  @ApiProperty() after!: FrameSizeDto;
}
export class TimelineDiffDto {
  @ApiProperty({ type: "integer" }) from!: number;
  @ApiProperty({ type: "integer" }) to!: number;
  @ApiProperty() durationUs!: DurationChangeDto;
  @ApiProperty() frame!: FrameChangeDto;
  @ApiProperty() sources!: EntityChangesDto;
  @ApiProperty() tracks!: EntityChangesDto;
  @ApiProperty() clips!: EntityChangesDto;
  @ApiProperty() transitions!: EntityChangesDto;
  @ApiProperty({ description: "Timed caption tracks." }) captions!: EntityChangesDto;
  @ApiProperty() audioMixChanged!: boolean;
  @ApiProperty() fontRolesChanged!: boolean;
}
export class MoveTimelineDto {
  @ApiProperty({ pattern: HASH, description: "The current state that the caller sees." })
  stateSha256!: string;
}
export class MovedTimelineDto {
  @ApiProperty({ type: "object", additionalProperties: true, description: "Canonical timeline." })
  timeline!: object;
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
  @ApiProperty({ type: "integer", description: "The current version after the change." })
  version!: number;
}
/** A 409 without a code means that `stateSha256` is no longer the current state. */
const conflict = (...codes: string[]) => ({
  description: `The timeline changed, or a closed \`code\`: ${codes.join(", ")}.`,
  schema: {
    type: "object",
    required: ["statusCode", "message"],
    properties: {
      statusCode: { type: "integer", enum: [409] },
      code: { type: "string", enum: codes },
      message: { type: "string" },
    },
  },
});
const expired = {
  description: "The timeline of this version is no longer kept. Nothing was changed.",
  schema: {
    type: "object",
    required: ["statusCode", "code", "message"],
    properties: {
      statusCode: { type: "integer", enum: [410] },
      code: { type: "string", enum: ["version_expired"] },
      message: { type: "string" },
    },
  },
};
const limited = {
  description: `More than ${TIMELINE_MOVES_PER_MINUTE.user} undo, redo and restore requests in a minute by the user, or ${TIMELINE_MOVES_PER_MINUTE.project} in the project. Retry-After has the seconds.`,
};
function versionNumber(value: string): number {
  if (!VERSION.test(value)) throw new BadRequestException("Invalid timeline version.");
  return Number(value);
}
/** One optional version number, and no other query field. */
function versionQuery(raw: Record<string, unknown>, name: string): number | undefined {
  const value = editingBody(raw, Object.hasOwn(raw, name) ? { [name]: VERSION } : {})[name];
  return value === undefined ? undefined : Number(value);
}

/** US-417 (docs/contracts/timeline-versions.md). */
@ApiTags("editing")
@Controller("projects/:projectId/timelines/:timelineId")
export class TimelineVersionsController {
  constructor(private readonly versions: TimelineVersions) {}

  @Get("versions")
  @ApiOperation({
    summary: `Versions of the timeline, newest first, ${TIMELINE_HISTORY_PAGE} a page.`,
  })
  @ApiQuery({
    name: "before",
    type: "integer",
    required: false,
    description: "Only versions below this one. Use the last version of a page for the next page.",
  })
  @ApiOkResponse({ type: TimelineHistoryDto })
  list(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Query() raw: Record<string, unknown>,
    @Req() request: object,
  ): Promise<TimelineHistoryDto> {
    const actor = requireActor(request);
    return this.versions.list(
      actor,
      projectId(project),
      uuidV7(timeline),
      versionQuery(raw, "before") ?? null,
    );
  }

  @Get("versions/:version")
  @ApiOperation({ summary: "One version with its timeline." })
  @ApiParam({ name: "version", type: "integer" })
  @ApiOkResponse({ type: TimelineVersionSnapshotDto })
  @ApiGoneResponse(expired)
  read(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Param("version") version: string,
    @Req() request: object,
  ): Promise<TimelineVersionSnapshotDto> {
    const actor = requireActor(request);
    return this.versions.read(actor, projectId(project), uuidV7(timeline), versionNumber(version));
  }

  @Get("versions/:version/diff")
  @ApiOperation({ summary: "Counts what a version changed." })
  @ApiParam({ name: "version", type: "integer" })
  @ApiQuery({
    name: "from",
    type: "integer",
    required: false,
    description: "The version to compare with. Default: the one before.",
  })
  @ApiOkResponse({ type: TimelineDiffDto })
  @ApiGoneResponse(expired)
  diff(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Param("version") version: string,
    @Query() raw: Record<string, unknown>,
    @Req() request: object,
  ): Promise<TimelineDiffDto> {
    const actor = requireActor(request);
    return this.versions.diff(
      actor,
      projectId(project),
      uuidV7(timeline),
      versionNumber(version),
      versionQuery(raw, "from"),
    );
  }

  @Post("versions/:version/restore")
  @HttpCode(200)
  @ApiOperation({ summary: "Save the exact timeline of an earlier version as the newest version." })
  @ApiParam({ name: "version", type: "integer" })
  @ApiBody({ type: MoveTimelineDto })
  @ApiOkResponse({ type: MovedTimelineDto })
  @ApiConflictResponse(conflict("not_undoable", "not_redoable"))
  @ApiGoneResponse(expired)
  @ApiTooManyRequestsResponse(limited)
  restore(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Param("version") version: string,
    @Body() raw: unknown,
    @Req() request: object,
  ): Promise<MovedTimelineDto> {
    const actor = requireActor(request);
    return this.move(actor, project, timeline, raw, {
      kind: "restore",
      version: versionNumber(version),
    });
  }

  @Post("undo")
  @HttpCode(200)
  @ApiOperation({ summary: "Undo the latest change, by any user or agent run." })
  @ApiBody({ type: MoveTimelineDto })
  @ApiOkResponse({ type: MovedTimelineDto })
  @ApiConflictResponse(conflict("nothing_to_undo", "not_undoable"))
  @ApiGoneResponse(expired)
  @ApiTooManyRequestsResponse(limited)
  undo(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Body() raw: unknown,
    @Req() request: object,
  ): Promise<MovedTimelineDto> {
    return this.move(requireActor(request), project, timeline, raw, { kind: "undo" });
  }

  @Post("redo")
  @HttpCode(200)
  @ApiOperation({ summary: "Redo the change that was undone last." })
  @ApiBody({ type: MoveTimelineDto })
  @ApiOkResponse({ type: MovedTimelineDto })
  @ApiConflictResponse(conflict("nothing_to_redo", "not_redoable"))
  @ApiGoneResponse(expired)
  @ApiTooManyRequestsResponse(limited)
  redo(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Body() raw: unknown,
    @Req() request: object,
  ): Promise<MovedTimelineDto> {
    return this.move(requireActor(request), project, timeline, raw, { kind: "redo" });
  }

  private move(
    actor: ReturnType<typeof requireActor>,
    project: string,
    timeline: string,
    raw: unknown,
    move: TimelineMove,
  ) {
    const { stateSha256 } = editingBody(raw, { stateSha256: EDITING_HASH });
    return this.versions.move(actor, projectId(project), uuidV7(timeline), stateSha256!, move);
  }
}
