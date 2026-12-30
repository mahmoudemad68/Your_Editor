import { DerivationRetryConflict, InspectionRetryConflict } from "../application/inspection-job.js";
import { AgentError } from "@editagent/agent-core";
import { FontInspectionBusy, FontRateLimited } from "../application/fonts.js";
import { TimelineConflict } from "../application/timeline-editor.js";
import { SilenceReviewConflict } from "../application/silence-review.js";
import { SpeechAbandoned } from "../application/media-library.js";
import { SpeechLimited } from "../application/speech-budget.js";
import {
  TimelineHistoryConflict,
  TimelineMovesLimited,
  TimelineStateExpired,
} from "../application/timeline-versions.js";
import { ContactSheetsConflict, RenderUnavailable } from "../application/timeline-exports.js";
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from "@nestjs/common";
import { DomainError, FontRejected, MediaAssetConflict, ProjectConflict } from "@editagent/domain";
import {
  createCorrelationId,
  currentCorrelationId,
  recordError,
  type JsonLogger,
} from "@editagent/shared";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "../application/project-access.js";
import {
  ObjectStorageUnavailable,
  UploadObjectMismatch,
  UploadObjectMissing,
  UploadPolicyError,
  UploadSessionBusy,
} from "../application/upload-errors.js";

interface HttpReply {
  setHeader?(name: string, value: string): void;
  status(code: number): {
    json(body: unknown): void;
    type?(value: string): void;
  };
}

/** Maps application and domain failures to HTTP. It does not decide membership. */
@Catch()
export class ProjectExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: JsonLogger) {}

  private logFailure(status: number, errorCode: string, exception: unknown): string {
    recordError("http", exception);
    const traceId = currentCorrelationId() ?? createCorrelationId();
    this.logger.error({ correlationId: traceId, traceId, status, errorCode }, "request.failed");
    return traceId;
  }
  catch(exception: unknown, host: ArgumentsHost): void {
    // Its connection is closed, so there is nobody to answer and nothing has failed.
    if (exception instanceof SpeechAbandoned) return;
    const response = host.switchToHttp().getResponse<HttpReply>();
    if (exception instanceof AgentError) {
      const code = exception.code;
      if (code === "planner_not_configured") {
        response.status(503).json({
          statusCode: 503,
          code: "PLANNER_NOT_CONFIGURED",
          message: "The AI planner is not configured on this server. Nothing was changed.",
        });
        return;
      }
      if (code === "target_required") {
        // The code of the refusal that a run without them ends with.
        response.status(400).json({
          statusCode: 400,
          code: "target_required",
          message:
            "A short-form run needs both targetPlatform and targetDurationUs. Nothing was started.",
        });
        return;
      }
      const status =
        code === "not_found"
          ? 404
          : code === "forbidden"
            ? 403
            : code === "invalid_input"
              ? 400
              : 409;
      response.status(status).json({
        statusCode: status,
        message:
          code === "not_found"
            ? "Project not found."
            : code === "forbidden"
              ? "This operation requires editing access."
              : code === "invalid_input"
                ? "Invalid AgentRun request."
                : "AgentRun state conflict.",
      });
      return;
    }
    if (exception instanceof RenderUnavailable) {
      response.status(503).json({ statusCode: 503, message: exception.message });
      return;
    }
    // /ready has an established, deliberately small 503 response contract.
    if (exception instanceof HttpException && exception.getStatus() === 503) {
      const body = exception.getResponse();
      if (
        typeof body === "object" &&
        body !== null &&
        Object.keys(body).length === 1 &&
        "status" in body &&
        body.status === "not-ready"
      ) {
        response.status(503).json(body);
        return;
      }
    }
    if (exception instanceof HttpException && exception.getStatus() < 500) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof ProjectNotFoundError) {
      response.status(404).json({ statusCode: 404, message: exception.message });
      return;
    }
    if (exception instanceof ProjectForbiddenError) {
      response.status(403).json({ statusCode: 403, message: exception.message });
      return;
    }
    if (
      exception instanceof SilenceReviewConflict ||
      exception instanceof TimelineHistoryConflict ||
      exception instanceof ContactSheetsConflict
    ) {
      const { code, message } = exception;
      response.status(409).json({ statusCode: 409, code, message });
      return;
    }
    if (
      exception instanceof InspectionRetryConflict ||
      exception instanceof DerivationRetryConflict ||
      exception instanceof TimelineConflict ||
      exception instanceof ProjectConflict ||
      exception instanceof MediaAssetConflict
    ) {
      response.status(409).json({ statusCode: 409, message: exception.message });
      return;
    }
    if (exception instanceof FontRejected) {
      response
        .status(422)
        .json({ statusCode: 422, message: exception.message, code: exception.code });
      return;
    }
    if (exception instanceof UploadPolicyError) {
      response.status(400).json({ statusCode: 400, message: exception.message });
      return;
    }
    if (exception instanceof UploadObjectMissing || exception instanceof UploadObjectMismatch) {
      response.status(409).json({ statusCode: 409, message: exception.message });
      return;
    }
    if (exception instanceof TimelineStateExpired) {
      const { code, message } = exception;
      response.status(410).json({ statusCode: 410, code, message });
      return;
    }
    if (
      exception instanceof FontRateLimited ||
      exception instanceof SpeechLimited ||
      exception instanceof TimelineMovesLimited
    ) {
      response.setHeader?.("Retry-After", String(exception.retryAfterSeconds));
      response.status(429).json({ statusCode: 429, message: exception.message });
      return;
    }
    // Not 409: here that means the upload cannot succeed as declared, and the browser
    // stops. It retries a 503.
    if (exception instanceof UploadSessionBusy || exception instanceof FontInspectionBusy) {
      if (exception instanceof FontInspectionBusy)
        response.setHeader?.("Retry-After", String(exception.retryAfterSeconds));
      response.status(503).json({ statusCode: 503, message: exception.message });
      return;
    }
    if (exception instanceof ObjectStorageUnavailable) {
      this.logFailure(502, "object_storage_unavailable", exception);
      response.status(502).json({ statusCode: 502, message: exception.message });
      return;
    }
    if (exception instanceof DatabaseUnavailable) {
      const traceId = this.logFailure(503, "database_unavailable", exception);
      const sent = response.status(503);
      sent.type?.("application/problem+json");
      sent.json({
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        detail: "The service is temporarily unavailable. Try again shortly.",
        traceId,
      });
      return;
    }
    if (exception instanceof DomainError) {
      response.status(400).json({ statusCode: 400, message: exception.message });
      return;
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const traceId = this.logFailure(
      status,
      exception instanceof HttpException ? "http_server_error" : "unexpected_server_error",
      exception,
    );
    const sent = response.status(status);
    sent.type?.("application/problem+json");
    sent.json({
      type: "about:blank",
      title: status === 503 ? "Service Unavailable" : "Internal Server Error",
      status,
      detail: "An unexpected error occurred.",
      traceId,
    });
  }
}
