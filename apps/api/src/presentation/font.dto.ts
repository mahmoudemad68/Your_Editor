import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  COMPRESSED_FONT_MIME_TYPES,
  type Font,
  FONT_REJECTION_MESSAGES,
  FONT_ROLE_HINTS,
  FONT_SCRIPTS,
  FONT_STYLES,
  FONT_TAGS,
  type FontMetadata,
  type FontSelection,
  MAX_FONT_UPLOAD_BYTES,
  MAX_SELECTED_FONTS,
  supportsArabic,
} from "@editagent/domain";
import type { DefaultFont } from "../application/fonts.js";

const MIME_TYPES = ["font/ttf", "font/otf"];

export class FontDeclarationBody {
  @ApiProperty({ example: "Cairo-Bold.ttf" })
  @IsString()
  @MaxLength(255)
  filename!: string;

  @ApiProperty({ enum: MIME_TYPES })
  // A web font passes here, so that its refusal has a code that the web app can explain.
  @IsIn([...MIME_TYPES, ...COMPRESSED_FONT_MIME_TYPES])
  mimeType!: string;

  @ApiProperty({ example: 1234, maximum: MAX_FONT_UPLOAD_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_FONT_UPLOAD_BYTES)
  byteSize!: number;

  @ApiProperty({ example: "ab".repeat(32) })
  @Matches(/^[0-9a-f]{64}$/)
  sha256!: string;
}

export class CompleteFontBody extends FontDeclarationBody {
  @ApiPropertyOptional({ enum: FONT_TAGS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FONT_TAGS.length)
  @IsIn(FONT_TAGS, { each: true })
  tags?: string[];
}

export class FontTagsBody {
  @ApiProperty({ enum: FONT_TAGS, isArray: true })
  @IsArray()
  @ArrayMaxSize(FONT_TAGS.length)
  @IsIn(FONT_TAGS, { each: true })
  tags!: string[];
}

export class FontDto {
  @ApiProperty({ description: "A UUIDv7, or the fixed name of a default font." })
  id!: string;
  @ApiProperty({ enum: ["project", "default"] }) source!: "project" | "default";
  @ApiProperty() family!: string;
  @ApiProperty({ type: [Number], description: "CSS weights, ascending." }) weights!: number[];
  @ApiProperty({ enum: FONT_STYLES, isArray: true }) styles!: string[];
  @ApiProperty({ enum: FONT_SCRIPTS, isArray: true, description: "ISO 15924 codes." })
  scripts!: string[];
  @ApiProperty() supportsArabic!: boolean;
  @ApiProperty({ description: "One file covers every listed weight." }) variable!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: "License text the font declares. It is not verified.",
  })
  licenseDescription!: string | null;
  @ApiProperty({ nullable: true, type: String }) licenseUrl!: string | null;
  @ApiProperty({ enum: FONT_TAGS, isArray: true }) tags!: string[];
  @ApiProperty({ enum: ["ttf", "otf"] }) format!: string;
  @ApiProperty({ description: "Size of the served font in bytes." }) byteSize!: number;
  @ApiProperty({ description: "SHA-256 of the served font." }) sha256!: string;
  @ApiProperty({ nullable: true, type: String }) displayFilename!: string | null;
  @ApiProperty({ description: "Used for Arabic text when the chosen font lacks it." })
  arabicFallback!: boolean;
}

export class FontListDto {
  @ApiProperty({ type: [FontDto] }) fonts!: FontDto[];
}

export class SelectedFontDto {
  @ApiProperty({ description: "A UUIDv7, or the fixed name of a default font." })
  @IsString()
  @MaxLength(36)
  fontId!: string;

  @ApiProperty({
    enum: FONT_ROLE_HINTS,
    isArray: true,
    description: "The kinds of text this font is meant for. Empty means no hint.",
  })
  @IsArray()
  @ArrayMaxSize(FONT_ROLE_HINTS.length)
  @IsIn(FONT_ROLE_HINTS, { each: true })
  roles!: string[];
}

export class FontSelectionBody {
  @ApiProperty({ type: [SelectedFontDto], maxItems: MAX_SELECTED_FONTS })
  @IsArray()
  @ArrayMaxSize(MAX_SELECTED_FONTS)
  @ValidateNested({ each: true })
  @Type(() => SelectedFontDto)
  fonts!: SelectedFontDto[];
}

export class FontSelectionDto {
  @ApiProperty({
    type: [SelectedFontDto],
    nullable: true,
    description: "The only fonts the AI may use. Null: nobody chose, so it may use every font.",
  })
  fonts!: SelectedFontDto[] | null;
}

export class FontFileDto {
  @ApiProperty() url!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ enum: ["font/ttf", "font/otf"] }) mimeType!: string;
  @ApiProperty() sha256!: string;
}

export class FontRejectionDto {
  @ApiProperty({ example: 422 }) statusCode!: number;
  @ApiProperty() message!: string;
  @ApiProperty({ enum: Object.keys(FONT_REJECTION_MESSAGES) }) code!: string;
}

export function toFontSelectionDto(selection: FontSelection | null): FontSelectionDto {
  return {
    fonts: selection?.map(({ fontId, roles }) => ({ fontId, roles: [...roles] })) ?? null,
  };
}

export function toFontDto(font: Font): FontDto {
  return {
    id: font.id,
    source: "project",
    ...metadataDto(font.metadata),
    tags: [...font.tags],
    format: font.format,
    byteSize: font.byteSize,
    sha256: font.contentSha256,
    displayFilename: font.displayFilename,
    arabicFallback: false,
  };
}

export function toDefaultFontDto(font: DefaultFont): FontDto {
  return {
    id: font.id,
    source: "default",
    ...metadataDto(font.metadata),
    tags: [...font.tags],
    format: font.format,
    byteSize: font.byteSize,
    sha256: font.sha256,
    displayFilename: null,
    arabicFallback: font.arabicFallback,
  };
}

function metadataDto(metadata: FontMetadata) {
  return {
    family: metadata.family,
    weights: [...metadata.weights],
    styles: [...metadata.styles],
    scripts: [...metadata.scripts],
    supportsArabic: supportsArabic(metadata),
    variable: metadata.variable,
    licenseDescription: metadata.licenseDescription,
    licenseUrl: metadata.licenseUrl,
  };
}
