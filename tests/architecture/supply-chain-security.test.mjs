/**
 * The supply-chain workflow scans dependencies and the images compose.yaml
 * already builds or pins, plus the MinIO test image. Scan jobs cannot publish.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");

function read(relativePath) {
  return readFileSync(path.join(root, relativePath), "utf8");
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", ...options });
}

// t.after also runs when the test fails.
function temporaryDirectory(t, prefix) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("all compose images and the MinIO test image are the scan matrix", () => {
  const workflow = read(".github/workflows/supply-chain.yml");
  const compose = read("compose.yaml");
  const dockerfiles = [...workflow.matchAll(/dockerfile: (\S+)/g)].map((match) => match[1]);
  const composeDockerfiles = [...compose.matchAll(/dockerfile: (\S+)/g)].map((match) => match[1]);
  assert.deepEqual(
    [...new Set(dockerfiles)].sort(),
    [...new Set([...composeDockerfiles, "tests/integration/support/Minio.Dockerfile"])].sort(),
  );
  for (const dockerfile of dockerfiles) {
    read(dockerfile);
  }
  const composeImages = [...compose.matchAll(/^\s+image: (\S+)/gm)].map((match) => match[1]);
  const upstream = [...new Set(composeImages.filter((image) => !image.startsWith("editagent-")))];
  assert.deepEqual(upstream, []);
  assert.equal(workflow.includes("postgres:16.10-alpine"), false);
  assert.equal(workflow.includes("redis:7.4-alpine"), false);
  assert.equal(workflow.includes("tools/benchmarks/rendering/docker/Dockerfile"), false);
  assert.equal(workflow.includes("infra/object-ingress/Dockerfile"), false);
  assert.equal(workflow.includes("infra/postgres/Dockerfile"), true);
  assert.equal(workflow.includes("infra/redis/Dockerfile"), true);
});

test("the security check reports high and critical findings and does not publish", () => {
  const workflow = read(".github/workflows/supply-chain.yml");
  const scanner = read("infra/scripts/supply-chain-scan-image.sh");
  assert.match(workflow, /supply-chain-security:\n {4}name: supply-chain-security/);
  assert.match(workflow, /actions\/checkout@v7/);
  assert.match(workflow, /actions\/upload-artifact@v7/);
  assert.match(workflow, /actions\/download-artifact@v8/);
  assert.match(workflow, /pnpm\/action-setup@v6/);
  assert.match(workflow, /actions\/setup-node@v7/);
  assert.match(workflow, /actions\/setup-python@v7/);
  assert.match(workflow, /astral-sh\/setup-uv@v10\.4\.2/);
  assert.match(workflow, /gitleaks detect/);
  assert.match(workflow, /pnpm audit --json/);
  assert.match(workflow, /supply-chain-findings\.py/);
  assert.match(scanner, /--severity HIGH,CRITICAL/);
  assert.match(scanner, /--severity CRITICAL \\\n\s+--exit-code 1/);
  assert.match(scanner, /spdx-json=/);
  assert.match(scanner, /vulnerability ignore file is not allowed/);
  assert.equal(workflow.includes("docker push"), false);
  const scanJobs = workflow.split("\n  publish:")[0];
  assert.equal(scanJobs.includes("packages: write"), false);
  assert.equal(scanJobs.includes("environment: staging"), false);
  assert.equal(scanJobs.includes("ghcr.io"), false);
  assert.match(scanner, /--ignore-unfixed=false/);
  assert.equal(
    scanner.replaceAll("--ignore-unfixed=false", "").includes("--ignore-unfixed"),
    false,
  );
  assert.match(scanner, /--config=/);
  assert.match(scanner, /--ignorefile=/);
  assert.match(scanner, /--secret-config=/);
  assert.equal(scanner.includes("trivyignore"), true);
  assert.equal(workflow.includes("--ignore-unfixed"), false);
  assert.equal(read(".gitleaks.toml").includes("editagent-dev-password"), true);
  assert.equal(read(".gitleaks.toml").includes("editagent-dev-secret"), true);
});

test("dependabot watches the deployed postgres and redis images", () => {
  const dependabot = read(".github/dependabot.yml");
  assert.match(dependabot, /-\s+\/infra\/postgres\n/);
  assert.match(dependabot, /-\s+\/infra\/redis\n/);
});

test("dependabot proposes no routine MediaPipe upgrade and hides no security update", () => {
  const [, uv] = read(".github/dependabot.yml").split("package-ecosystem: uv\n");
  assert.match(
    uv,
    /ignore:\n {6}- dependency-name: mediapipe\n {8}update-types:\n(?: {10}- version-update:semver-(?:major|minor|patch)\n){3}$/,
  );
  // An entry without update types would also stop security updates.
  assert.equal(uv.match(/dependency-name:/g).length, uv.match(/update-types:/g).length);
  // The pin is exact, and the inventory names what is inside that wheel.
  const pin = /"mediapipe==([\d.]+)"/.exec(read("workers/ai-worker/pyproject.toml"))[1];
  const inventory = read("docs/operations/supply-chain-security.md");
  assert.match(inventory, new RegExp(`^\\| OpenCV .*\\| MediaPipe ${pin} `, "m"));
});

test("dependabot only watches directories that exist", () => {
  const dependabot = read(".github/dependabot.yml");
  const directories = [...dependabot.matchAll(/directory: (\S+)|- (\/\S+)/g)].map(
    (match) => match[1] ?? match[2],
  );
  assert.equal(directories.length > 0, true);
  for (const directory of directories) {
    const relative = directory === "/" ? "package.json" : `${directory.slice(1)}/Dockerfile`;
    if (directory === "/workers/ai-worker") {
      read("workers/ai-worker/pyproject.toml");
      continue;
    }
    read(relative);
  }
});

test("a vulnerability ignore file stops the scan before a tool runs", (t) => {
  const directory = temporaryDirectory(t, "editagent-ignore-");
  writeFileSync(path.join(directory, ".trivyignore"), "CVE-2020-0001\n");
  const result = run(
    path.join(root, "infra/scripts/supply-chain-scan-image.sh"),
    ["api", "example"],
    {
      cwd: directory,
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /vulnerability ignore file is not allowed/);
});

test("the security gate rejects a missing or failed scan and accepts a complete pass", (t) => {
  const required = execFileSync(path.join(root, "infra/scripts/supply-chain-required-scans.sh"), {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  assert.deepEqual(required, [
    "api",
    "web",
    "media-worker",
    "render-worker",
    "render-executor",
    "agent-worker",
    "ai-worker",
    "seaweedfs",
    "postgres",
    "redis",
    "test-minio",
    "prometheus",
    "tempo",
    "grafana",
    "dcgm-exporter",
    "dependencies",
  ]);
  const gate = path.join(root, "infra/scripts/supply-chain-security-gate.sh");
  const missing = temporaryDirectory(t, "editagent-scans-");
  for (const service of required.slice(0, -1)) {
    writeFileSync(path.join(missing, service), "pass\n");
  }
  const rejected = run(gate, [], { env: { ...process.env, SCAN_DIR: missing } });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /dependencies/);

  const failed = temporaryDirectory(t, "editagent-scans-");
  for (const service of required) {
    writeFileSync(path.join(failed, service), service === "seaweedfs" ? "fail\n" : "pass\n");
  }
  const failedResult = run(gate, [], { env: { ...process.env, SCAN_DIR: failed } });
  assert.notEqual(failedResult.status, 0);
  assert.match(failedResult.stderr, /seaweedfs/);

  const passed = temporaryDirectory(t, "editagent-scans-");
  for (const service of required) {
    writeFileSync(path.join(passed, service), "pass\n");
  }
  const passedResult = run(gate, [], { env: { ...process.env, SCAN_DIR: passed } });
  assert.equal(passedResult.status, 0, passedResult.stderr);
  assert.match(passedResult.stdout, /supply-chain security gate passed/);
});

test("node and Python reports keep high findings and fail on critical ones", (t) => {
  const nodeReport = path.join(root, "infra/scripts/node-audit-report.py");
  const highFile = path.join(temporaryDirectory(t, "editagent-node-"), "audit.json");
  writeFileSync(
    highFile,
    JSON.stringify({
      advisories: {
        1: {
          severity: "high",
          module_name: "example",
          cves: ["CVE-2026-1000"],
          title: "example high",
        },
      },
    }),
  );
  const high = run("python3", [nodeReport, highFile]);
  assert.equal(high.status, 0, high.stderr);
  assert.match(high.stdout, /HIGH Node vulnerabilities/);
  assert.match(high.stdout, /CVE-2026-1000/);

  const criticalFile = path.join(temporaryDirectory(t, "editagent-node-"), "audit.json");
  writeFileSync(
    criticalFile,
    JSON.stringify({
      vulnerabilities: {
        example: {
          severity: "critical",
          via: [{ title: "example critical", url: "CVE-2026-2000" }],
        },
      },
    }),
  );
  const critical = run("python3", [nodeReport, criticalFile]);
  assert.equal(critical.status, 1);
  assert.match(critical.stdout, /CRITICAL Node vulnerabilities/);

  const unknown = run("python3", [
    nodeReport,
    writeJson(temporaryDirectory(t, "editagent-node-"), { unexpected: true }),
  ]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /not recognized/);

  const highPython = pythonAudit(t, "HIGH");
  assert.equal(highPython.status, 0, highPython.stderr);
  assert.match(highPython.stdout, /High Python vulnerabilities/);
  const criticalPython = pythonAudit(t, "CRITICAL");
  assert.equal(criticalPython.status, 1);
  assert.match(criticalPython.stdout, /Critical Python vulnerabilities/);
});

test("Trivy findings are printed for high and critical rows", (t) => {
  const directory = temporaryDirectory(t, "editagent-trivy-");
  writeFileSync(
    path.join(directory, "trivy-api.json"),
    JSON.stringify({
      Results: [
        {
          Target: "api",
          Vulnerabilities: [
            {
              VulnerabilityID: "CVE-2026-3000",
              Severity: "HIGH",
              PkgName: "libc",
              InstalledVersion: "1",
              FixedVersion: "2",
            },
            {
              VulnerabilityID: "CVE-2026-3001",
              Severity: "CRITICAL",
              PkgName: "openssl",
              InstalledVersion: "3",
            },
            {
              VulnerabilityID: "CVE-2026-3002",
              Severity: "LOW",
              PkgName: "ignore-me",
              InstalledVersion: "1",
            },
          ],
        },
      ],
    }),
  );
  const result = run("python3", [
    path.join(root, "infra/scripts/supply-chain-findings.py"),
    directory,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /CVE-2026-3000/);
  assert.match(result.stdout, /CVE-2026-3001/);
  assert.match(result.stdout, /fixed=none/);
  assert.equal(result.stdout.includes("CVE-2026-3002"), false);
  assert.match(result.stdout, /critical=1 high=1/);
});

test("a CVSS 4.0 critical vector fails and an unscored finding cannot pass", (t) => {
  const critical = pythonAuditVector(
    t,
    "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:N/SC:N/SI:N/SA:N",
    "CVSS_V4",
  );
  assert.equal(critical.status, 1);
  assert.match(critical.stdout, /Critical Python vulnerabilities/);

  const missing = pythonAuditDocument(t, { id: "PYSEC-2026-1" });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /no severity/);

  const broken = pythonAuditDocument(t, {
    id: "PYSEC-2026-2",
    severity: [{ type: "CVSS_V4", score: "CVSS:4.0/AV:N" }],
  });
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /Unparseable Python vulnerability severities/);
});

test("repository Trivy configuration cannot hide a critical finding", (t) => {
  for (const config of [
    "vulnerability:\n  ignore-unfixed: true\n",
    "ignorefile: custom.trivyignore\n",
  ]) {
    const directory = temporaryDirectory(t, "editagent-trivy-config-");
    writeFileSync(path.join(directory, "trivy.yaml"), config);
    writeFileSync(path.join(directory, "custom.trivyignore"), "CVE-2026-9999\n");
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    const log = path.join(directory, "trivy-args.log");
    writeFileSync(
      path.join(bin, "syft"),
      '#!/bin/sh\nfor arg in "$@"; do case "$arg" in spdx-json=*) printf \'{ }\\n\' > "${arg#spdx-json=}" ;; esac; done\nexit 0\n',
    );
    writeFileSync(
      path.join(bin, "trivy"),
      `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
if [ "$1" = "version" ]; then
  echo Version: test
  exit 0
fi
printf '%s\\n' "$*" | grep -q -- '--config=' || exit 0
printf '%s\\n' "$*" | grep -q -- '--ignorefile=' || exit 0
printf '%s\\n' "$*" | grep -q -- '--secret-config=' || exit 0
printf '%s\\n' "$*" | grep -q -- '--ignore-unfixed=false' || exit 0
output=""
previous=""
for arg in "$@"; do
  if [ "$previous" = "--output" ]; then
    output=$arg
  fi
  previous=$arg
done
if [ -n "$output" ]; then
  printf '%s\\n' '{"Results":[{"Vulnerabilities":[{"VulnerabilityID":"CVE-2026-9999","Severity":"CRITICAL","PkgName":"openssl","InstalledVersion":"1"}]}]}' > "$output"
  exit 0
fi
if printf '%s\\n' "$*" | grep -q -- '--exit-code 1'; then
  exit 1
fi
exit 0
`,
    );
    chmodSync(path.join(bin, "syft"), 0o755);
    chmodSync(path.join(bin, "trivy"), 0o755);
    const result = run(
      path.join(root, "infra/scripts/supply-chain-scan-image.sh"),
      ["api", "example"],
      { cwd: directory, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.equal(readFileSync(log, "utf8").includes("--ignore-unfixed=false"), true);
    assert.equal(readFileSync(log, "utf8").includes("--config="), true);
    assert.equal(readFileSync(log, "utf8").includes("--ignorefile="), true);
    assert.equal(readFileSync(log, "utf8").includes("--exit-code 1"), true);
    let passExists = true;
    try {
      readFileSync(path.join(directory, "api"), "utf8");
    } catch {
      passExists = false;
    }
    assert.equal(passExists, false);
  }
});

test("a placeholder allowlist does not hide another secret on the same line", (t) => {
  const directory = temporaryDirectory(t, "editagent-gitleaks-");
  const secret = ["xoxb-123456789012", "-1234567890123", "-abcdefghijklmnopqrstuvwx"].join("");
  writeFileSync(path.join(directory, "placeholder.txt"), "password=editagent-dev-password\n");
  writeFileSync(
    path.join(directory, "mixed.txt"),
    `password=editagent-dev-password slack=${secret}\n`,
  );
  const config = path.join(root, ".gitleaks.toml");
  const gitleaks = gitleaksCommand(t);
  const placeholder = run(
    gitleaks,
    [
      "detect",
      "--no-git",
      "--source",
      path.join(directory, "placeholder.txt"),
      "--config",
      config,
      "--redact",
      "--exit-code",
      "1",
    ],
    { env: process.env },
  );
  assert.equal(placeholder.status, 0, spawnText(placeholder));
  const mixed = run(gitleaks, [
    "detect",
    "--no-git",
    "--source",
    path.join(directory, "mixed.txt"),
    "--config",
    config,
    "--redact",
    "--exit-code",
    "1",
  ]);
  assert.equal(mixed.status, 1, spawnText(mixed));
});

test("the six reviewed secret exceptions preserve positive-control detection", (t) => {
  const result = run("python3", [
    path.join(root, "infra/scripts/test-secret-exceptions.py"),
    gitleaksCommand(t),
  ]);
  assert.equal(result.status, 0, spawnText(result));
  assert.match(result.stdout, /SECRET_EXCEPTION_CONTROLS PASS/);
});

test("the Python audit includes locked development dependencies", () => {
  const script = read("infra/scripts/audit-python.sh");
  assert.equal(script.includes("--no-dev"), false);
  // The installed distributions are audited, not a requirements file that pip resolves again.
  assert.match(script, /uv sync \\\n(?: {2}\S.*\\\n)* {2}--frozen \\\n {2}--all-groups/);
  assert.match(
    script,
    /^audit python-audit\.json --path "\$installed" --installed "\$installed"$/m,
  );
  assert.equal(script.includes("uv export"), false);
  assert.match(script, /unset UV_NO_DEV/);
  assert.match(script, /unset UV_NO_GROUP/);
  assert.match(script, /unset UV_NO_DEFAULT_GROUPS/);
  const exportEnv = { ...process.env };
  delete exportEnv.UV_NO_DEV;
  delete exportEnv.UV_NO_GROUP;
  delete exportEnv.UV_NO_DEFAULT_GROUPS;
  const exported = execFileSync(
    "uv",
    [
      "export",
      "--project",
      path.join(root, "workers/ai-worker"),
      "--frozen",
      "--all-groups",
      "--no-emit-project",
      "--no-hashes",
      "--format",
      "requirements-txt",
    ],
    { encoding: "utf8", env: exportEnv },
  );
  for (const name of ["ruff==", "mypy==", "pytest==", "import-linter=="]) {
    assert.equal(exported.includes(name), true, name);
  }
  // What uv installs from the lock leaves out the parts of MediaPipe that the worker does not use.
  assert.match(exported, /^mediapipe==/m);
  for (const name of ["matplotlib", "opencv-contrib-python", "sounddevice", "pillow"])
    assert.equal(new RegExp(`^${name}==`, "m").test(exported), false, name);
});

test("a Python audit that covers fewer distributions than are installed fails", (t) => {
  const directory = temporaryDirectory(t, "editagent-python-installed-"),
    report = path.join(directory, "report.json"),
    site = path.join(directory, "site");
  const audit = (dependencies) => {
    writeFileSync(report, JSON.stringify({ dependencies }));
    return run("python3", [
      path.join(root, "infra/scripts/python_audit_report.py"),
      report,
      "0",
      "--installed",
      site,
    ]);
  };
  mkdirSync(site);
  // An empty or misplaced environment is not a clean one.
  assert.notEqual(audit([]).status, 0);
  for (const name of ["Demo_One", "demo-two"]) {
    mkdirSync(path.join(site, `${name}-1.0.dist-info`));
    writeFileSync(
      path.join(site, `${name}-1.0.dist-info/METADATA`),
      `Metadata-Version: 2.4\nName: ${name}\nVersion: 1.0\n`,
    );
  }
  const one = { name: "demo-one", version: "1.0", vulns: [] };
  assert.equal(audit([one, { name: "demo-two", version: "1.0", vulns: [] }]).status, 0);
  for (const second of [
    [],
    [{ name: "demo-two", version: "1.1", vulns: [] }],
    [{ name: "demo-two", version: "1.0", skip_reason: "not found on PyPI" }],
  ])
    assert.equal(audit([one, ...second]).status, 1);
});

test("scanner archives are pinned and are not extracted before a checksum", (t) => {
  const script = read("infra/scripts/install-supply-chain-tools.sh");
  assert.equal(/curl[^\n]*\|[^\n]*tar/.test(script), false);
  for (const pin of [
    "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
    "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
    "c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f",
    "a1ee9f6ffb7d112b64ff726a2a0717c21175c1114361391f4a132956751a13b3",
    "54a87372498168b2d033e876fd41fa4e8035b872699e525a57046e1f2f09c860",
    "ee6d4566373a05b344bc6b5f1706f14419bf9338ba39ff686e247deefe9b8818",
  ]) {
    assert.equal(script.includes(pin), true, pin);
  }
  const installer = path.join(root, "infra/scripts/install-supply-chain-tools.sh");
  const corrupted = path.join(temporaryDirectory(t, "editagent-archive-"), "corrupt.tar.gz");
  writeFileSync(corrupted, "this is not the gitleaks release archive\n");
  const rejected = run(installer, [
    "--verify-archive",
    "gitleaks_8.30.1_linux_x64.tar.gz",
    corrupted,
  ]);
  assert.notEqual(rejected.status, 0);
  assert.match(spawnText(rejected), /checksum mismatch for gitleaks_8.30.1_linux_x64.tar.gz/);

  const missing = run(installer, [
    "--verify-archive",
    "trivy_0.75.0_Linux-64bit.tar.gz",
    path.join(tmpdir(), "editagent-missing-archive.tar.gz"),
  ]);
  assert.notEqual(missing.status, 0);
  assert.match(spawnText(missing), /missing archive: trivy_0.75.0_Linux-64bit.tar.gz/);

  const emptyDir = temporaryDirectory(t, "editagent-empty-archive-");
  const emptyArchive = path.join(emptyDir, "empty.tar.gz");
  writeFileSync(emptyArchive, "");
  const empty = run(installer, [
    "--verify-archive",
    "syft_1.54.0_linux_amd64.tar.gz",
    emptyArchive,
  ]);
  assert.notEqual(empty.status, 0);
  assert.match(spawnText(empty), /empty archive: syft_1.54.0_linux_amd64.tar.gz/);
});

test("a corrupted scanner archive is rejected before tar runs", (t) => {
  const directory = temporaryDirectory(t, "editagent-scanner-install-");
  const bin = path.join(directory, "bin");
  const marker = path.join(directory, "tar-ran");
  const fakeBin = path.join(directory, "fake-bin");
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, "tar"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 0\n`);
  chmodSync(path.join(fakeBin, "tar"), 0o755);
  const corrupted = path.join(directory, "gitleaks.tar.gz");
  writeFileSync(corrupted, "not a release archive\n");
  const result = run(path.join(root, "infra/scripts/install-supply-chain-tools.sh"), ["gitleaks"], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      // The installer leaves its mktemp directory behind on a checksum mismatch.
      TMPDIR: directory,
      SUPPLY_CHAIN_BIN: bin,
      SUPPLY_CHAIN_URL_GITLEAKS: `file://${corrupted}`,
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(spawnText(result), /checksum mismatch/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(bin, "gitleaks")), false);
});

test("a preinstalled scanner with the wrong version is rejected", (t) => {
  const directory = temporaryDirectory(t, "editagent-scanner-version-");
  const fakeBin = path.join(directory, "path");
  const dest = path.join(directory, "dest");
  const marker = path.join(directory, "curl-ran");
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, "gitleaks"), "#!/bin/sh\nprintf '%s\\n' 1.2.3\n");
  writeFileSync(path.join(fakeBin, "trivy"), "#!/bin/sh\nprintf '%s\\n' 'Version: 0.1.0'\n");
  writeFileSync(path.join(fakeBin, "syft"), "#!/bin/sh\nprintf '%s\\n' 'Version:       0.1.0'\n");
  writeFileSync(path.join(fakeBin, "curl"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`);
  for (const name of ["gitleaks", "trivy", "syft", "curl"]) {
    chmodSync(path.join(fakeBin, name), 0o755);
  }
  const result = run(path.join(root, "infra/scripts/install-supply-chain-tools.sh"), ["all"], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      SUPPLY_CHAIN_BIN: dest,
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(spawnText(result), /preinstalled gitleaks/);
  assert.match(spawnText(result), /does not match required version 8\.30\.1/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(dest, "gitleaks")), false);
});

test("a preinstalled scanner at the pinned version is kept", (t) => {
  const directory = temporaryDirectory(t, "editagent-scanner-match-");
  const fakeBin = path.join(directory, "path");
  const dest = path.join(directory, "dest");
  const marker = path.join(directory, "curl-ran");
  mkdirSync(fakeBin);
  writeFileSync(
    path.join(fakeBin, "gitleaks"),
    "#!/bin/sh\nif [ \"$1\" = version ]; then printf '%s\\n' 8.30.1; exit 0; fi\nexit 1\n",
  );
  writeFileSync(path.join(fakeBin, "curl"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`);
  chmodSync(path.join(fakeBin, "gitleaks"), 0o755);
  chmodSync(path.join(fakeBin, "curl"), 0o755);
  const result = run(path.join(root, "infra/scripts/install-supply-chain-tools.sh"), ["gitleaks"], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      SUPPLY_CHAIN_BIN: dest,
    },
  });
  assert.equal(result.status, 0, spawnText(result));
  assert.match(result.stdout, /using preinstalled gitleaks 8\.30\.1/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(path.join(dest, "gitleaks")), false);
});

test("media-worker FFmpeg is built without libxml2 or MPEG-DASH", () => {
  const dockerfile = read("workers/media-worker/Dockerfile");
  const build = read("workers/media-worker/build-ffmpeg.sh");
  const verify = read("infra/scripts/verify-media-ffmpeg.sh");
  assert.equal(dockerfile.includes("ffmpeg=7:"), false);
  assert.match(dockerfile, /build-ffmpeg\.sh/);
  assert.match(dockerfile, /libxml2 must not be installed/);
  assert.match(dockerfile, /USER 10001:10001/);
  assert.match(build, /--disable-libxml2/);
  assert.equal(build.includes("--enable-libxml2"), false);
  assert.equal(build.includes("dash"), true);
  assert.match(build, /de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f/);
  assert.match(build, /MPEG-DASH demuxer was built/);
  // Render output verification fails closed without it (issue #152).
  assert.match(build, /--enable-encoder=\S*\bwrapped_avframe\b/);
  // The frame of a b-roll asset leaves the sandbox as bare pixels (US-412).
  assert.match(build, /--enable-encoder=\S*\brawvideo\b/);
  assert.match(build, /--enable-muxer=\S*\brawvideo\b/);
  assert.match(verify, /sample\.webm/);
  assert.match(verify, /sample\.mkv/);
  assert.match(verify, /Invalid data found when processing input/);
  const workflow = read(".github/workflows/supply-chain.yml");
  assert.match(workflow, /verify-media-ffmpeg\.sh/);
});

test("redis rejects OpenSSL older than the patched revision", (t) => {
  const dockerfile = read("infra/redis/Dockerfile");
  const script = read("infra/redis/require-openssl.sh");
  assert.equal(dockerfile.includes("libcrypto3="), false);
  assert.equal(dockerfile.includes("libssl3="), false);
  assert.match(dockerfile, /apk add --no-cache --upgrade libcrypto3 libssl3/);
  for (const name of ["busybox", "busybox-binsh", "ssl_client"]) {
    assert.match(dockerfile, new RegExp(`apk add --no-cache --upgrade [^\\n]*(?<= )${name}(?= )`));
  }
  assert.match(dockerfile, /require-openssl\.sh 3\.5\.9-r0/);
  assert.match(script, /apk version -t/);

  const directory = temporaryDirectory(t, "editagent-openssl-");
  const fakeBin = path.join(directory, "bin");
  mkdirSync(fakeBin);
  writeFileSync(
    path.join(fakeBin, "apk"),
    `#!/bin/sh
if [ "$1" = version ] && [ "$2" = -t ]; then
  ${JSON.stringify(process.execPath)} -e 'const [a,b]=process.argv.slice(1); const parse=(v)=>{const m=/^(\\d+)\\.(\\d+)\\.(\\d+)-r(\\d+)$/.exec(v); if(!m) process.exit(2); return m.slice(1).map(Number)}; const left=parse(a); const right=parse(b); for (let i=0;i<4;i++){ if(left[i]!==right[i]) { process.stdout.write(left[i]<right[i]?"<":">"); process.exit(0)} } process.stdout.write("=")' "$3" "$4"
  exit 0
fi
echo "unexpected apk $*" >&2
exit 1
`,
  );
  chmodSync(path.join(fakeBin, "apk"), 0o755);
  const checker = path.join(root, "infra/redis/require-openssl.sh");
  const database = (crypto, ssl) => {
    const file = path.join(mkdtempSync(path.join(directory, "db-")), "installed");
    writeFileSync(file, `P:libcrypto3\nV:${crypto}\nP:libssl3\nV:${ssl}\n`);
    return file;
  };
  const envFor = (file) => ({
    ...process.env,
    PATH: `${fakeBin}:/usr/bin:/bin`,
    OPENSSL_INSTALLED_DB: file,
  });
  const current = run(checker, ["3.3.7-r2"], { env: envFor(database("3.3.7-r2", "3.3.7-r2")) });
  assert.equal(current.status, 0, spawnText(current));
  assert.match(current.stdout, /libcrypto3 3\.3\.7-r2/);
  const newer = run(checker, ["3.3.7-r2"], { env: envFor(database("3.3.8-r0", "3.4.0-r1")) });
  assert.equal(newer.status, 0, spawnText(newer));
  const older = run(checker, ["3.3.7-r2"], { env: envFor(database("3.3.7-r1", "3.3.7-r2")) });
  assert.notEqual(older.status, 0);
  assert.match(spawnText(older), /libcrypto3 3\.3\.7-r1 is older than required 3\.3\.7-r2/);
  const partial = path.join(directory, "partial");
  writeFileSync(partial, "P:libcrypto3\nV:3.3.7-r2\n");
  const partialResult = run(checker, ["3.3.7-r2"], { env: envFor(partial) });
  assert.notEqual(partialResult.status, 0);
  assert.match(spawnText(partialResult), /missing package: libssl3/);
  const absent = run(checker, ["3.3.7-r2"], {
    env: envFor(path.join(directory, "does-not-exist")),
  });
  assert.notEqual(absent.status, 0);
  assert.match(spawnText(absent), /missing Alpine installed database/);
});

function spawnText(result) {
  return `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`;
}

function gitleaksCommand(t) {
  const found = run("gitleaks", ["version"]);
  if (found.status === 0) {
    return "gitleaks";
  }
  const bin = temporaryDirectory(t, "editagent-gitleaks-bin-");
  const install = run(
    path.join(root, "infra/scripts/install-supply-chain-tools.sh"),
    ["gitleaks"],
    {
      // A stalled download must fail here: the runner's 12 minute file limit kills
      // the process, and then no cleanup runs. Two tests install gitleaks.
      timeout: 240_000,
      env: {
        ...process.env,
        SUPPLY_CHAIN_BIN: bin,
        TMPDIR: bin,
        PATH: "/usr/bin:/bin",
      },
    },
  );
  assert.equal(install.status, 0, spawnText(install));
  return path.join(bin, "gitleaks");
}

function writeJson(directory, value) {
  const file = path.join(directory, "audit.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function pythonAuditVector(t, vector, type) {
  return pythonAuditDocument(t, {
    id: "CVE-2026-4000",
    severity: [{ type, score: vector }],
  });
}

function pythonAuditDocument(t, document) {
  const directory = temporaryDirectory(t, "editagent-python-");
  writeFileSync(path.join(directory, `${document.id}.json`), JSON.stringify(document));
  const report = path.join(directory, "report.json");
  writeFileSync(
    report,
    JSON.stringify({
      dependencies: [{ name: "demo", version: "1", vulns: [{ id: document.id }] }],
    }),
  );
  return run("python3", [path.join(root, "infra/scripts/python_audit_report.py"), report, "1"], {
    env: { ...process.env, PYTHON_AUDIT_OSV_FIXTURE: directory },
  });
}

function pythonAudit(t, severity) {
  const directory = temporaryDirectory(t, "editagent-python-");
  const vector =
    severity === "CRITICAL"
      ? "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"
      : "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N";
  writeFileSync(
    path.join(directory, "CVE-2026-4000.json"),
    JSON.stringify({ severity: [{ type: "CVSS_V3", score: vector }] }),
  );
  const report = path.join(directory, "report.json");
  writeFileSync(
    report,
    JSON.stringify({
      dependencies: [{ name: "demo", version: "1", vulns: [{ id: "CVE-2026-4000" }] }],
    }),
  );
  return run("python3", [path.join(root, "infra/scripts/python_audit_report.py"), report, "1"], {
    env: { ...process.env, PYTHON_AUDIT_OSV_FIXTURE: directory },
  });
}
