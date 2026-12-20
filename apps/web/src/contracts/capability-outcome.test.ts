import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fromApiResult,
  isMicrosecondString,
  MAX_MICROSECONDS,
  MIN_MICROSECONDS,
} from "./capability-outcome";

test("HTTP 401 maps to unauthenticated and 403 stays forbidden", () => {
  assert.deepEqual(fromApiResult({ ok: false, status: 401, message: "Sign in again." }), {
    kind: "unauthenticated",
    message: "Sign in again.",
  });
  assert.deepEqual(fromApiResult({ ok: false, status: 403, message: "Not allowed." }), {
    kind: "forbidden",
    cause: "forbidden",
    message: "Not allowed.",
  });
});

test("other transport results keep their mapping", () => {
  assert.deepEqual(fromApiResult({ ok: true, data: 1 }), { kind: "success", data: 1 });
  assert.equal(fromApiResult({ ok: false, status: 404, message: "x" }).kind, "not-found");
  assert.equal(fromApiResult({ ok: false, status: 409, message: "x" }).kind, "conflict");
  assert.equal(fromApiResult({ ok: false, status: 412, message: "x" }).kind, "conflict");
  assert.deepEqual(fromApiResult({ ok: false, status: 0, message: "raw" }), {
    kind: "error",
    message: "The service could not be reached.",
    retryable: true,
  });
  assert.deepEqual(fromApiResult({ ok: false, status: 429, message: "x" }), {
    kind: "error",
    message: "x",
    retryable: true,
  });
  assert.deepEqual(fromApiResult({ ok: false, status: 400, message: "x" }), {
    kind: "error",
    message: "x",
    retryable: false,
  });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(fromApiResult({ ok: false, status: 401, message: "x" }, controller.signal), {
    kind: "cancelled",
  });
});

test("microsecond strings are bounded to the non-negative int64 range", () => {
  assert.equal(MIN_MICROSECONDS, 0n);
  assert.equal(MAX_MICROSECONDS, 9223372036854775807n);
  const accepted = [
    "0",
    "1",
    "1500000",
    "9223372036854775806",
    "9223372036854775807",
    "999999999999999999",
  ];
  for (const value of accepted) assert.equal(isMicrosecondString(value), true, value);
  const rejected: unknown[] = [
    "9223372036854775808",
    "9999999999999999999",
    "10000000000000000000",
    "-1",
    "-0",
    "+1",
    "01",
    "00",
    "1.5",
    "1e6",
    " 1",
    "1 ",
    "1\n",
    "",
    "٠",
    1,
    1n,
    null,
    undefined,
  ];
  for (const value of rejected) assert.equal(isMicrosecondString(value), false, String(value));
});
