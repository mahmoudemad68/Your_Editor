/**
 * US-608: the observability stack stays opt-in, private and provisioned from these files, and
 * its dashboards and alerts read metrics that the services export. Needs no Docker.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
const { load } = createRequire(import.meta.resolve("eslint"))("js-yaml");

const DIR = "infra/observability";
const GRAFANA = `${DIR}/grafana`;
const yaml = (file) => load(readFileSync(file, "utf8"));
const compose = yaml("compose.yaml");
/** js-yaml leaves merge keys in place. */
const merged = ({ "<<": parents = [], ...own }) =>
  Object.assign({}, ...[parents].flat().map(merged), own);
const profiles = {
  prometheus: "observability",
  tempo: "observability",
  grafana: "observability",
  "dcgm-exporter": "observability-gpu",
};
const dashboards = readdirSync(`${GRAFANA}/dashboards`).map((file) =>
  JSON.parse(readFileSync(`${GRAFANA}/dashboards/${file}`, "utf8")),
);
const datasources = yaml(`${GRAFANA}/provisioning/datasources/datasources.yaml`).datasources;
const rules = yaml(`${GRAFANA}/provisioning/alerting/rules.yaml`).groups.flatMap(
  (group) => group.rules,
);
const targets = dashboards.flatMap(({ panels }) => panels.flatMap((panel) => panel.targets ?? []));
const queries = [
  ...targets.map((target) => target.expr),
  ...rules.flatMap((rule) => rule.data.map(({ model }) => model.expr)),
].filter(Boolean);

test("the stack is opt-in and every image is pinned by version and digest", () => {
  for (const [name, profile] of Object.entries(profiles)) {
    const service = compose.services[name];
    assert.deepEqual(service.profiles, [profile], name);
    assert.equal(service.build.dockerfile, `${DIR}/${name}/Dockerfile`);
    assert.match(
      readFileSync(service.build.dockerfile, "utf8"),
      /\nFROM [a-z0-9./-]+:v?\d+\.\d+\.\d+[\w.-]*@sha256:[0-9a-f]{64}\n$/,
      name,
    );
    assert.deepEqual(service.cap_drop, ["ALL"], name);
    assert.deepEqual(service.security_opt, ["no-new-privileges:true"], name);
  }
});

test("only Grafana is published, on the loopback address", () => {
  for (const name of Object.keys(profiles))
    if (name !== "grafana") assert.equal("ports" in compose.services[name], false, name);
  assert.deepEqual(compose.services.grafana.ports, ["127.0.0.1:${GRAFANA_PORT:-3300}:3000"]);
  // The metrics port of a service is never published either.
  for (const [name, { ports = [] }] of Object.entries(compose.services))
    for (const port of ports) assert.doesNotMatch(String(port), /9464|4318|9090|3200/, name);
});

test("the stack is on internal networks, except for the bridge of Grafana's loopback port", () => {
  // Without a list, Compose attaches the default network, which reaches the internet.
  const networksOf = (name) => compose.services[name].networks ?? ["default"];
  const members = (network) =>
    Object.keys(compose.services).filter((name) => [networksOf(name)].flat().includes(network));
  for (const name of ["prometheus", "tempo", "dcgm-exporter"])
    for (const network of networksOf(name))
      assert.equal(compose.networks[network]?.internal, true, `${name} ${network}`);
  // The documented exception: Docker cannot publish a port of an internal network.
  assert.deepEqual(networksOf("grafana"), ["telemetry", "grafana_access"]);
  assert.equal(compose.networks.telemetry.internal, true);
  assert.deepEqual(members("grafana_access"), ["grafana"]);
  assert.deepEqual(members("telemetry"), ["prometheus", "tempo", "grafana", "dcgm-exporter"]);
  assert.deepEqual(members("app_telemetry").sort(), [
    "agent-worker",
    "api",
    "prometheus",
    "tempo",
    "web",
  ]);
  // Every service that exports telemetry shares a network with Prometheus and Tempo.
  for (const [name, { environment }] of Object.entries(compose.services)) {
    if (!environment || !("OTEL_EXPORTER_OTLP_ENDPOINT" in merged(environment))) continue;
    for (const store of ["prometheus", "tempo"])
      assert.ok(
        networksOf(name).some((network) => networksOf(store).includes(network)),
        `${name} ${store}`,
      );
  }
});

test("telemetry of the services is off until it is configured", () => {
  const telemetry = compose["x-telemetry"];
  assert.equal(telemetry.OTEL_EXPORTER_OTLP_ENDPOINT, "${OTEL_EXPORTER_OTLP_ENDPOINT:-}");
  assert.equal(telemetry.OTEL_EXPORTER_PROMETHEUS_PORT, "${OTEL_EXPORTER_PROMETHEUS_PORT:-}");
  for (const name of [
    "api",
    "web",
    "agent-worker",
    "media-worker",
    "render-worker",
    "ai-worker",
    "ai-worker-gpu",
  ])
    for (const [key, value] of Object.entries(telemetry))
      assert.equal(merged(compose.services[name].environment)[key], value, `${name} ${key}`);
});

