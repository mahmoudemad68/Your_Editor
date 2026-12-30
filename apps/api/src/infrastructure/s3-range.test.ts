/** What a store may answer to a range request, from a server that can answer anything. */
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { test } from "node:test";
import { UploadObjectMismatch } from "../application/upload-errors.js";
import { S3ObjectStorage } from "./s3-object-storage.js";

test("only the asked bytes of an object of the known size are accepted", async () => {
  let answer: (response: ServerResponse) => void = () => undefined,
    asked: string | undefined,
    sent = 0;
  const server = createServer((request, response) => {
    asked = request.headers.range;
    answer(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const storage = new S3ObjectStorage({
    endpoint,
    publicEndpoint: endpoint,
    bucket: "speech",
    accessKeyId: "test",
    secretAccessKey: "test-secret",
    region: "us-east-1",
  });
  const read = (signal = AbortSignal.timeout(10_000)) =>
    storage.readRange({ key: "a.wav", start: 100, end: 104, size: 1000 }, signal);
  const reply =
    (status: number, range: string | null, body: string, length = body.length) =>
    (response: ServerResponse) => {
      response.writeHead(status, {
        "content-length": length,
        ...(range === null ? {} : { "content-range": range }),
      });
      response.end(body);
    };
  try {
    answer = reply(206, "bytes 100-103/1000", "abcd");
    assert.equal(Buffer.from((await read())!).toString(), "abcd");
    assert.equal(asked, "bytes=100-103");

    for (const [name, other] of [
      ["no range", reply(206, null, "abcd")],
      ["another range", reply(206, "bytes 101-104/1000", "abcd")],
      ["a cut range", reply(206, "bytes 100-102/1000", "abc")],
      ["another size", reply(206, "bytes 100-103/999", "abcd")],
      ["fewer bytes", reply(206, "bytes 100-103/1000", "abc")],
      ["more bytes", reply(206, "bytes 100-103/1000", "abcde")],
    ] as const) {
      answer = other;
      await assert.rejects(read(), UploadObjectMismatch, name);
    }

    // The whole object: the connection is dropped instead of read.
    let closed: () => void = () => undefined;
    const dropped = new Promise<void>((done) => (closed = done));
    answer = (response) => {
      response.on("close", closed);
      response.writeHead(200, { "content-length": 500_000_000 });
      const more = () => {
        while (!response.destroyed && sent < 500_000_000) {
          sent += 65_536;
          if (!response.write(Buffer.alloc(65_536))) return void response.once("drain", more);
        }
      };
      more();
    };
    await assert.rejects(read(), UploadObjectMismatch);
    await dropped;
    assert.ok(sent < 50_000_000, `${sent} bytes were sent`);

    answer = (response) => {
      response.writeHead(404, { "content-type": "application/xml" });
      response.end("<Error><Code>NoSuchKey</Code></Error>");
    };
    assert.equal(await read(), null);

    // The body never ends.
    answer = (response) => {
      response.writeHead(206, { "content-length": 4, "content-range": "bytes 100-103/1000" });
      response.write("ab");
    };
    await assert.rejects(read(AbortSignal.timeout(200)));
  } finally {
    storage.close();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});
