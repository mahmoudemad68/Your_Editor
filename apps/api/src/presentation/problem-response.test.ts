import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { connect } from "node:net";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { HttpException } from "@nestjs/common";
import { bindCorrelationId, createServiceLogger } from "@editagent/shared";
import { createApiApplication } from "../create-api-application.js";
import { InMemoryProjectRepository } from "../application/in-memory-project-repository.js";
import { InMemoryMediaAssetRepository } from "../application/in-memory-media-repository.js";
import { MemoryObjectStorage } from "../application/memory-object-storage.js";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { InMemoryUploadSessionRepository } from "../application/in-memory-upload-sessions.js";
import { ContactSheetsConflict } from "../application/timeline-exports.js";
import { ObjectStorageUnavailable } from "../application/upload-errors.js";
import { instant, projectId, mediaAssetId, Project, userId } from "@editagent/domain";
import { AgentError } from "@editagent/agent-core";
import { bindActor } from "./actor.js";
import { ProjectExceptionFilter } from "./project-exception.filter.js";
import { MAX_REQUEST_BODY_BYTES, requestBodyException } from "./request-body.js";

function capturedLogger() {
  const logs: string[] = [];
  const logger = createServiceLogger(
    "api",
    new Writable({
      write(chunk, _encoding, done) {
        logs.push(chunk.toString());
        done();
      },
    }),
  );
  return { logger, logs };
}
const CANARIES = [
  "SECRET_CANARY",
  "postgresql://user:password@host/db",
  "/tmp/private/file",
  "SELECT password FROM secrets",
  "Authorization: Bearer CANARY",
  "X-Amz-Signature=CANARY",
  "Error:",
  "stack detail",
];

test("an admission that names what is missing answers with its own code", () => {
  for (const [error, status, code, message] of [
    [
      "planner_not_configured",
      503,
      "PLANNER_NOT_CONFIGURED",
      "The AI planner is not configured on this server. Nothing was changed.",
    ],
    [
      "target_required",
      400,
      "target_required",
      "A short-form run needs both targetPlatform and targetDurationUs. Nothing was started.",
    ],
  ] as const) {
    const sent: unknown[] = [];
    const { logger, logs } = capturedLogger();
    new ProjectExceptionFilter(logger).catch(new AgentError(error), {
      switchToHttp: () => ({
        getResponse: () => ({
          status(code: number) {
            sent.push(code);
            return { json: (payload: unknown) => sent.push(payload) };
          },
        }),
      }),
    } as never);
    assert.deepEqual(sent, [status, { statusCode: status, code, message }]);
    assert.deepEqual(logs, []);
  }
});

test("an unhandled error logs once with the response trace id and no internals", () => {
  bindCorrelationId("web-request-1");
  let statusCode = 0;
  let contentType = "";
  let body: Record<string, unknown> = {};
  const { logger, logs } = capturedLogger();
  new ProjectExceptionFilter(logger).catch(new Error(CANARIES.join("\n")), {
    switchToHttp: () => ({
      getResponse: () => ({
        status(code: number) {
          statusCode = code;
          return {
            type(value: string) {
              contentType = value;
            },
            json(payload: unknown) {
              body = payload as Record<string, unknown>;
            },
          };
        },
      }),
    }),
  } as never);
  assert.equal(statusCode, 500);
  assert.equal(contentType, "application/problem+json");
  assert.equal(body.traceId, "web-request-1");
  assert.equal(body.status, 500);
  const failures = logs.map((line) => JSON.parse(line));
  assert.equal(failures.length, 1);
  assert.deepEqual(
    {
      event: failures[0].message,
      correlation: failures[0].correlationId,
      trace: failures[0].traceId,
      status: failures[0].status,
      code: failures[0].errorCode,
    },
    {
      event: "request.failed",
      correlation: body.traceId,
      trace: body.traceId,
      status: 500,
      code: "unexpected_server_error",
    },
  );
  for (const canary of CANARIES)
    assert.equal((JSON.stringify(body) + logs.join("")).includes(canary), false);
});

