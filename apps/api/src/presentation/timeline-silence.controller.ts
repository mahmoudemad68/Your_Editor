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
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { MAX_RANGE_REMOVALS, projectId, uuidV7 } from "@editagent/domain";
import {
  DEFAULT_SILENCE_PADDING_US,
  MAX_SILENCE_PADDING_US,
  MIN_SILENCE_PADDING_US,
} from "../application/silence-review.js";
import { TimelineSilence } from "../application/timeline-silence.js";
import { requireActor } from "./actor.js";
import { editingBody, EDITING_HASH, EDITING_TIME, EDITING_UUID } from "./editing-body.js";

const HASH = "^[a-f0-9]{64}$";
const PADDING = `Decimal microseconds, ${MIN_SILENCE_PADDING_US} to ${MAX_SILENCE_PADDING_US}: sound kept at each end of a silence and around speech.`;
class SilenceSpanDto {
  @ApiProperty({ description: "Decimal microseconds, inclusive." }) startUs!: string;
  @ApiProperty({ description: "Decimal microseconds, exclusive." }) endUs!: string;
}
class SilenceCutDto {
  @ApiProperty({ pattern: HASH, description: "Confirm the cut with this ID." }) id!: string;
  @ApiProperty({ description: "What the edit removes, in time of the current timeline." })
  timeline!: SilenceSpanDto;
  @ApiProperty({ description: "The same cut in the source media." }) source!: SilenceSpanDto;
  @ApiProperty({ description: "The measured silence that contains the cut, in the source media." })
  silence!: SilenceSpanDto;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Loudest measured level inside the cut, or null. It is not a confidence.",
  })
  loudestRmsDbfs!: number | null;
}
export class SilenceProposalDto {
  @ApiProperty({ enum: ["creator-reviewed"] }) mode!: "creator-reviewed";
  @ApiProperty({ format: "uuid" }) timelineId!: string;
  @ApiProperty({ format: "uuid" }) clipId!: string;
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
  @ApiProperty({ pattern: HASH }) analysisSha256!: string;
  @ApiProperty({ description: PADDING }) paddingUs!: string;
  @ApiProperty({ type: [SilenceCutDto] }) cuts!: SilenceCutDto[];
  @ApiProperty({ description: "Later silences of the clip that do not fit one edit." })
  remaining!: number;
}
export class ConfirmSilenceDto {
  @ApiProperty({ format: "uuid", description: "A repeat with this ID returns the same edit." })
  requestId!: string;
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
  @ApiProperty({ pattern: HASH }) analysisSha256!: string;
  @ApiProperty({ format: "uuid" }) clipId!: string;
  @ApiProperty({ description: "The paddingUs of the proposal." }) paddingUs!: string;
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_RANGE_REMOVALS,
    uniqueItems: true,
    description: "IDs of the proposed cuts that the creator confirmed.",
  })
  confirmedIds!: string[];
}
class SilenceTimelineDto {
  @ApiProperty({ type: "object", additionalProperties: true, description: "Canonical timeline." })
  timeline!: object;
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
}
export class ConfirmedSilenceDto extends SilenceTimelineDto {
  @ApiProperty({ format: "uuid", description: "Undo the edit with this ID." }) commandId!: string;
  @ApiProperty() cutCount!: number;
  @ApiProperty({ description: "Decimal microseconds." }) removedUs!: string;
}
export class SilenceReceiptDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty({ enum: ["committed", "undone"] }) status!: "committed" | "undone";
  @ApiProperty({ format: "date-time" }) createdAt!: string;
  @ApiProperty({ type: [String] }) confirmedIds!: string[];
  @ApiProperty() cutCount!: number;
  @ApiProperty({ description: "Decimal microseconds." }) removedUs!: string;
  @ApiProperty({ description: "The caller's own edit, and still the latest timeline change." })
  undoable!: boolean;
}
export class UndoSilenceDto {
  @ApiProperty({ pattern: HASH }) stateSha256!: string;
}
const conflict = (...codes: string[]) => ({
  description: `Closed \`code\` values: ${codes.join(", ")}.`,
  schema: {
    type: "object",
    required: ["statusCode", "code", "message"],
    properties: {
      statusCode: { type: "integer", enum: [409] },
      code: { type: "string", enum: codes },
      message: { type: "string" },
    },
  },
});

