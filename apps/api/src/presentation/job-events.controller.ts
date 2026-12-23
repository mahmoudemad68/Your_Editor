import { performance } from "node:perf_hooks";
import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  DomainError,
  projectId,
  type JobEvent,
  type JobEventSubscription,
} from "@editagent/domain";
import { ProjectJobEvents } from "../application/job-events.js";
import { requireActor, sessionStillValid, writeWhileSignedIn } from "./actor.js";
import { withinAuthorizationDeadline } from "./stream-deadline.js";

interface StreamResponse {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string, callback: (error?: Error | null) => void): boolean;
  destroy(): void;
  readonly socket?: { resetAndDestroy(): unknown } | null;
  end(): void;
  once(event: string, callback: () => void): void;
  on(event: string, callback: () => void): void;
  removeListener(event: string, callback: () => void): void;
}
export const SSE_MAX_PENDING_EVENTS = 64;
/**
 * A stream closes within 15 s of its sign-out even when it is idle. The last check
 * that still saw the session and the next one are at most this interval plus one
 * authorization timeout apart, and the next one takes at most another timeout.
 */
export const SSE_HEARTBEAT_MS = 10000;
export const SSE_SLOW_CLIENT_TIMEOUT_MS = 5000;

@ApiTags("jobs")
@Controller("projects")
export class JobEventsController {
  constructor(private readonly events: ProjectJobEvents) {}
  @Get(":projectId/jobs/events")
  @ApiOperation({
    summary:
      "Live JobEventV1 events for a visible Project; no replay. See docs/contracts/job-events.md.",
  })
  @ApiProduces("text/event-stream")
  @ApiOkResponse({
    description: "SSE job events; id = eventId, event = job, data = JobEventV1 JSON.",
  })
  @ApiUnauthorizedResponse({ description: "Sign in is required." })
  @ApiNotFoundResponse({ description: "Project is not visible to the caller." })
  @ApiBadRequestResponse({ description: "projectId must be a UUIDv7." })
  async stream(
    @Param("projectId") raw: string,
    @Req() request: object,
    @Res() response: StreamResponse,
  ): Promise<void> {
    const actor = requireActor(request);
    let id;
    try {
      id = projectId(raw);
    } catch (error) {
      if (error instanceof DomainError)
        throw new BadRequestException("projectId must be a UUIDv7.");
      throw error;
    }
    // Membership and sign-in are both live state. Neither is trusted from admission.
    const authorized = (signedIn: () => Promise<boolean>) =>
      withinAuthorizationDeadline(
        (async () => {
          await this.events.authorize(actor, id);
          if (!(await signedIn())) throw new UnauthorizedException("Sign in is required.");
        })(),
      );
    const authorize = () => authorized(() => sessionStillValid(request));
    await authorize();
    let closed = false;
    let ready = false;
    let blocked = false;
    let pumping = false;
    let lastWritableProgress = performance.now();
    const timers: { heartbeat?: ReturnType<typeof setInterval> } = {};
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    let subscription: JobEventSubscription | undefined;
    const pending: JobEvent[] = [];
    let untrack = () => undefined as void;
    const cleanup = (force: boolean, endResponse = true) => {
      if (closed) return;
      closed = true;
      pending.length = 0;
      if (timers.heartbeat) clearInterval(timers.heartbeat);
      delete timers.heartbeat;
      if (slowTimer) clearTimeout(slowTimer);
      slowTimer = undefined;
      response.removeListener("drain", drain);
      response.removeListener("close", close);
      untrack();
      void subscription?.close().catch(() => undefined);
      if (force) {
        // A TCP reset releases queued kernel output; close/end can leave a
        // zero-window orphan in FIN_WAIT1 after the Node handle is gone.
        response.socket?.resetAndDestroy();
        response.destroy();
      } else if (endResponse) response.end();
    };
    const close = () => cleanup(false);
    const abortSlowClient = () => cleanup(true);
    const refuse = () => cleanup(blocked);
    const enforceBlockedDeadline = () => {
      slowTimer = undefined;
      if (closed || !blocked) return;
      const remaining = SSE_SLOW_CLIENT_TIMEOUT_MS - (performance.now() - lastWritableProgress);
      if (remaining <= 0) abortSlowClient();
      else {
        slowTimer = setTimeout(enforceBlockedDeadline, remaining);
        slowTimer.unref();
      }
    };
    const write = (text: string) => {
      if (closed) return;
      const writable = response.write(text, (error) => {
        if (closed) return;
        if (error) close();
        else lastWritableProgress = performance.now();
      });
      if (!writable && !closed) {
        blocked = true;
        if (!slowTimer) enforceBlockedDeadline();
      }
    };
    const pump = async () => {
      if (!ready || closed || blocked || pumping) return;
      pumping = true;
      try {
        while (pending.length && !closed && !blocked) {
          const event = pending[0]!;
          await authorized(() =>
            writeWhileSignedIn(request, () => {
              // Coalescing can replace the head with an event newer than the membership check.
              if (closed || blocked || pending[0] !== event) return;
              pending.shift();
              write(`id: ${event.eventId}\nevent: job\ndata: ${JSON.stringify(event)}\n\n`);
            }),
          );
        }
      } catch {
        refuse();
      } finally {
        pumping = false;
      }
    };
    const drain = () => {
      if (closed) return;
      lastWritableProgress = performance.now();
      blocked = false;
      if (slowTimer) clearTimeout(slowTimer);
      slowTimer = undefined;
      void pump();
    };
    response.on("close", close);
    response.on("drain", drain);
    untrack = this.events.track(close);
    try {
      subscription = await this.events.subscriber.subscribe(
        id,
        (event) => {
          if (closed || event.projectId !== id) return;
          if (event.kind === "progress") {
            const index = pending.findIndex(
              (item) => item.kind === "progress" && item.jobId === event.jobId,
            );
            if (index >= 0) pending.splice(index, 1);
          }
          if (pending.length >= SSE_MAX_PENDING_EVENTS) {
            const progressIndex = pending.findIndex((item) => item.kind === "progress");
            if (progressIndex >= 0) pending.splice(progressIndex, 1);
            else {
              abortSlowClient();
              return;
            }
          }
          pending.push(event);
          void pump();
        },
        refuse,
      );
      if (closed) {
        await subscription.close();
        return;
      }
    } catch {
      if (closed) return;
      response.removeListener("close", close);
      response.removeListener("drain", drain);
      untrack();
      throw new ServiceUnavailableException("Job events unavailable.");
    }
    // Redis admission can span an outage. Membership or the session may have been revoked
    // while SUBSCRIBE was pending; revalidate before 200 or protected bytes.
    try {
      await authorize();
    } catch (error) {
      cleanup(false, false);
      throw error;
    }
    if (closed) return;
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache, no-store");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();
    ready = true;
    write(": connected; live delivery only\n\n");
    void pump();
    timers.heartbeat = setInterval(() => {
      // Checked even while a write or an event check is stuck, so the bound covers those too.
      void authorize()
        .then(() => {
          if (!closed && !blocked && !pumping) write(": heartbeat\n\n");
        })
        .catch(refuse);
    }, SSE_HEARTBEAT_MS);
    timers.heartbeat.unref();
  }
}
