import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { browserMediaLibraryApi } from "../presentation/media-library-api";
import { sessionClient } from "../presentation/session-client";
import { holdsRange, readSpeechSlice, speechSamples } from "../speech-slice";
import { speechFile, speechResponse } from "../speech-slice-test-fixture";
import { proxySpeech } from "./speech-proxy";

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const MEDIA = "018f6b6e-7c3a-7000-8000-000000000002";
const RANGE = { startUs: "301500000", endUs: "303000000" };
const prior = process.env.API_BASE_URL;
beforeEach(() => {
  process.env.API_BASE_URL = "http://api.test";
});
afterEach(() => {
  if (prior === undefined) delete process.env.API_BASE_URL;
  else process.env.API_BASE_URL = prior;
});
const request = (query = `?${new URLSearchParams(RANGE)}`) =>
  new Request(`http://web.test/speech${query}`, {
    headers: { cookie: "session=test", authorization: "drop me", range: "bytes=0-1" },
  });
const noFetch = async () => {
  throw new Error("Must not fetch");
};
const sized = (body: Buffer<ArrayBuffer>, length = body.length) =>
  speechResponse(body, { "content-length": String(length) });

test("the speech proxy asks for the one range with the session, and passes the file on", async () => {
  const file = speechFile(RANGE);
  const response = await proxySpeech(
    request(`?${new URLSearchParams({ ...RANGE, key: "projects/other/asr.wav" })}`),
    PROJECT.toUpperCase(),
    MEDIA,
    async (url, init) => {
      assert.equal(
        String(url),
        `http://api.test/projects/${PROJECT}/media/${MEDIA}/speech?startUs=301500000&endUs=303000000`,
      );
      const headers = new Headers(init?.headers);
      assert.deepEqual(
        [headers.get("cookie"), headers.get("authorization"), headers.get("range")],
        ["session=test", null, null],
      );
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      return sized(file);
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/wav");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-length"), "48044");
  assert.ok(file.equals(Buffer.from(await response.arrayBuffer())));
});

test("bad identities and ranges stop before a request is made", async () => {
  const query = `?${new URLSearchParams(RANGE)}`;
  for (const [project, media, search, status] of [
    ["not-a-project", MEDIA, query, 400],
    [PROJECT, "..", query, 400],
    ["demo_project", MEDIA, query, 404],
    [PROJECT, "Demo_media", query, 404],
    [PROJECT, MEDIA, "", 400],
    [PROJECT, MEDIA, "?startUs=0", 400],
    [PROJECT, MEDIA, "?startUs=5&endUs=5", 400],
    [PROJECT, MEDIA, "?startUs=1&endUs=62", 400],
    [PROJECT, MEDIA, "?startUs=-1&endUs=1000", 400],
    [PROJECT, MEDIA, "?startUs=0&endUs=01000", 400],
    [PROJECT, MEDIA, "?startUs=0&endUs=300000001", 400],
    [PROJECT, MEDIA, "?startUs=0&endUs=9999999999999", 400],
  ] as const) {
    const response = await proxySpeech(request(search), project, media, noFetch);
    assert.equal(response.status, status, `${project} ${media} ${search}`);
    assert.equal(((await response.json()) as { ok: boolean }).ok, false);
  }
});

test("a failure is a code without the upstream text, and a wrong file is not passed on", async () => {
  const file = speechFile(RANGE);
  for (const [upstream, status, code] of [
    [() => Response.json({ message: "private" }, { status: 401 }), 401, "PROJECT_SIGN_IN_REQUIRED"],
    [() => Response.json({ message: "private" }, { status: 404 }), 404, "PROJECT_NOT_FOUND"],
    [
      () => Response.json({ message: "private" }, { status: 502 }),
      502,
      "OBJECT_STORAGE_UNAVAILABLE",
    ],
    [() => Response.json({ message: "private" }, { status: 400 }), 400, "PROJECT_REQUEST_FAILED"],
    [() => Response.json({ message: "private" }, { status: 429 }), 429, "SPEECH_LIMITED"],
    [
      () => Response.json({ message: "private" }, { status: 500 }),
      500,
      "PROJECT_SERVICE_UNAVAILABLE",
    ],
    [() => sized(file, 5_000_000), 502, "PROJECT_SERVICE_UNAVAILABLE"],
    [() => speechResponse(file), 502, "PROJECT_SERVICE_UNAVAILABLE"],
    [() => Response.json({ ok: true }), 502, "PROJECT_SERVICE_UNAVAILABLE"],
    [
      () => {
        throw new Error("private");
      },
      502,
      "PROJECT_SERVICE_UNREACHABLE",
    ],
  ] as [() => Response, number, string][]) {
    const response = await proxySpeech(request(), PROJECT, MEDIA, async () => upstream());
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const text = await response.text();
    assert.equal((JSON.parse(text) as { code: string }).code, code);
    assert.doesNotMatch(text, /private/);
  }
});

