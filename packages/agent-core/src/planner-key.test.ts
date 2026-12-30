import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PlannerConfigurationError } from "@editagent/shared";
import { readPlannerKey } from "./planner-key.js";

test("the key is read from a private regular file, and no message names the file or its bytes", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "planner-key-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(32).toString("hex"),
    file = (name: string, content: string | Buffer, mode = 0o400) => {
      const target = path.join(directory, name);
      writeFileSync(target, content);
      chmodSync(target, mode);
      return target;
    };
  const link = path.join(directory, "link");
  symlinkSync(file("target", key), link);
  for (const good of [
    file("exact", key),
    file("newline", `${key}\n`),
    file("windows", `${key}\r\n`),
    file("group", key, 0o440),
    // Kubernetes and others publish a secret as a link to a regular file.
    link,
  ])
    assert.equal(readPlannerKey(good), key);

  const pipe = path.join(directory, "pipe");
  execFileSync("mkfifo", ["-m", "600", pipe]);
  for (const [bad, problem] of [
    [path.join(directory, "missing"), /cannot be opened/],
    [directory, /not a regular file/],
    ["/dev/null", /not a regular file/],
    [pipe, /not a regular file/],
    [file("readable", key, 0o404), /open to every user/],
    [file("writable", key, 0o602), /open to every user/],
    [file("empty", ""), /does not hold one key/],
    [file("blank", "\n"), /does not hold one key/],
    [file("short", "abc"), /does not hold one key/],
    [file("two", `${key}\n${key}\n`), /does not hold one key/],
    [file("assignment", `KEY = ${key}`), /does not hold one key/],
    [file("header", `${key}\r\nx-injected: 1`), /does not hold one key/],
    [
      file("bytes", Buffer.concat([Buffer.from(key), Buffer.from([0x80])])),
      /does not hold one key/,
    ],
    [file("large", key.repeat(20)), /too large/],
  ] as const)
    assert.throws(
      () => readPlannerKey(bad),
      (error: unknown) => {
        assert.ok(error instanceof PlannerConfigurationError);
        assert.match(error.message, /EDITAGENT_ANTHROPIC_API_KEY_FILE/);
        assert.match(error.message, problem);
        for (const secret of [key, directory])
          assert.equal(`${error.message}${error.stack}`.includes(secret), false);
        return true;
      },
      bad,
    );
});
