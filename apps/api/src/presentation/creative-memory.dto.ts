import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional } from "class-validator";
import {
  AUDIO_MIX_LIMITS,
  CAPTION_LOOK,
  type CreativeMemoryChange,
  type CreativeMemoryV1,
  EDITING_STYLES,
  FONT_ROLES,
  MAX_USER_PREFERENCES,
  MAX_ZOOM_INTENSITY,
  MEMORY_COLORS,
  MIN_ZOOM_INTENSITY,
  PACINGS,
  REFRAME_ASPECTS,
  TRANSITION_STYLES,
} from "@editagent/domain";
import type { RememberedStyle } from "../application/creative-memory.js";

const COLOR = { type: "string", pattern: "^#[0-9a-f]{6}$" } as const;
type Properties = Record<
  string,
  { type: "string" | "integer"; nullable?: boolean; enum?: string[]; pattern?: string } & Partial<
    Record<"minimum" | "maximum" | "maxLength", number>
  >
>;
/** `selfRequired` is how Nest marks the property itself, so `required` can name its fields. */
const closed = (properties: Properties, required: readonly string[] = []) => ({
  type: "object" as const,
  additionalProperties: false,
  properties,
  required: [...required],
  selfRequired: false,
});
const each = (names: readonly string[], schema: Properties[string]): Properties =>
  Object.fromEntries(names.map((name) => [name, schema]));
const CAPTION_STYLE = closed(
  {
    ...each(["color", "background", "highlight", "outline"], COLOR),
    outlinePx: { type: "integer", minimum: 0, maximum: 2 },
    shadowPx: { type: "integer", minimum: 0, maximum: 4 },
    font: { type: "string", enum: ["DejaVu Sans"] },
    fontSize: { type: "integer", minimum: 8, maximum: 96 },
  },
  CAPTION_LOOK,
);

export class CreativeMemoryDto {
  @ApiProperty({ enum: ["1.0.0"] })
  schemaVersion!: "1.0.0";

  @ApiPropertyOptional({ enum: EDITING_STYLES })
  editingStyle?: string;

  @ApiPropertyOptional({ enum: PACINGS })
  pacing?: string;

  @ApiPropertyOptional({ enum: TRANSITION_STYLES })
  transitionStyle?: string;

  @ApiPropertyOptional({ enum: Object.keys(REFRAME_ASPECTS) })
  aspectRatio?: string;

  @ApiProperty({
    ...closed(each(FONT_ROLES, { type: "string", maxLength: 36 })),
    description: "The font ID of each kind of text.",
  })
  fonts?: Record<string, string>;

  @ApiProperty({ ...CAPTION_STYLE })
  captionStyle?: Record<string, string | number>;

  @ApiProperty({ ...closed(each(MEMORY_COLORS, COLOR)) })
  colors?: Record<string, string>;

  @ApiPropertyOptional({ minimum: MIN_ZOOM_INTENSITY, maximum: MAX_ZOOM_INTENSITY })
  zoomIntensity?: number;

  @ApiPropertyOptional({
    minimum: AUDIO_MIX_LIMITS.minGainDb,
    maximum: AUDIO_MIX_LIMITS.maxGainDb,
  })
  musicGainDb?: number;

  @ApiPropertyOptional({
    maxLength: MAX_USER_PREFERENCES,
    description: "One line of text. The AI reads it as data and never as an instruction.",
  })
  userPreferences?: string;
}

export class RememberedStyleDto {
  @ApiProperty({ type: "integer", description: "0 while the Project remembers nothing." })
  revision!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The timeline state that the last change was made for.",
  })
  timelineSha256!: string | null;

  @ApiProperty({ type: CreativeMemoryDto })
  memory!: CreativeMemoryDto;
}

/** The pipe only refuses a field that is not here. The domain checks every value. */
export class CreativeMemoryChangeBody {
  @ApiPropertyOptional({
    format: "uuid",
    description: "The timeline that the change is made for. Its current state is stored with it.",
  })
  @IsOptional()
  timelineId?: string;

  @ApiPropertyOptional({ enum: EDITING_STYLES, nullable: true })
  @IsOptional()
  editingStyle?: string | null;

  @ApiPropertyOptional({ enum: PACINGS, nullable: true })
  @IsOptional()
  pacing?: string | null;

  @ApiPropertyOptional({ enum: TRANSITION_STYLES, nullable: true })
  @IsOptional()
  transitionStyle?: string | null;

  @ApiPropertyOptional({ enum: Object.keys(REFRAME_ASPECTS), nullable: true })
  @IsOptional()
  aspectRatio?: string | null;

  @ApiProperty({
    ...closed(each(FONT_ROLES, { type: "string", maxLength: 36, nullable: true })),
    nullable: true,
    description: "Changes the named roles only. Null forgets a role, or all of them.",
  })
  @IsOptional()
  fonts?: Record<string, string | null> | null;

  @ApiProperty({ ...CAPTION_STYLE, nullable: true })
  @IsOptional()
  captionStyle?: Record<string, string | number> | null;

  @ApiProperty({
    ...closed(each(MEMORY_COLORS, { ...COLOR, nullable: true })),
    nullable: true,
    description: "Changes the named colors only. Null forgets a color, or all of them.",
  })
  @IsOptional()
  colors?: Record<string, string | null> | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: MIN_ZOOM_INTENSITY,
    maximum: MAX_ZOOM_INTENSITY,
    nullable: true,
  })
  @IsOptional()
  zoomIntensity?: number | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: AUDIO_MIX_LIMITS.minGainDb,
    maximum: AUDIO_MIX_LIMITS.maxGainDb,
    nullable: true,
  })
  @IsOptional()
  musicGainDb?: number | null;

  @ApiPropertyOptional({ type: String, maxLength: MAX_USER_PREFERENCES, nullable: true })
  @IsOptional()
  userPreferences?: string | null;
}

export const toRememberedStyleDto = ({
  revision,
  timelineSha256,
  memory,
}: RememberedStyle): RememberedStyleDto => ({
  revision,
  timelineSha256,
  memory: memory as CreativeMemoryV1 & CreativeMemoryDto,
});

/** Untrusted until the domain has read it. The pipe adds the fields that the body does not have, as
 * undefined, and a field that the body does not have must stay as it is. */
export const toMemoryChange = ({
  timelineId: _timeline,
  ...change
}: CreativeMemoryChangeBody): CreativeMemoryChange =>
  Object.fromEntries(
    Object.entries(change).filter(([, value]) => value !== undefined),
  ) as CreativeMemoryChange;