function confirmation(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BadRequestException("Invalid editing parameters.");
  const { confirmedIds, ...basis } = raw as Record<string, unknown>;
  const body = editingBody(basis, {
    requestId: EDITING_UUID,
    stateSha256: EDITING_HASH,
    analysisSha256: EDITING_HASH,
    clipId: EDITING_UUID,
    paddingUs: EDITING_TIME,
  });
  if (
    !Array.isArray(confirmedIds) ||
    confirmedIds.length < 1 ||
    confirmedIds.length > MAX_RANGE_REMOVALS ||
    confirmedIds.some((id) => typeof id !== "string" || EDITING_HASH.exec(id)?.[0] !== id) ||
    new Set(confirmedIds).size !== confirmedIds.length
  )
    throw new BadRequestException("Invalid editing parameters.");
  return {
    requestId: body.requestId!,
    stateSha256: body.stateSha256!,
    analysisSha256: body.analysisSha256!,
    clipId: body.clipId!,
    paddingUs: body.paddingUs!,
    confirmedIds: confirmedIds as string[],
  };
}

/** Creator-reviewed mode only (docs/contracts/silence-review.md). CP2 still blocks automatic use. */
@ApiTags("editing")
@Controller("projects/:projectId/timelines/:timelineId/silence-removals")
export class TimelineSilenceController {
  constructor(private readonly silence: TimelineSilence) {}

  @Get("proposal")
  @ApiOperation({ summary: "Propose silences of one clip for review. Changes nothing." })
  @ApiQuery({ name: "clipId", type: String, format: "uuid" })
  @ApiQuery({
    name: "paddingUs",
    type: String,
    required: false,
    description: `${PADDING} Default ${DEFAULT_SILENCE_PADDING_US}.`,
  })
  @ApiOkResponse({ type: SilenceProposalDto })
  @ApiConflictResponse(
    conflict("analysis_unavailable", "silence_not_measured", "transcript_unavailable"),
  )
  propose(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Query() raw: Record<string, unknown>,
    @Req() request: object,
  ): Promise<SilenceProposalDto> {
    const actor = requireActor(request);
    const query = editingBody(raw, {
      clipId: EDITING_UUID,
      ...(Object.hasOwn(raw, "paddingUs") ? { paddingUs: EDITING_TIME } : {}),
    });
    return this.silence.propose(actor, projectId(project), uuidV7(timeline), {
      clipId: query.clipId!,
      ...(query.paddingUs === undefined ? {} : { paddingUs: query.paddingUs }),
    });
  }

  @Get()
  @ApiOperation({ summary: "Confirmed silence edits of the timeline, newest first, at most 100." })
  @ApiOkResponse({ type: [SilenceReceiptDto] })
  history(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Req() request: object,
  ): Promise<SilenceReceiptDto[]> {
    return this.silence.history(requireActor(request), projectId(project), uuidV7(timeline));
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: "Remove the silences the creator confirmed, as one undoable edit." })
  @ApiBody({ type: ConfirmSilenceDto })
  @ApiOkResponse({ type: ConfirmedSilenceDto })
  @ApiConflictResponse(
    conflict(
      "stale_proposal",
      "request_reused",
      "analysis_unavailable",
      "silence_not_measured",
      "transcript_unavailable",
    ),
  )
  apply(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Body() raw: unknown,
    @Req() request: object,
  ): Promise<ConfirmedSilenceDto> {
    const actor = requireActor(request);
    return this.silence.apply(actor, projectId(project), uuidV7(timeline), confirmation(raw));
  }

  @Post(":commandId/undo")
  @HttpCode(200)
  @ApiOperation({ summary: "Undo the caller's own edit while it is the latest timeline change." })
  @ApiBody({ type: UndoSilenceDto })
  @ApiOkResponse({ type: SilenceTimelineDto })
  @ApiConflictResponse(conflict("not_undoable"))
  undo(
    @Param("projectId") project: string,
    @Param("timelineId") timeline: string,
    @Param("commandId") command: string,
    @Body() raw: unknown,
    @Req() request: object,
  ): Promise<SilenceTimelineDto> {
    const actor = requireActor(request),
      { stateSha256 } = editingBody(raw, { stateSha256: EDITING_HASH });
    return this.silence.undo(
      actor,
      projectId(project),
      uuidV7(timeline),
      uuidV7(command),
      stateSha256!,
    );
  }
}
