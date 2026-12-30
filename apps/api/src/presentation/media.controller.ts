import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  DomainError,
  mediaAssetId,
  type MediaAssetId,
  microseconds,
  projectId,
  type ProjectId,
} from "@editagent/domain";
import { GetMediaDetails } from "../application/media-details.js";
import { MediaLibrary, SpeechNotAvailable } from "../application/media-library.js";
import { MAX_SPEECH_SLICE_US, type SpeechRange } from "../application/speech-slice.js";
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
    description: "Also tell whether the extracted speech of the source can be heard.",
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

  @Get(":mediaAssetId/speech")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @ApiOperation({
    summary: "Read the extracted speech of one source time range, after Project authorization.",
    description:
      "A complete 16 kHz mono 16-bit WAV file with the samples in [startUs, endUs) and no others.",
  })
  @ApiQuery({ name: "startUs", description: "Source time in integer microseconds." })
  @ApiQuery({
    name: "endUs",
    description: "Source time in integer microseconds, at most 300000000 after startUs.",
  })
  @ApiProduces("audio/wav")
  @ApiOkResponse({ schema: { type: "string", format: "binary" } })
  @ApiBadRequestResponse({
    description: "The Project id or MediaAsset id is not a UUIDv7, or the range is not valid.",
  })
  @ApiUnauthorizedResponse({ description: "Sign in is required." })
  @ApiNotFoundResponse({
    description: "The MediaAsset is not visible to the caller, or has no speech for the range.",
  })
  @ApiResponse({ status: 502, description: "Object storage is unavailable." })
  async speech(
    @Param("projectId") rawProjectId: string,
    @Param("mediaAssetId") rawMediaAssetId: string,
    @Req() request: object,
    @Res({ passthrough: true })
    reply: { once(event: "close", listener: () => void): unknown },
    @Query("startUs") startUs?: unknown,
    @Query("endUs") endUs?: unknown,
  ): Promise<StreamableFile> {
    const actor = requireActor(request);
    const gone = new AbortController();
    // A listener who moved on needs no more of the file. After a reply nothing is waiting.
    reply.once("close", () => gone.abort());
    try {
      const wav = await this.library.speech(
        actor,
        parseProjectRouteId(rawProjectId),
        parseMediaAssetId(rawMediaAssetId),
        parseSpeechRange(startUs, endUs),
        gone.signal,
      );
      return new StreamableFile(wav, { type: "audio/wav", length: wav.byteLength });
    } catch (error) {
      if (error instanceof SpeechNotAvailable) throw new NotFoundException(error.message);
      throw error;
    }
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

function parseSpeechRange(startUs: unknown, endUs: unknown): SpeechRange {
  const time = (value: unknown): bigint => {
    // Longer numbers are past the longest media, and are not worth parsing.
    if (typeof value === "string" && value.length <= 12)
      try {
        return microseconds(value);
      } catch {
        // Falls through to the same answer.
      }
    throw new BadRequestException("startUs and endUs must be integer microseconds.");
  };
  const range = { startUs: time(startUs), endUs: time(endUs) };
  if (range.endUs <= range.startUs || range.endUs - range.startUs > MAX_SPEECH_SLICE_US)
    throw new BadRequestException("The range is empty or longer than 300000000 microseconds.");
  return range;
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
