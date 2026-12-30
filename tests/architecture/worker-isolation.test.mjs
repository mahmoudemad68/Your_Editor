/**
 * US-422: every worker service keeps its container hardening and, except for the agent worker,
 * stays without a route to the internet. Reads the Compose files directly, so it needs no Docker.
 * The running containers are checked by tools/test/worker-isolation-proof.mjs and
 * tools/render/isolation-proof.mjs. Reasons and limits: docs/security/worker-isolation.md.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
const { load: parse } = createRequire(import.meta.resolve("eslint"))("js-yaml");

const GIB = 1024 ** 3;
// Upper bounds. Raising one is a security decision: change the documentation with it.
const WORKERS = {
  "agent-worker": { cpus: 1, memory: 1 * GIB, pids: 64, egress: true },
  "media-worker": { cpus: 2, memory: 4 * GIB, pids: 256 },
  "render-worker": { cpus: 1, memory: 1 * GIB, pids: 64 },
  "render-executor": { cpus: 2, memory: 6 * GIB, pids: 256, offline: true },
  "ai-worker": { cpus: 2, memory: 3 * GIB, pids: 128 },
  "ai-worker-gpu": { cpus: 2, memory: 3 * GIB, pids: 128 },
};
// Settings that weaken or bypass the baseline; no worker needs any of them.
const FORBIDDEN = [
  "<<", // A merge would bring in settings that this test does not see.
  "cap_add",
  "cgroup",
  "cgroup_parent",
  "device_cgroup_rules",
  "devices",
  "dns",
  "external_links",
  "extends",
  "extra_hosts",
  "ipc",
  "links",
  "pid",
  "ports",
  "privileged",
  "userns_mode",
  "uts",
  "volumes_from",
];
const DOCKERFILES = {
  "agent-worker": "workers/agent-worker/Dockerfile",
  "media-worker": "workers/media-worker/Dockerfile",
  "render-worker": "workers/render-worker/Dockerfile",
  "ai-worker": "workers/ai-worker/Dockerfile",
};

// Compose's own merge tags are not YAML types. Only the staging file has them, on known keys.
const load = (file) => parse(readFileSync(file, "utf8").replace(/!(?:reset|override) ?/g, ""));
const compose = load("compose.yaml");
const staging = load("compose.staging.yaml");

function bytes(value) {
  const [, amount, unit] = /^(\d+)([kmg]?)$/.exec(String(value)) ?? [];
  assert.ok(amount, `Unreadable size: ${value}`);
  return Number(amount) * { "": 1, k: 1024, m: 1024 ** 2, g: GIB }[unit];
}

function problems(name, service, file = compose) {
  const expected = WORKERS[name];
  const found = [];
  const check = (condition, message) => condition || found.push(message);
  check(service.user === "10001:10001", "user");
  check(service.init === true, "init");
  check(service.read_only === true, "read_only");
  check(JSON.stringify(service.cap_drop) === '["ALL"]', "cap_drop");
  // Exactly this entry: a seccomp or AppArmor option would replace the runtime's default.
  check(JSON.stringify(service.security_opt) === '["no-new-privileges:true"]', "security_opt");
  check(service.cpus > 0 && service.cpus <= expected.cpus, "cpus");
  check(service.mem_limit && bytes(service.mem_limit) <= expected.memory, "mem_limit");
  // Equal limits leave no swap to escape into.
  check(service.memswap_limit === service.mem_limit, "memswap_limit");
  check(service.pids_limit > 0 && service.pids_limit <= expected.pids, "pids_limit");
  for (const key of FORBIDDEN) check(!(key in service), key);
  check(!service.deploy?.resources?.limits, "deploy limits");

  const mounts = service.tmpfs ?? [];
  check(
    mounts.length === 1 && /^\/tmp:rw,nosuid,nodev,noexec,size=\d+[mg],mode=1777$/.test(mounts[0]),
    "tmpfs",
  );
  for (const volume of service.volumes ?? []) {
    const [source, target, mode] = String(volume).split(":");
    check(source in file.volumes && target?.startsWith("/") && !mode, `volume ${source}`);
  }

  if (expected.offline) {
    check(service.network_mode === "none" && !service.networks, "network_mode");
    return found;
  }
  check(!("network_mode" in service), "network_mode");
  // Without a list, Compose attaches the default network, which reaches the internet.
  const networks = Array.isArray(service.networks)
    ? service.networks
    : Object.keys(service.networks ?? { default: {} });
  if (expected.egress) {
    // Its metrics and traces go over a network without a route out (US-608).
    check(networks.join() === "default,app_telemetry", "networks");
    check(file.networks?.app_telemetry?.internal === true, "app_telemetry is not internal");
  } else {
    check(networks.length === 1, "networks");
    for (const network of networks)
      check(file.networks?.[network]?.internal === true, `network ${network} is not internal`);
  }
  return found;
}

test("every worker service in compose.yaml keeps the isolation baseline", () => {
  const workers = Object.keys(compose.services).filter((name) => /worker|executor/.test(name));
  assert.deepEqual(workers.sort(), Object.keys(WORKERS).sort(), "A new worker needs a baseline");
  for (const name of workers) assert.deepEqual(problems(name, compose.services[name]), [], name);
});

test("staging changes only the image of a worker and no network or volume", () => {
  assert.deepEqual(Object.keys(staging), ["services"]);
  for (const name of Object.keys(WORKERS))
    assert.deepEqual(Object.keys(staging.services[name]).sort(), ["build", "image"], name);
});

test("media, render and AI workers share no network with each other or the public services", () => {
  const members = (network) =>
    Object.entries(compose.services)
      .filter(([, { networks }]) =>
        Array.isArray(networks) ? networks.includes(network) : networks && network in networks,
      )
      .map(([name]) => name)
      .sort();
  // Prometheus and Tempo run only with the observability profile (US-608).
  const shared = ["postgres", "prometheus", "redis", "seaweed-s3", "tempo"];
  assert.deepEqual(members("media_control"), ["media-worker", ...shared].sort());
  assert.deepEqual(members("render_control"), ["render-worker", ...shared].sort());
  assert.deepEqual(members("analysis_control"), ["ai-worker", "ai-worker-gpu", ...shared].sort());
});

test("disk use is bounded: tmpfs for rendering, file size and job quota for media and analysis", () => {
  for (const name of ["render-work", "render-control"])
    assert.match(compose.volumes[name].driver_opts.o, /^size=\d+,.*nosuid,nodev,noexec$/, name);
  for (const name of ["render-worker", "render-executor"])
    assert.equal(compose.services[name].ulimits.fsize, GIB, name);
  const media = compose.services["media-worker"];
  assert.equal(media.ulimits.fsize, 12 * GIB);
  assert.deepEqual(media.volumes, ["media-scratch:/media-scratch"]);
  assert.equal(media.environment.PROBE_TMPDIR, "/media-scratch");
  const mounted = Object.entries(compose.services).filter(([, { volumes = [] }]) =>
    volumes.some((volume) => String(volume).startsWith("media-scratch:")),
  );
  assert.deepEqual(
    mounted.map(([name]) => name),
    ["media-worker"],
  );
  for (const [name, { volumes = [], environment }] of Object.entries(compose.services)) {
    const analysis = /^ai-worker/.test(name);
    assert.equal(volumes.includes("analysis-scratch:/analysis-scratch"), analysis, name);
    // This parser leaves a merge key as it is.
    const settings = { ...environment?.["<<"], ...environment };
    if (analysis) assert.equal(settings.EDITAGENT_ANALYSIS_SCRATCH, "/analysis-scratch", name);
  }
  // The job limits one file to the largest proxy it accepts, and it stages one.
  const read = (file) => readFileSync(`workers/ai-worker/src/editagent_ai_worker/${file}`, "utf8");
  assert.match(read("domain/analysis/faces.py"), /^MAX_PROXY_BYTES = 1024\*\*3$/m);
  assert.match(read("composition/analysis_job.py"), /RLIMIT_FSIZE, \(\S.*, MAX_PROXY_BYTES\)/);
});

test("every worker image ends as the unprivileged user", () => {
  for (const [name, file] of Object.entries(DOCKERFILES)) {
    const users = readFileSync(file, "utf8").match(/^USER .*$/gm);
    assert.ok(users?.length, name);
    assert.deepEqual([...new Set(users)], ["USER 10001:10001"], name);
  }
});

test("the guard reports each weakened setting", () => {
  const media = compose.services["media-worker"];
  const weakened = [
    ["user", { user: "0:0" }],
    ["read_only", { read_only: false }],
    ["cap_drop", { cap_drop: ["NET_RAW"] }],
    ["cap_add", { cap_add: ["SYS_ADMIN"] }],
    ["security_opt", { security_opt: ["no-new-privileges:true", "seccomp=unconfined"] }],
    ["security_opt", { security_opt: undefined }],
    ["cpus", { cpus: undefined }],
    ["mem_limit", { mem_limit: "64g", memswap_limit: "64g" }],
    ["memswap_limit", { memswap_limit: "-1" }],
    ["pids_limit", { pids_limit: -1 }],
    ["tmpfs", { tmpfs: ["/tmp"] }],
    ["volume /var/run/docker.sock", { volumes: ["/var/run/docker.sock:/var/run/docker.sock"] }],
    ["network default is not internal", { networks: ["default"] }],
    ["network default is not internal", { networks: undefined }],
    ["network_mode", { network_mode: "host" }],
  ];
  for (const [problem, change] of weakened)
    assert.deepEqual(problems("media-worker", { ...media, ...change }), [problem]);
  const open = { ...compose, networks: { media_control: { internal: false } } };
  assert.deepEqual(problems("media-worker", media, open), [
    "network media_control is not internal",
  ]);
});

test("the planner is off by default, and only the agent worker can get the key of its provider", () => {
  const settings = [
    "EDITAGENT_PLANNER_PROVIDER",
    "EDITAGENT_PLANNER_MODEL",
    "EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN",
    "EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN",
    "EDITAGENT_RENDER_VERSION",
  ];
  // This reader leaves a YAML merge as a key of its own.
  const environment = ({ "<<": merged = [], ...own }) => Object.assign({}, ...[merged].flat(), own);
  const api = environment(compose.services.api.environment);
  const worker = environment(compose.services["agent-worker"].environment);
  for (const name of settings) {
    assert.equal(worker[name], `\${${name}:-}`);
    // Both services have to bind a run to the same planner.
    assert.equal(api[name], worker[name]);
  }
  // The path in the container is set only with a file of the operator, and never the key itself.
  assert.equal(
    worker.EDITAGENT_ANTHROPIC_API_KEY_FILE,
    "${EDITAGENT_ANTHROPIC_API_KEY_FILE:+/run/secrets/anthropic_api_key}",
  );
  assert.deepEqual(compose.secrets.anthropic_api_key, {
    file: "${EDITAGENT_ANTHROPIC_API_KEY_FILE:-/dev/null}",
  });
  const holders = Object.entries(compose.services)
    .filter(([, service]) => /anthropic/i.test(JSON.stringify(service)))
    .map(([name]) => name);
  assert.deepEqual(holders, ["agent-worker"]);
  assert.doesNotMatch(JSON.stringify(staging), /anthropic|PLANNER/i);
});
