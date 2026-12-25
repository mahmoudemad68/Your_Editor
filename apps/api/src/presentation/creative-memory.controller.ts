import { Body, Controller, Get, Header, Param, Patch, Req } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { projectId, timelineId } from "@editagent/domain";
import { ProjectCreativeMemory } from "../application/creative-memory.js";
import { requireActor } from "./actor.js";
import {
  CreativeMemoryChangeBody,
  RememberedStyleDto,
  toMemoryChange,
  toRememberedStyleDto,
} from "./creative-memory.dto.js";

@ApiTags("creative-memory")
@ApiUnauthorizedResponse({ description: "Sign in is required." })
@ApiBadRequestResponse({ description: "An id, a field or a value is not valid." })
@ApiNotFoundResponse({ description: "The Project or timeline is not visible to the caller." })
@Controller("projects/:projectId/creative-memory")
export class CreativeMemoryController {
  constructor(private readonly memory: ProjectCreativeMemory) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Read the style decisions that the Project remembers." })
  @ApiOkResponse({ type: RememberedStyleDto })
  async read(
    @Param("projectId") project: string,
    @Req() request: object,
  ): Promise<RememberedStyleDto> {
    return toRememberedStyleDto(await this.memory.read(requireActor(request), projectId(project)));
  }

  @Patch()
  @ApiOperation({
    summary: "Change what the Project remembers. A missing field stays, and null forgets it.",
  })
  @ApiOkResponse({ type: RememberedStyleDto })
  @ApiForbiddenResponse({ description: "Only an Owner or Editor can change the style memory." })
  async change(
    @Param("projectId") project: string,
    @Body() body: CreativeMemoryChangeBody,
    @Req() request: object,
  ): Promise<RememberedStyleDto> {
    const timeline = body.timelineId ?? null;
    return toRememberedStyleDto(
      await this.memory.change(
        requireActor(request),
        projectId(project),
        timeline === null ? null : timelineId(timeline),
        toMemoryChange(body),
      ),
    );
  }
}