test("real API logger traces unexpected/HTTP 5xx once; readiness 503 and expected 4xx stay quiet", async () => {
  const { logger, logs } = capturedLogger();
  let failure: unknown = new Error(CANARIES.join("\n"));
  // Test-only injected readiness implementation throws; no production throw route.
  // This also exercises createApiApplication's actual shared-logger/filter wiring.
  const app = await createApiApplication({
    projects: new InMemoryProjectRepository(),
    media: new InMemoryMediaAssetRepository(),
    objects: new MemoryObjectStorage(),
    clock: { now: () => instant(0n) },
    ids: { next: () => projectId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f") },
    mediaIds: { next: () => mediaAssetId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f") },
    presignTtlSeconds: 900,
    logger,
    readiness: {
      async check() {
        if (failure) throw failure;
        return false;
      },
    },
  });
  try {
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;
    for (const status of [500, 502, 503]) {
      for (const httpException of status === 500 ? [false, true] : [true]) {
        failure = httpException
          ? new HttpException(CANARIES.join("\n"), status)
          : new Error(CANARIES.join("\n"));
        const traceId = `b2-failure-${status}-${httpException}`;
        const before = logs.length;
        const reply = await fetch(`${base}/ready`, { headers: { "x-request-id": traceId } });
        assert.equal(reply.status, status);
        assert.match(reply.headers.get("content-type") ?? "", /application\/problem\+json/);
        const body = (await reply.json()) as Record<string, unknown>;
        assert.equal(body.traceId, traceId);
        const requestLogs = logs.slice(before).map((line) => JSON.parse(line));
        const failures = requestLogs.filter((line) => line.message === "request.failed");
        assert.equal(failures.length, 1);
        assert.equal(failures[0].level, "error");
        assert.equal(failures[0].correlationId, body.traceId);
        assert.equal(failures[0].traceId, body.traceId);
        assert.equal(failures[0].status, status);
        assert.equal(
          failures[0].errorCode,
          httpException ? "http_server_error" : "unexpected_server_error",
        );
        for (const canary of CANARIES)
          assert.equal(
            (JSON.stringify(body) + logs.slice(before).join("")).includes(canary),
            false,
          );
        if (!httpException) console.log("B2_FAILURE_LOG_EVIDENCE", JSON.stringify(failures[0]));
      }
    }
    for (const status of [400, 401, 403, 404, 409, 429]) {
      failure = new HttpException({ statusCode: status, message: "Expected client error" }, status);
      const before = logs.length;
      const reply = await fetch(`${base}/ready`);
      assert.equal(reply.status, status);
      assert.deepEqual(await reply.json(), {
        statusCode: status,
        message: "Expected client error",
      });
      assert.equal(
        logs.slice(before).some((line) => JSON.parse(line).message === "request.failed"),
        false,
      );
    }
    failure = undefined;
    const before = logs.length;
    const notReady = await fetch(`${base}/ready`);
    assert.equal(notReady.status, 503);
    assert.deepEqual(await notReady.json(), { status: "not-ready" });
    assert.equal(
      logs.slice(before).some((line) => JSON.parse(line).message === "request.failed"),
      false,
    );
    assert.equal((await fetch(`${base}/health`)).status, 200);
  } finally {
    await app.close();
  }
});

test("known storage 502 retains its contract and logs a safe classification once", () => {
  const { logger, logs } = capturedLogger();
  let status = 0;
  new ProjectExceptionFilter(logger).catch(new ObjectStorageUnavailable(), {
    switchToHttp: () => ({
      getResponse: () => ({
        status(code: number) {
          status = code;
          return { json() {} };
        },
      }),
    }),
  } as never);
  assert.equal(status, 502);
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]!).errorCode, "object_storage_unavailable");
});

test("a database outage is a safe 503 problem and logs a safe classification once", () => {
  bindCorrelationId("web-request-2");
  const { logger, logs } = capturedLogger();
  let status = 0;
  let contentType = "";
  let body: unknown;
  const failure = new DatabaseUnavailable(new Error(CANARIES.join("\n")));
  new ProjectExceptionFilter(logger).catch(failure, {
    switchToHttp: () => ({
      getResponse: () => ({
        status(code: number) {
          status = code;
          return {
            type(value: string) {
              contentType = value;
            },
            json(payload: unknown) {
              body = payload;
            },
          };
        },
      }),
    }),
  } as never);
  assert.equal(status, 503);
  assert.equal(contentType, "application/problem+json");
  assert.deepEqual(body, {
    type: "about:blank",
    title: "Service Unavailable",
    status: 503,
    detail: "The service is temporarily unavailable. Try again shortly.",
    traceId: "web-request-2",
  });
  assert.equal(logs.length, 1);
  assert.equal(JSON.parse(logs[0]!).errorCode, "database_unavailable");
  for (const canary of CANARIES)
    assert.equal((JSON.stringify(body) + logs.join("")).includes(canary), false);
});