test("no setting makes the public API trust the trace context of its callers", () => {
  const removed = "EDITAGENT_TRUST_TRACEPARENT";
  for (const file of ["compose.yaml", ".env.example", `${DIR}/README.md`])
    assert.equal(readFileSync(file, "utf8").includes(removed), false, file);
  for (const file of ["apps/api/src", "packages/shared/src"].flatMap((source) =>
    readdirSync(source, { recursive: true })
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => `${source}/${name}`),
  ))
    assert.doesNotMatch(readFileSync(file, "utf8"), /TRUST_TRACEPARENT|trustTraceparent/, file);
});

test("Grafana has no anonymous, embedded, public or plugin-installing access", () => {
  const { environment, secrets } = compose.services.grafana;
  for (const off of [
    "GF_AUTH_ANONYMOUS_ENABLED",
    "GF_SECURITY_ALLOW_EMBEDDING",
    "GF_PUBLIC_DASHBOARDS_ENABLED",
    "GF_SNAPSHOTS_ENABLED",
    "GF_SNAPSHOTS_EXTERNAL_ENABLED",
    "GF_USERS_ALLOW_SIGN_UP",
    "GF_ANALYTICS_REPORTING_ENABLED",
    "GF_PLUGINS_PLUGIN_ADMIN_ENABLED",
  ])
    assert.equal(environment[off], "false", off);
  assert.equal(environment.GF_PLUGINS_PREINSTALL_DISABLED, "true");
  assert.equal(Object.keys(environment).includes("GF_INSTALL_PLUGINS"), false);
  // The password comes from an ignored file and never from this repository.
  assert.equal("GF_SECURITY_ADMIN_PASSWORD" in environment, false);
  assert.deepEqual(secrets, ["grafana_admin_password"]);
  assert.match(compose.secrets.grafana_admin_password.file, /:-\.local\//);
  assert.equal(yaml(`${DIR}/tempo.yaml`).usage_report.reporting_enabled, false);
});

test("Prometheus scrapes services of the Compose file", () => {
  const names = yaml(`${DIR}/prometheus.yml`).scrape_configs.flatMap((job) => [
    ...(job.static_configs ?? []).flatMap((config) =>
      config.targets.map((target) => target.split(":")[0]),
    ),
    ...(job.dns_sd_configs ?? []).flatMap((config) => config.names),
  ]);
  for (const name of names) assert.ok(name in compose.services, name);
  // A service that exports telemetry is scraped.
  const exporting = Object.entries(compose.services).filter(
    ([, { environment }]) => environment && "OTEL_EXPORTER_PROMETHEUS_PORT" in merged(environment),
  );
  for (const [name] of exporting) assert.ok(names.includes(name), name);
});

test("dashboards and alert rules use provisioned data sources and exported metrics", () => {
  const uids = datasources.map(({ uid }) => uid);
  assert.deepEqual(
    datasources.map(({ type }) => type),
    ["prometheus", "tempo"],
  );
  for (const target of targets) assert.ok(uids.includes(target.datasource.uid));
  for (const { datasourceUid } of rules.flatMap((rule) => rule.data))
    assert.ok(["__expr__", ...uids].includes(datasourceUid));

  const source = readFileSync("packages/shared/src/telemetry.ts", "utf8");
  const exported = new Set(source.match(/"editagent_[a-z_]+"/g).map((name) => name.slice(1, -1)));
  const used = queries.flatMap((query) => query.match(/\beditagent_[a-z_]+/g) ?? []);
  assert.ok(used.length > 20);
  for (const name of used)
    assert.ok(exported.has(name) || exported.has(name.replace(/_(bucket|sum|count)$/, "")), name);
});

test("the overview shows job states, tokens, cost and GPU use of the last 24 hours", () => {
  const overview = dashboards.find(({ uid }) => uid === "editagent-overview");
  assert.deepEqual(overview.time, { from: "now-24h", to: "now" });
  const shown = JSON.stringify(overview.panels);
  for (const metric of [
    "editagent_job_transitions_total",
    "editagent_job_duration_seconds",
    "editagent_queue_jobs",
    "editagent_render_duration_seconds",
    "editagent_llm_tokens_total",
    "editagent_llm_estimated_cost_usd_total",
    "DCGM_FI_DEV_GPU_UTIL",
  ])
    assert.ok(shown.includes(metric), metric);
});

test("identifiers are unique, so provisioning cannot overwrite one with another", () => {
  for (const ids of [dashboards.map(({ uid }) => uid), rules.map(({ uid }) => uid)])
    assert.equal(new Set(ids).size, ids.length);
  for (const { panels } of dashboards)
    assert.equal(new Set(panels.map(({ id }) => id)).size, panels.length);
  for (const needed of ["editagent-errors", "editagent-queue-stuck", "editagent-jobs-failed"])
    assert.ok(rules.some(({ uid }) => uid === needed));
});
