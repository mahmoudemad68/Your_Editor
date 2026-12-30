import { BadRequestException, Controller, Get, Header, Param, Query, Req } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  DomainError,
  mediaAssetId,
  type MediaAssetId,
  projectId,
  type ProjectId,
} from "@editagent/domain";
import { GetMediaDetails } from "../application/media-details.js";
import { MediaLibrary } from "../application/media-library.js";
import {
  MediaLibraryResponseDto,
  MediaPreviewResponseDto,
  toLibraryItem,
} from "./media-library.dto.js";
import { requireActor } from "./actor.js";
import { MediaDetailsResponseDto, toMediaDetailsResponse } from "./media.dto.js";

@ApiTags("media")
@Controller("projects/:projectId/media")
export class MediaController {
  constructor(
    private readonly getMediaDetails: GetMediaDetails,
    private readonly library: MediaLibrary,
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "List persisted Project media and preview availability." })
  @ApiOkResponse({ type: MediaLibraryResponseDto })
  @ApiBadRequestResponse({ description: "The Project id is not a UUIDv7." })
  @ApiUnauthorizedResponse({ description: "Sign in is required." })
  @ApiNotFoundResponse({ description: "The Project is not visible to the caller." })
  async index(
    @Param("projectId") rawProjectId: string,
    @Req() request: object,
  ): Promise<MediaLibraryResponseDto> {
    const rows = await this.library.list(requireActor(request), parseProjectRouteId(rawProjectId));
    return { media: rows.map(({ asset, previews }) => toLibraryItem(asset, previews)) };
  }

  @Get(":mediaAssetId/preview")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Issue temporary private preview GET URLs after Project authorization.",
  })
  @ApiQuery({
    name: "speechAudio",
    required: false,
    enum: ["true"],
    description: "Also issue a URL for the extracted speech of the source.",
  })
  @ApiOkResponse({ type: MediaPreviewResponseDto })
  @ApiBadRequestResponse({
    description: "The Project id or MediaAsset id is not a UUIDv7, or speechAudio is not true.",
  })
  @ApiUnauthorizedResponse({ description: "Sign in is required." })
  @ApiNotFoundResponse({ description: "The MediaAsset is not visible to the caller." })
  async preview(
    @Param("projectId") rawProjectId: string,
    @Param("mediaAssetId") rawMediaAssetId: string,
    @Req() request: object,
    @Query("speechAudio") rawSpeechAudio?: unknown,
  ): Promise<MediaPreviewResponseDto> {
    const actor = requireActor(request);
    if (rawSpeechAudio !== undefined && rawSpeechAudio !== "true")
      throw new BadRequestException("speechAudio must be true or absent.");
    return this.library.preview(
      actor,
      parseProjectRouteId(rawProjectId),
      parseMediaAssetId(rawMediaAssetId),
      { speech: rawSpeechAudio === "true" },
    );
  }

  @Get(":mediaAssetId")
  @ApiOperation({
    summary: "Read persisted technical metadata. This request does not run FFprobe.",
  })
  @ApiOkResponse({ type: MediaDetailsResponseDto })
  @ApiBadRequestResponse({ description: "The Project id or MediaAsset id is not a UUIDv7." })
  @ApiUnauthorizedResponse({ description: "Sign in is required." })
  @ApiNotFoundResponse({ description: "The MediaAsset is not visible to the caller." })
  async show(
    @Param("projectId") rawProjectId: string,
    @Param("mediaAssetId") rawMediaAssetId: string,
    @Req() request: object,
  ): Promise<MediaDetailsResponseDto> {
    const asset = await this.getMediaDetails.execute(
      requireActor(request),
      parseProjectRouteId(rawProjectId),
      parseMediaAssetId(rawMediaAssetId),
    );
    return toMediaDetailsResponse(asset);
  }
}

function parseProjectRouteId(value: string): ProjectId {
  try {
    return projectId(value);
  } catch (error) {
    if (error instanceof DomainError) {
      throw new BadRequestException("projectId must be a UUIDv7.");
    }
    throw error;
  }
}

function parseMediaAssetId(value: string): MediaAssetId {
  try {
    return mediaAssetId(value);
  } catch (error) {
    if (error instanceof DomainError) {
      throw new BadRequestException("mediaAssetId must be a UUIDv7.");
    }
    throw error;
  }
}