const OWNER = userId("018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const JSON_TYPE = { "content-type": "application/json" };
const TOO_LARGE = {
  statusCode: 413,
  error: "Payload Too Large",
  message: "The request body is too large.",
};
const UNREADABLE = {
  statusCode: 400,
  error: "Bad Request",
  message: "The request body could not be read.",
};
const UNSUPPORTED = {
  statusCode: 415,
  error: "Unsupported Media Type",
  message: "The request body encoding is not supported.",
};

/** The real application over memory adapters, signed in as the owner of one Project. */
async function bodyLimitApi(
  run: (base: string, port: number, logs: string[]) => Promise<void>,
): Promise<void> {
  const { logger, logs } = capturedLogger();
  const projects = new InMemoryProjectRepository();
  await projects.save(Project.create(PROJECT, "Launch", OWNER, instant(0n)), null);
  const unreachable = async (): Promise<never> => {
    throw new Error("The body must be refused before the use case runs.");
  };
  const app = await createApiApplication(
    {
      projects,
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage("http://storage.test"),
      uploadSessions: new InMemoryUploadSessionRepository(),
      agentRuns: {
        start: unreachable,
        get: unreachable,
        cancel: unreachable,
        audit: unreachable,
        export: unreachable,
        events: unreachable,
        list: unreachable,
      },
      clock: { now: () => instant(0n) },
      ids: { next: () => projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f") },
      mediaIds: { next: () => mediaAssetId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f") },
      presignTtlSeconds: 900,
      logger,
    },
    (use) => {
      use((request, _response, next) => {
        bindActor(request, OWNER);
        next();
      });
    },
  );
  try {
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address();
    await run(`http://127.0.0.1:${port}`, port, logs);
  } finally {
    await app.close();
  }
}

function send(
  url: string,
  headers: Record<string, string>,
  body: string | Uint8Array<ArrayBuffer>,
) {
  return fetch(url, { method: "POST", headers, body });
}

async function assertRefused(
  reply: Response,
  expected: { statusCode: number },
  label: string,
): Promise<void> {
  assert.equal(reply.status, expected.statusCode, label);
  assert.match(reply.headers.get("content-type") ?? "", /^application\/json/, label);
  assert.deepEqual(await reply.json(), expected, label);
}

test("a body over the limit is a 413 on every JSON route and is not logged as a failure", async () => {
  await bodyLimitApi(async (base, _port, logs) => {
    const oversized = JSON.stringify({ name: "x".repeat(1024 * 1024) });
    for (const path of [
      "/projects",
      `/projects/${PROJECT}/agent-runs`,
      `/projects/${PROJECT}/uploads`,
      `/projects/${PROJECT}/uploads/multipart`,
    ]) {
      await assertRefused(await send(`${base}${path}`, JSON_TYPE, oversized), TOO_LARGE, path);
    }
    await assertRefused(
      await send(
        `${base}/projects`,
        { ...JSON_TYPE, "content-encoding": "gzip" },
        gzipSync(oversized),
      ),
      TOO_LARGE,
      "the limit applies after decompression",
    );
    await assertRefused(
      await send(
        `${base}/projects`,
        { "content-type": "application/x-www-form-urlencoded" },
        `name=${"x".repeat(MAX_REQUEST_BODY_BYTES)}`,
      ),
      TOO_LARGE,
      "form body",
    );
    assert.equal(logs.join("").includes("request.failed"), false);
  });
});

test("the body limit is exactly MAX_REQUEST_BODY_BYTES", async () => {
  assert.equal(MAX_REQUEST_BODY_BYTES, 102_400);
  await bodyLimitApi(async (base) => {
    const body = '{"name":"Trim"}';
    const atLimit = body.padEnd(MAX_REQUEST_BODY_BYTES, " ");
    assert.equal((await send(`${base}/projects`, JSON_TYPE, atLimit)).status, 201);
    await assertRefused(
      await send(`${base}/projects`, JSON_TYPE, `${atLimit} `),
      TOO_LARGE,
      "one byte over",
    );
  });
});

test("unreadable bodies are 400 or 415 without quoting the request", async () => {
  await bodyLimitApi(async (base, _port, logs) => {
    const url = `${base}/projects`;
    for (const body of ['{"name":"SECRET_CANARY" oops}', "SECRET_CANARY", '{"name":']) {
      await assertRefused(await send(url, JSON_TYPE, body), UNREADABLE, body);
    }
    await assertRefused(
      await send(url, { ...JSON_TYPE, "content-encoding": "gzip" }, "SECRET_CANARY"),
      UNREADABLE,
      "corrupt gzip",
    );
    await assertRefused(
      await send(url, { ...JSON_TYPE, "content-encoding": "x-secret-canary" }, "{}"),
      UNSUPPORTED,
      "content encoding",
    );
    for (const charset of ["x-secret-canary", "utf-secret-canary"]) {
      await assertRefused(
        await send(url, { "content-type": `application/json; charset=${charset}` }, "{}"),
        UNSUPPORTED,
        charset,
      );
    }
    assert.equal(/request\.failed|canary/i.test(logs.join("")), false);
  });
});

test("an aborted body is a client error, not a server failure", { timeout: 10_000 }, async () => {
  let captured: string[] = [];
  await bodyLimitApi(async (base, port, logs) => {
    captured = logs;
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.write(
      "POST /projects HTTP/1.1\r\nHost: api\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{",
    );
    while (!logs.some((line) => line.includes("request.received"))) await delay(5);
    socket.destroy();
    await once(socket, "close");
    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
  // Read after shutdown, so the abandoned request has finished on the server too.
  assert.equal(captured.join("").includes("request.failed"), false);
  const aborted = Object.assign(new Error("request aborted"), {
    statusCode: 400,
    type: "request.aborted",
  });
  assert.equal(requestBodyException(aborted)?.getStatus(), 400);
});

test("only client-side body failures are remapped", () => {
  assert.equal(requestBodyException(new Error("boom")), null);
  assert.equal(requestBodyException(Object.assign(new Error("x"), { statusCode: 500 })), null);
  assert.equal(requestBodyException(new HttpException("kept", 400)), null);
  assert.equal(requestBodyException(Object.assign(new URIError("x"), { statusCode: 400 })), null);
});

test("uploads are declared in small JSON, so the body limit does not cap media size", async () => {
  await bodyLimitApi(async (base) => {
    const declaration = JSON.stringify({
      filename: "lecture.mp4",
      mimeType: "video/mp4",
      byteSize: 4 * 1024 * 1024 * 1024,
      sha256: "ab".repeat(32),
    });
    const direct = await send(`${base}/projects/${PROJECT}/uploads`, JSON_TYPE, declaration);
    assert.equal(direct.status, 201);
    const { uploadUrl } = (await direct.json()) as { uploadUrl: string };
    // The bytes go to object storage, not through this API's parsers.
    assert.equal(new URL(uploadUrl).origin, "http://storage.test");

    const multipart = `${base}/projects/${PROJECT}/uploads/multipart`;
    const started = await send(multipart, JSON_TYPE, declaration);
    assert.equal(started.status, 201);
    const { uploadSessionId } = (await started.json()) as { uploadSessionId: string };
    const part = await fetch(`${multipart}/${uploadSessionId}/parts/1`, { method: "POST" });
    assert.equal(part.status, 200);
    const signed = (await part.json()) as { url: string };
    assert.equal(new URL(signed.url).origin, "http://storage.test");
  });
});

test("missing contact sheets are a 409 with their own code, not a changed timeline", () => {
  for (const code of ["export_not_completed", "contact_sheets_unavailable"] as const) {
    const sent: unknown[] = [];
    new ProjectExceptionFilter(capturedLogger().logger).catch(new ContactSheetsConflict(code), {
      switchToHttp: () => ({
        getResponse: () => ({
          status: (status: number) => ({ json: (body: object) => sent.push({ status, ...body }) }),
        }),
      }),
    } as never);
    const { message, ...rest } = sent[0] as { message: string };
    assert.deepEqual(rest, { status: 409, statusCode: 409, code });
    assert.match(message, /contact sheets/);
    assert.doesNotMatch(message, /timeline changed/);
  }
});
