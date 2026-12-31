import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  BadRequestException,
  HttpException,
} from "@nestjs/common";
import { ApiBody, ApiProduces, ApiProperty, ApiTags, ApiResponse, ApiQuery } from "@nestjs/swagger";
import {
  agentRunOpenApiSchema,
  agentAuditPageOpenApiSchema,
  agentExportOpenApiSchema,
  agentRunListOpenApiSchema,
} from "@editagent/agent-core";
import { musicMoods, platformPresets } from "@editagent/schemas";
import type { ApiResponseSchemaHost } from "@nestjs/swagger";
type SchemaObject = ApiResponseSchemaHost["schema"];
import { AGENT_RUNS, type AgentRuns } from "../application/agent-runs.js";
import { requireActor, sessionStillValid, writeWhileSignedIn } from "./actor.js";
import { withinAuthorizationDeadline } from "./stream-deadline.js";
import { requestCorrelationId } from "./correlation.js";

class RevisionDto {
  @ApiProperty({
    minLength: 1,
    maxLength: 1000,
    description: "One change to the current video, in English or Arabic.",
  })
  request!: string;
  @ApiProperty({ enum: ["conservative", "balanced", "creative"] }) creativity!: string;
}
class StartAgentRunDto {
  @ApiProperty({ minLength: 16, maxLength: 96 }) idempotencyKey!: string;
  @ApiProperty({ required: false, format: "uuid" }) timelineId?: string;
  @ApiProperty({ required: false, pattern: "^[a-f0-9]{64}$" }) stateSha256?: string;
  @ApiProperty({
    required: false,
    type: RevisionDto,
    description:
      "US-415: asks for one small change and needs timelineId and stateSha256. Refused with 503 while no planner is configured.",
  })
  revision?: RevisionDto;
  @ApiProperty({
    required: false,
    enum: platformPresets.map((p) => p.id),
    description:
      "The platform of the finished video, required for every short-form run together with targetDurationUs. One without the other is 400 with the code target_required. Needs timelineId and stateSha256, and does not go with a revision. The text of a request never sets the platform.",
  })
  targetPlatform?: string;
  @ApiProperty({
    required: false,
    pattern: "^[1-9][0-9]{0,3}000000$",
    example: "45000000",
    description:
      "The length of the finished video in microseconds: whole seconds, from 1000000 to 3600000000. Required for every short-form run together with targetPlatform, and the only source of the length: the text of a request never sets it. A length above the cap of the platform is admitted, and the run refuses it with duration_above_cap before any edit.",
  })
  targetDurationUs?: string;
  @ApiProperty({
    required: false,
    enum: [...musicMoods],
    description:
      "US-414: adds background music of this mood to a short-form run. The run chooses a reviewed track of the licensed library, and keeps it below the speech. Without this field the video gets no music. Needs targetPlatform and targetDurationUs, or the answer is 400 with the code target_required. The text of a request never asks for music.",
  })
  targetMusicMood?: string;
  @ApiProperty({
    required: false,
    type: Boolean,
    description:
      "US-413: true adds B-roll to a short-form run: licensed footage of the library on an overlay track, over what the speaker talks about. It never covers the first three seconds of the speech, nor a close-up. Without this field, or with false, the video gets no B-roll. Needs targetPlatform and targetDurationUs, or the answer is 400 with the code target_required. The text of a request never asks for B-roll.",
  })
  targetBroll?: boolean;
}
interface Request {
  headers: Record<string, string | string[] | undefined>;
}
interface StreamReply {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(data: string, callback: (error?: Error | null) => void): boolean;
  end(): void;
  destroy(): void;
  socket?: { resetAndDestroy(): unknown } | null;
  once(event: string, listener: () => void): void;
  removeListener(event: string, listener: () => void): void;
}
@ApiTags("agent-runs")
@Controller("projects/:projectId/agent-runs")
export class AgentRunsController {
  private readonly streams = new Map<string, Set<() => void>>();
  private active = 0;
  onModuleDestroy(): void {
    for (const group of this.streams.values()) for (const stop of group) stop();
  }
  constructor(@Inject(AGENT_RUNS) private readonly runs: AgentRuns) {}
  @Post()
  @ApiBody({ type: StartAgentRunDto })
  @ApiResponse({ status: 201, schema: agentRunOpenApiSchema as SchemaObject })
  @ApiResponse({
    status: 400,
    description:
      "The request is invalid. The code target_required says that a short-form run has a platform without a length, or a length without a platform.",
  })
  @ApiResponse({ status: 409, description: "The timeline changed since stateSha256 was read." })
  @ApiResponse({
    status: 503,
    description: "A revision was asked for and no planner is configured.",
  })
  start(@Param("projectId") project: string, @Body() input: unknown, @Req() req: object) {
    return this.runs.start(requireActor(req), project, input, requestCorrelationId());
  }
  @Get()
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({
    name: "before",
    required: false,
    type: String,
    description: "A run of this project. The page starts at the next older run.",
  })
  @ApiResponse({
    status: 200,
    schema: agentRunListOpenApiSchema as SchemaObject,
    description: "Newest-first run history of the project for current members.",
  })
  list(
    @Param("projectId") project: string,
    @Req() req: object,
    @Query("limit") limit?: string,
    @Query("before") before?: string,
  ) {
    return this.runs.list(requireActor(req), project, pageSize(limit), before);
  }
  @Get(":runId")
  @ApiResponse({ status: 200, schema: agentRunOpenApiSchema as SchemaObject })
  get(@Param("projectId") project: string, @Param("runId") id: string, @Req() req: object) {
    return this.runs.get(requireActor(req), project, id);
  }
  @Post(":runId/cancel")
  @ApiResponse({ status: 201, schema: agentRunOpenApiSchema as SchemaObject })
  cancel(
    @Param("projectId") project: string,
    @Param("runId") id: string,
    @Req() req: object,
    @Body() body: unknown,
  ) {
    const actor = requireActor(req);
    if (
      body !== undefined &&
      body !== null &&
      (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0)
    )
      throw new BadRequestException("No cancellation payload is accepted.");
    return this.runs.cancel(actor, project, id);
  }
  @Get(":runId/audit")
  @ApiQuery({ name: "cursor", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiResponse({
    status: 200,
    schema: agentAuditPageOpenApiSchema as SchemaObject,
  })
  audit(
    @Param("projectId") project: string,
    @Param("runId") id: string,
    @Req() req: object,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    return this.runs.audit(requireActor(req), project, id, cursor, pageSize(limit));
  }
  @Get(":runId/export")
  @ApiQuery({ name: "cursor", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiResponse({
    status: 200,
    schema: agentExportOpenApiSchema as SchemaObject,
    description:
      "Bounded audit page plus source hashes and versioned trim, split, remove-ranges, select-highlights, reframe-video, add-caption, update-caption-style, mix-audio, select-music and insert-broll command receipts. See agent-runs.md.",
  })
  export(
    @Param("projectId") project: string,
    @Param("runId") id: string,
    @Req() req: object,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    return this.runs.export(requireActor(req), project, id, cursor, pageSize(limit));
  }
  @Get(":runId/events")
  @ApiProduces("text/event-stream")
  async events(
    @Param("projectId") project: string,
    @Param("runId") id: string,
    @Req() req: Request,
    @Res() res: StreamReply,
    @Query("after") after?: string,
  ): Promise<void> {
    const actor = requireActor(req);
    const requireSession = async () => {
      if (!(await withinAuthorizationDeadline(sessionStillValid(req))))
        throw new UnauthorizedException("Sign in is required.");
    };
    await requireSession();
    const header = req.headers["last-event-id"];
    if (Array.isArray(header) || (header !== undefined && after !== undefined && header !== after))
      throw new BadRequestException("Invalid event cursor.");
    let cursor = header ?? after;
    let page = await this.runs.events(actor, project, id, cursor);
    await requireSession();
    const group = this.streams.get(actor) ?? new Set<() => void>();
    if (group.size >= 4 || this.active >= 64)
      throw new HttpException("Too many active AgentRun streams.", 429);
    const terminate = () => {
      if (res.socket?.resetAndDestroy) res.socket.resetAndDestroy();
      else res.destroy();
    };
    group.add(terminate);
    this.streams.set(actor, group);
    this.active++;
    let closed = false;
    const close = () => {
      closed = true;
    };
    res.once("close", close);
    // Starts the write while sign-out is held back, then waits for the client without holding it.
    const sendWhileSignedIn = async (data: string) => {
      const started: { write?: Promise<void> } = {};
      const live = await withinAuthorizationDeadline(
        writeWhileSignedIn(req, () => {
          if (closed) return;
          started.write = send(res, data);
          started.write.catch(() => undefined);
        }),
      );
      if (!live) throw new Error("expired");
      await started.write;
    };
    const finish = Date.now() + 120_000;
    let count = 0;
    try {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-store");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      while (!closed && Date.now() < finish && count < 256) {
        await requireSession();
        if (page.length === 0) {
          await send(res, ": heartbeat\n\n");
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        for (const event of page) {
          if (closed) break;
          // Reauthorize before every write, including buffered catch-up pages. The
          // session comes last: nothing may be awaited between its check and the write.
          await this.runs.get(actor, project, id);
          cursor = `${event.sequence}.${event.id}`;
          await sendWhileSignedIn(
            `id: ${cursor}\nevent: agent-step\ndata: ${JSON.stringify(event)}\n\n`,
          );
          count++;
        }
        if (!closed) page = await this.runs.events(actor, project, id, cursor);
      }
      if (!closed) res.end();
    } catch {
      closed = true;
      terminate();
    } finally {
      res.removeListener("close", close);
      group.delete(terminate);
      this.active--;
      if (group.size === 0) this.streams.delete(actor);
    }
  }
}
function pageSize(raw?: string): number {
  if (raw === undefined) return 50;
  if (!/^[1-9][0-9]{0,2}$/.test(raw) || Number(raw) > 100)
    throw new BadRequestException("Page size must be between 1 and 100.");
  return Number(raw);
}
/** One in-flight write, bounded by callback completion; no unbounded queue. */
function send(res: StreamReply, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (error?: Error | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      res.removeListener("close", onClose);
      if (error) reject(error);
      else resolve();
    };
    const onClose = () => finish(new Error("closed"));
    const timer = setTimeout(() => finish(new Error("slow_client")), 5000);
    res.once("close", onClose);
    try {
      res.write(data, finish);
    } catch {
      finish(new Error("write_failed"));
    }
  });
}
