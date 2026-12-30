import assert from "node:assert/strict";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { channel } from "node:diagnostics_channel";
import { test } from "node:test";

import { metrics, trace } from "@opentelemetry/api";

import { ConfigurationError, parseTelemetryConfig } from "./config.js";
import { startTelemetry, stopTelemetry } from "./start-telemetry.js";
import { recordJobTransition, withSpan } from "./telemetry.js";

test("telemetry configuration is optional and empty means unset", () => {
  const off = { serviceName: "api" };
  assert.deepEqual(parseTelemetryConfig("api", {}), off);
  assert.deepEqual(
    parseTelemetryConfig("api", {
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
      OTEL_EXPORTER_PROMETHEUS_PORT: "",
      OTEL_SERVICE_NAME: " ",
    }),
    off,
  );
  assert.deepEqual(
    parseTelemetryConfig("api", {
      OTEL_SDK_DISABLED: "true",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://tempo:4318",
      OTEL_EXPORTER_PROMETHEUS_PORT: "9464",
    }),
    off,
  );
  assert.deepEqual(
    parseTelemetryConfig("api", {
      OTEL_SERVICE_NAME: "api-blue",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://tempo:4318/",
      OTEL_EXPORTER_PROMETHEUS_PORT: "9464",
    }),
    {
      serviceName: "api-blue",
      tracesUrl: "http://tempo:4318/v1/traces",
      metrics: { host: "127.0.0.1", port: 9464 },
    },
  );
});

test("the removed EDITAGENT_TRUST_TRACEPARENT changes nothing, whatever its value", () => {
  const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://tempo:4318" };
  for (const value of ["true", "false", "yes", ""])
    assert.deepEqual(
      parseTelemetryConfig("api", { ...env, EDITAGENT_TRUST_TRACEPARENT: value }),
      parseTelemetryConfig("api", env),
    );
});

test("a wrong telemetry value stops the start and names the variable", () => {
  for (const [name, value] of [
    ["OTEL_EXPORTER_OTLP_ENDPOINT", "tempo:4318"],
    ["OTEL_EXPORTER_OTLP_ENDPOINT", "http://user:secret@tempo:4318"],
    ["OTEL_EXPORTER_PROMETHEUS_PORT", "70000"],
    ["OTEL_SERVICE_NAME", "a b"],
  ] as const) {
    assert.throws(
      () => parseTelemetryConfig("api", { [name]: value }),
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.message.includes(name) &&
        !error.message.includes("secret"),
    );
  }
});

test("without an endpoint nothing is installed and nothing uses the network", async () => {
  const network = channel("net.client.socket");
  let attempts = 0;
  const count = () => {
    attempts += 1;
  };
  network.subscribe(count);
  try {
    const provider = metrics.getMeterProvider();
    await startTelemetry(parseTelemetryConfig("api", {}));
    await startTelemetry(parseTelemetryConfig("web", {}));
    assert.equal(metrics.getMeterProvider(), provider);
    await withSpan("no-export", {}, async () => undefined);
    recordJobTransition("media.inspect", "started");
    assert.equal(trace.getTracer("probe").startSpan("probe").isRecording(), false);
    await stopTelemetry();
    assert.equal(attempts, 0);
  } finally {
    network.unsubscribe(count);
  }
});

test("a configured process sends its spans and serves its metrics", async () => {
  const bodies: { path: string | undefined; body: string }[] = [];
  const collector = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      bodies.push({ path: request.url, body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const { port } = collector.address() as AddressInfo;
  const metricsPort = await freePort();
  try {
    await startTelemetry(
      parseTelemetryConfig("media-worker", {
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
        OTEL_EXPORTER_PROMETHEUS_PORT: String(metricsPort),
      }),
    );
    await withSpan("job media.inspect", { kind: "consumer" }, async () => {
      recordJobTransition("media.inspect", "started");
    });
    const scrape = await fetch(`http://127.0.0.1:${metricsPort}/metrics`);
    const text = await scrape.text();
    assert.match(
      text,
      /editagent_job_transitions_total\{job_type="media\.inspect",state="started"\} 1/,
    );
    assert.match(text, /target_info\{service_name="media-worker"\} 1/);
    assert.equal((await fetch(`http://127.0.0.1:${metricsPort}/`)).status, 404);
  } finally {
    await stopTelemetry();
    await new Promise((resolve) => collector.close(resolve));
  }
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]?.path, "/v1/traces");
  assert.match(bodies[0]?.body ?? "", /"name":"job media\.inspect"/);
  assert.match(bodies[0]?.body ?? "", /media-worker/);
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
