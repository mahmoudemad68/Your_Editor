import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from "@nestjs/swagger";
import { DomainError, fontId, projectId } from "@editagent/domain";
import { FontRegistry } from "../application/fonts.js";
import { requireActor } from "./actor.js";
import {
  CompleteFontBody,
  FontDeclarationBody,
  FontDto,
  FontFileDto,
  FontListDto,
  FontRejectionDto,
  FontTagsBody,
  toDefaultFontDto,
  toFontDto,
} from "./font.dto.js";
import { BeginUploadResponseDto, toBeginUploadResponse } from "./upload.dto.js";

const DEFAULT_FONT_ID = /^[a-z][a-z-]{1,31}$/;

@ApiTags("fonts")
@ApiUnauthorizedResponse({ description: "Sign in is required." })
@ApiNotFoundResponse({ description: "The Project or font is not visible to the caller." })
@Controller("projects/:projectId/fonts")
export class FontsController {
  constructor(private readonly registry: FontRegistry) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "List the default fonts and the Project's validated fonts." })
  @ApiOkResponse({ type: FontListDto })
  @ApiBadRequestResponse({ description: "The Project id is not a UUIDv7." })
  async index(@Param("projectId") project: string, @Req() request: object): Promise<FontListDto> {
    const { fonts, defaults } = await this.registry.list(
      requireActor(request),
      routeId(project, projectId),
    );
    return { fonts: [...defaults.map(toDefaultFontDto), ...fonts.map(toFontDto)] };
  }

  @Post("uploads")
  @HttpCode(201)
  @ApiOperation({
    summary: "Begin a direct font upload. The browser PUTs bytes to object storage.",
  })
  @ApiCreatedResponse({ type: BeginUploadResponseDto })
  @ApiBadRequestResponse({ description: "The filename, MIME type, size, or SHA-256 is invalid." })
  @ApiForbiddenResponse({ description: "Only an Owner or Editor can change fonts." })
  @ApiUnprocessableEntityResponse({
    type: FontRejectionDto,
    description: "The declared type is a WOFF or WOFF2 web font. Nothing was signed.",
  })
  async begin(
    @Param("projectId") project: string,
    @Body() body: FontDeclarationBody,
    @Req() request: object,
  ): Promise<BeginUploadResponseDto> {
    return toBeginUploadResponse(
      await this.registry.begin(requireActor(request), routeId(project, projectId), body),
    );
  }

  @Post("uploads/complete")
  @HttpCode(201)
  @ApiOperation({
    summary:
      "Validate the uploaded font and register it. The same source returns the registered font.",
  })
  @ApiCreatedResponse({ type: FontDto })
  @ApiBadRequestResponse({ description: "The declared upload or a tag is not allowed." })
  @ApiForbiddenResponse({ description: "Only an Owner or Editor can change fonts." })
  @ApiConflictResponse({ description: "The stored object is missing or mismatched." })
  @ApiUnprocessableEntityResponse({
    type: FontRejectionDto,
    description: "The font was refused. The upload was discarded.",
  })
  @ApiResponse({ status: 502, description: "Object storage is unavailable." })
  @ApiResponse({
    status: 429,
    description: "The account asked for too many validations. Retry-After has the seconds.",
  })
  @ApiResponse({
    status: 503,
    description:
      "Font validation is busy or ran out of time. The upload is kept: repeat the request after the seconds in Retry-After.",
  })
  async complete(
    @Param("projectId") project: string,
    @Body() body: CompleteFontBody,
    @Req() request: object,
  ): Promise<FontDto> {
    return toFontDto(
      await this.registry.complete(requireActor(request), routeId(project, projectId), body),
    );
  }

  @Put(":fontId/tags")
  @ApiOperation({ summary: "Replace the category tags of a Project font." })
  @ApiOkResponse({ type: FontDto })
  @ApiBadRequestResponse({ description: "An id is not a UUIDv7 or a tag is not allowed." })
  @ApiForbiddenResponse({ description: "Only an Owner or Editor can change fonts." })
  async tag(
    @Param("projectId") project: string,
    @Param("fontId") font: string,
    @Body() body: FontTagsBody,
    @Req() request: object,
  ): Promise<FontDto> {
    return toFontDto(
      await this.registry.tag(
        requireActor(request),
        routeId(project, projectId),
        routeId(font, fontId),
        body.tags,
      ),
    );
  }

  @Get(":fontId/file")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Issue a temporary private GET URL for a validated or default font." })
  @ApiOkResponse({ type: FontFileDto })
  @ApiBadRequestResponse({ description: "An id is not valid." })
  @ApiResponse({ status: 502, description: "Object storage is unavailable." })
  async file(
    @Param("projectId") project: string,
    @Param("fontId") font: string,
    @Req() request: object,
  ): Promise<FontFileDto> {
    return this.registry.sign(
      requireActor(request),
      routeId(project, projectId),
      DEFAULT_FONT_ID.test(font) ? font : routeId(font, fontId),
    );
  }
}

function routeId<T>(value: string, parse: (value: string) => T): T {
  try {
    return parse(value);
  } catch (error) {
    if (error instanceof DomainError) throw new BadRequestException("An id must be a UUIDv7.");
    throw error;
  }
}
