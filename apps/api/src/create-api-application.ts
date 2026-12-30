import "reflect-metadata";
import { ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { SwaggerModule } from "@nestjs/swagger";
import { createServiceLogger, type JsonLogger } from "@editagent/shared";
import { AppModule, type ApiComposition } from "./app.module.js";
import { type AgentRenderTraces, type AgentRuns } from "./application/agent-runs.js";
import { authenticateRequest } from "./presentation/authenticate-request.js";
import { bindRequestCorrelation } from "./presentation/correlation.js";
import { requireCookieCsrf } from "./presentation/csrf.js";
import { createOpenApiConfig } from "./presentation/openapi.js";
import { ProjectExceptionFilter } from "./presentation/project-exception.filter.js";
import { ApiExpressAdapter, documentRequestBodyLimit } from "./presentation/request-body.js";
import { traceRequests } from "./presentation/request-telemetry.js";
import { securityHeaders } from "./presentation/security-headers.js";

type RequestHandler = (request: object, response: unknown, next: () => void) => void;

function hasRenderTraces(runs: ApiComposition["agentRuns"]): runs is AgentRuns & AgentRenderTraces {
  return runs?.renderTraceParents !== undefined;
}

/** Builds the HTTP application from an already constructed repository and clock. */
export async function createApiApplication(
  composition: ApiComposition,
  beforeRoutes?: (use: (handler: RequestHandler) => void) => void,
  logger: JsonLogger = composition.logger ?? createServiceLogger("api"),
): Promise<INestApplication> {
  const adapter = new ApiExpressAdapter();
  adapter.use(bindRequestCorrelation(logger));
  const { agentRuns } = composition;
  const tracing = traceRequests({
    trustTraceparent: composition.trustTraceparent ?? false,
    renderTraces: hasRenderTraces(agentRuns) ? agentRuns : undefined,
  });
  adapter.use(tracing.begin);
  adapter.use(securityHeaders());
  beforeRoutes?.((handler) => {
    adapter.use(handler);
  });
  if (composition.auth !== undefined) {
    const { tokens, sessions, now } = composition.auth;
    adapter.use(authenticateRequest(tokens, sessions, now));
    adapter.use(requireCookieCsrf());
  }
  adapter.use(tracing.continueAgentRun);
  const app = await NestFactory.create(AppModule.register({ ...composition, logger }), adapter, {
    logger: false,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: false,
    }),
  );
  app.useGlobalFilters(new ProjectExceptionFilter(logger));
  return app;
}

export async function createOpenApiDocument(composition: ApiComposition) {
  const app = await createApiApplication(composition);
  try {
    return documentRequestBodyLimit(SwaggerModule.createDocument(app, createOpenApiConfig()));
  } finally {
    await app.close();
  }
}