test("a limit passes on with the seconds to wait, and nothing else in that header", async () => {
  for (const [sent, passed] of [
    ["42", "42"],
    ["Wed, 21 Oct 2026 07:28:00 GMT", null],
    ["0", null],
  ] as const) {
    const response = await proxySpeech(request(), PROJECT, MEDIA, async () =>
      Response.json({}, { status: 429, headers: { "retry-after": sent } }),
    );
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), passed);
    assert.equal(((await response.json()) as { code: string }).code, "SPEECH_LIMITED");
  }
});

test("only the exact file of the range becomes sound", async () => {
  assert.deepEqual(speechSamples(RANGE), { first: 4_824_000, samples: 24_000 });
  assert.deepEqual(speechSamples({ startUs: "1033367", endUs: "2002001" }), {
    first: 16_534,
    samples: 15_499,
  });
  const slice = await readSpeechSlice(speechResponse(speechFile(RANGE)), RANGE);
  assert.deepEqual([slice?.firstSample, slice?.samples], [4_824_000, 24_000]);
  assert.equal(slice?.wav.type, "audio/wav");
  assert.equal(slice?.wav.size, 48_044);
  // The end of a source that is not a whole number of samples long.
  const rounded = await readSpeechSlice(speechResponse(speechFile(RANGE, 1)), RANGE);
  assert.equal(rounded?.samples, 23_999);
  assert.equal(holdsRange(44, 1), false);

  const changed = (at: number, value: number) => {
    const file = speechFile(RANGE);
    file[at] = value;
    return speechResponse(file);
  };
  for (const [name, response] of [
    ["two samples missing", speechResponse(speechFile(RANGE, 2))],
    ["half a sample missing", speechResponse(speechFile(RANGE).subarray(0, -1))],
    ["more than the range", speechResponse(Buffer.concat([speechFile(RANGE), Buffer.alloc(2)]))],
    ["empty", speechResponse(new Uint8Array())],
    ["a part", speechResponse(speechFile(RANGE), {}, 206)],
    ["another type", speechResponse(speechFile(RANGE), { "content-type": "text/html" })],
    ["not a WAV file", changed(0, 0)],
    ["float", changed(20, 3)],
    ["stereo", changed(22, 2)],
    ["another rate", changed(25, 0)],
    ["another length", changed(40, 1)],
  ] as const)
    assert.equal(await readSpeechSlice(response, RANGE), null, name);
});

test("an answer that is too long is cut off instead of kept", async () => {
  let sent = 0,
    cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 16_384;
      controller.enqueue(new Uint8Array(16_384));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await readSpeechSlice(speechResponse(endless), RANGE), null);
  assert.equal(cancelled, true);
  assert.ok(sent < 200_000, String(sent));
});

test("the browser asks its own server for the range, and reports a refusal", async (t) => {
  const answers = [
    speechResponse(speechFile(RANGE)),
    speechResponse(speechFile(RANGE, 5)),
    Response.json({ ok: false, status: 404, code: "PROJECT_NOT_FOUND" }, { status: 404 }),
  ];
  const urls: string[] = [];
  t.mock.method(sessionClient, "authenticatedFetch", async (url: string, init?: RequestInit) => {
    urls.push(url);
    init?.signal?.throwIfAborted();
    return answers.shift()!;
  });
  const get = (signal?: AbortSignal) =>
    browserMediaLibraryApi.getSpeechSlice(PROJECT, MEDIA, RANGE, signal ? { signal } : {});
  const good = await get(new AbortController().signal);
  assert.equal(good.ok && good.data.samples, 24_000);
  assert.deepEqual(urls, [
    `/api/projects/${PROJECT}/media/${MEDIA}/speech?startUs=301500000&endUs=303000000`,
  ]);
  assert.deepEqual(await get(), {
    ok: false,
    status: 502,
    message: "The request was not completed.",
  });
  assert.deepEqual(await get(), { ok: false, status: 404, message: "PROJECT_NOT_FOUND" });
  assert.equal((await get(AbortSignal.abort())).ok, false);
});
