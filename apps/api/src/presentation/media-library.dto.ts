import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { MediaAsset } from "@editagent/domain";
import type { PreviewSelection } from "../application/media-library.js";
import { MediaDetailsResponseDto, toMediaDetailsResponse } from "./media.dto.js";

export class PreviewAvailabilityDto {
  @ApiProperty() proxy!: boolean;
  @ApiProperty() poster!: boolean;
  @ApiProperty() sprite!: boolean;
}

export class MediaLibraryItemDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty({ nullable: true, type: String }) displayFilename!: string | null;
  @ApiProperty({ enum: ["video", "audio", "image"] }) kind!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: "Integer microseconds, decimal string.",
  })
  duration!: string | null;
  @ApiProperty({ enum: ["pending", "completed", "failed"] })
  inspectionStatus!: MediaDetailsResponseDto["inspectionStatus"];
  @ApiProperty({ enum: ["pending", "validated", "rejected"] })
  validationStatus!: MediaDetailsResponseDto["validationStatus"];
  @ApiProperty({ nullable: true, type: String }) rejectionCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) rejectionMessage!: string | null;
  @ApiProperty({ nullable: true, type: String }) inspectionError!: string | null;
  @ApiProperty({ description: "Creation time in integer epoch milliseconds." }) createdAt!: string;
  @ApiProperty({ type: PreviewAvailabilityDto }) previews!: PreviewAvailabilityDto;
}

export class MediaLibraryResponseDto {
  @ApiProperty({ type: [MediaLibraryItemDto] }) media!: MediaLibraryItemDto[];
}

export class PreviewAssetDto {
  @ApiProperty() available!: boolean;
  @ApiProperty({ nullable: true, type: String }) url!: string | null;
}
export class SpriteLayoutDto {
  @ApiProperty() tileWidth!: number;
  @ApiProperty() tileHeight!: number;
  @ApiProperty() columns!: number;
  @ApiProperty() rows!: number;
  @ApiProperty({ type: [String], description: "Sample timestamps in integer microseconds." })
  timestampsUs!: string[];
}
export class SpritePreviewDto extends PreviewAssetDto {
  @ApiProperty({ nullable: true, type: SpriteLayoutDto }) layout!: SpriteLayoutDto | null;
}
export class SourceFrameRateDto {
  @ApiProperty() numerator!: string;
  @ApiProperty() denominator!: string;
}
export class PictureTimingDto {
  @ApiProperty({
    description: "Source time of the proxy's time zero. Integer microseconds, decimal string.",
  })
  originUs!: string;
  @ApiProperty({
    description: "Source time where the last picture ends. Integer microseconds, decimal string.",
  })
  endUs!: string;
}
export class SpeechAudioDto {
  @ApiProperty({ description: "False when the source has no speech file or it is missing." })
  available!: boolean;
  @ApiProperty({
    nullable: true,
    type: PictureTimingDto,
    description:
      "Where the proxy's picture lies on the timeline of the speech. Null when no inspection proved it for these files, so the two must not be played together.",
  })
  picture!: PictureTimingDto | null;
}
export class MediaPreviewResponseDto {
  @ApiProperty({ description: "Lifetime of every URL in this answer." }) expiresInSeconds!: number;
  @ApiProperty({
    nullable: true,
    type: SourceFrameRateDto,
    description: "Frame rate of the original. Null when it is variable or unknown.",
  })
  frameRate!: SourceFrameRateDto | null;
  @ApiProperty({
    type: PreviewAssetDto,
    description: "The validated original of a still picture; unavailable for other kinds.",
  })
  image!: PreviewAssetDto;
  @ApiProperty({ type: PreviewAssetDto }) proxy!: PreviewAssetDto;
  @ApiProperty({ type: PreviewAssetDto }) poster!: PreviewAssetDto;
  @ApiProperty({ type: SpritePreviewDto }) sprite!: SpritePreviewDto;
  @ApiPropertyOptional({
    type: SpeechAudioDto,
    description:
      "Whether the unedited source can be heard next to its proxy. Present only with speechAudio=true. The speech resource has the sound itself.",
  })
  speechAudio?: SpeechAudioDto;
}

export function toLibraryItem(asset: MediaAsset, previews: PreviewSelection): MediaLibraryItemDto {
  const safe = toMediaDetailsResponse(asset);
  return {
    id: safe.id,
    displayFilename: safe.displayFilename,
    kind: safe.kind,
    duration: safe.duration,
    inspectionStatus: safe.inspectionStatus,
    validationStatus: safe.validationStatus,
    rejectionCode: safe.rejectionCode,
    rejectionMessage: safe.rejectionMessage,
    inspectionError: safe.inspectionError,
    createdAt: asset.createdAt.toString(),
    previews: {
      proxy: previews.proxy !== null,
      poster: previews.poster !== null,
      sprite: previews.sprite !== null,
    },
  };
}
