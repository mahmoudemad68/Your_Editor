import { BadRequestException, Body, Controller, Get, Param, Post, Req } from "@nestjs/common";
import {
  ApiBody,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiResponse,
  type ApiResponseSchemaHost,
} from "@nestjs/swagger";
import { contactSheetsOpenApiSchema, renderValidationOpenApiSchema } from "@editagent/schemas";
import {
  isLoudnessTarget,
  LOUDNESS_BOUNDS,
  projectId,
  RENDER_PROFILES,
  type LoudnessTarget,
  type RenderProfile,
  uuidV7,
} from "@editagent/domain";
import { TimelineExports } from "../application/timeline-exports.js";
import { requireActor } from "./actor.js";
import { editingBody, EDITING_HASH, EDITING_REQUEST } from "./editing-body.js";

const RENDER_PROFILE = new RegExp(`^(?:${RENDER_PROFILES.join("|")})$`);
const bounds = (key: keyof LoudnessTarget) => ({
  minimum: LOUDNESS_BOUNDS[key][0],
  maximum: LOUDNESS_BOUNDS[key][1],
});
export class LoudnessTargetDto implements LoudnessTarget {
  @ApiProperty({ ...bounds("integratedLufs"), example: -14 }) integratedLufs!: number;
  @ApiProperty({ ...bounds("toleranceLu"), example: 1 }) toleranceLu!: number;
  @ApiProperty({ ...bounds("maxTruePeakDbtp"), example: -1 }) maxTruePeakDbtp!: number;
}
export class RenderTimelineDto {
  @ApiProperty() stateSha256!: string;
  @ApiProperty() requestId!: string;
  @ApiPropertyOptional({ enum: RENDER_PROFILES, description: "Defaults to final." })
  profile?: RenderProfile;
  @ApiPropertyOptional({
    type: LoudnessTargetDto,
    description:
      "Normalizes the sound to this programme loudness; an export that misses it fails. Without it the levels of the timeline stay.",
  })
  loudness?: LoudnessTargetDto;
}
@ApiTags("editing")
@Controller("projects/:projectId")
export class TimelineExportsController {
  constructor(private readonly exports: TimelineExports) {}
  @Post("timelines/:timelineId/render")
  @ApiBody({ type: RenderTimelineDto })
  start(
    @Param("projectId") project: string,
    @Param("timelineId") id: string,
    @Body() raw: unknown,
    @Req() request: object,
  ) {
    const actor = requireActor(request);
    const chosen = raw !== null && typeof raw === "object" && Object.hasOwn(raw, "profile");
    const { loudness, ...fields } = { ...(raw as Partial<RenderTimelineDto> | null) },
      normalized = raw !== null && typeof raw === "object" && Object.hasOwn(raw, "loudness");
    if (normalized && !isLoudnessTarget(loudness))
      throw new BadRequestException("Invalid editing parameters.");
    const body = editingBody(normalized ? fields : raw, {
      stateSha256: EDITING_HASH,
      requestId: EDITING_REQUEST,
      ...(chosen ? { profile: RENDER_PROFILE } : {}),
    });
    return this.exports.start(
      actor,
      projectId(project),
      uuidV7(id),
      body.stateSha256!,
      body.requestId!,
      (body.profile as RenderProfile | undefined) ?? "final",
      loudness,
    );
  }
  @Get("exports/:jobId")
  read(@Param("projectId") project: string, @Param("jobId") id: string, @Req() request: object) {
    return this.exports.read(requireActor(request), projectId(project), uuidV7(id));
  }
  @Post("exports/:jobId/cancel")
  cancel(@Param("projectId") project: string, @Param("jobId") id: string, @Req() request: object) {
    return this.exports.cancel(requireActor(request), projectId(project), uuidV7(id));
  }
  @Get("exports/:jobId/download")
  download(
    @Param("projectId") project: string,
    @Param("jobId") id: string,
    @Req() request: object,
  ) {
    return this.exports.download(requireActor(request), projectId(project), uuidV7(id));
  }
  @Get("exports/:jobId/validation")
  @ApiResponse({
    status: 200,
    schema: renderValidationOpenApiSchema as ApiResponseSchemaHost["schema"],
  })
  validation(
    @Param("projectId") project: string,
    @Param("jobId") id: string,
    @Req() request: object,
  ) {
    return this.exports.validation(requireActor(request), projectId(project), uuidV7(id));
  }
  @Get("exports/:jobId/contact-sheets")
  @ApiResponse({
    status: 200,
    schema: contactSheetsOpenApiSchema as ApiResponseSchemaHost["schema"],
  })
  @ApiResponse({
    status: 409,
    schema: {
      type: "object",
      required: ["statusCode", "code", "message"],
      properties: {
        statusCode: { type: "integer", enum: [409] },
        code: { type: "string", enum: ["export_not_completed", "contact_sheets_unavailable"] },
        message: { type: "string" },
      },
    },
  })
  contactSheets(
    @Param("projectId") project: string,
    @Param("jobId") id: string,
    @Req() request: object,
  ) {
    return this.exports.contactSheets(requireActor(request), projectId(project), uuidV7(id));
  }
}
