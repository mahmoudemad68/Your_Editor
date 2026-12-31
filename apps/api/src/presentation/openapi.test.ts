import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { musicMoods, platformPresets } from "@editagent/schemas";
import { test } from "node:test";
import { type OpenAPIObject } from "@nestjs/swagger";

test("the build writes an OpenAPI document for the Project routes", () => {
  const file = path.resolve(__dirname, "../openapi.json");
  const document = JSON.parse(readFileSync(file, "utf8")) as OpenAPIObject;
  assert.equal(document.info.title, "EditAgent API");
  const collection = document.paths["/projects"];
  const item = document.paths["/projects/{projectId}"];
  for (const status of ["201", "400", "401", "409"]) {
    assert.ok(collection?.post?.responses?.[status], `POST /projects ${status}`);
  }
  assert.ok(collection?.get?.responses?.["200"]);
  for (const status of ["200", "400", "401", "403", "404", "409"]) {
    assert.ok(item?.patch?.responses?.[status], `PATCH /projects/{projectId} ${status}`);
  }
  for (const status of ["204", "400", "401", "403", "404", "409"]) {
    assert.ok(item?.delete?.responses?.[status], `DELETE /projects/{projectId} ${status}`);
  }
  const uploads = document.paths["/projects/{projectId}/uploads"];
  const complete = document.paths["/projects/{projectId}/uploads/complete"];
  for (const status of ["201", "400", "401", "403", "404"]) {
    assert.ok(uploads?.post?.responses?.[status], `POST /projects/{projectId}/uploads ${status}`);
  }
  assert.equal(uploads?.post?.responses?.["502"], undefined);
  for (const status of ["201", "400", "401", "403", "404", "409", "502"]) {
    assert.ok(
      complete?.post?.responses?.[status],
      `POST /projects/{projectId}/uploads/complete ${status}`,
    );
  }
  const media = document.paths["/projects/{projectId}/media/{mediaAssetId}"];
  for (const status of ["200", "400", "401", "404"]) {
    assert.ok(media?.get?.responses?.[status], `GET media details ${status}`);
  }
  assert.equal(media?.get?.responses?.["403"], undefined);
  const mediaSchema = document.components?.schemas?.["MediaDetailsResponseDto"];
  assert.ok(mediaSchema && "properties" in mediaSchema && mediaSchema.properties);
  if (mediaSchema && "properties" in mediaSchema && mediaSchema.properties) {
    assert.ok(mediaSchema.properties["inspectionStatus"]);
    assert.ok(mediaSchema.properties["duration"]);
    assert.ok(mediaSchema.properties["displayWidth"]);
    assert.ok(mediaSchema.properties["displayHeight"]);
    assert.ok(mediaSchema.properties["frameRateNumerator"]);
    assert.ok(mediaSchema.properties["inspectionError"]);
    assert.equal(mediaSchema.properties["storageKey"], undefined);
    assert.equal(mediaSchema.properties["secretAccessKey"], undefined);
    assert.equal(mediaSchema.properties["stderr"], undefined);
  }
  const schemas = Object.values(document.components?.schemas ?? {});
  const projectSchema = schemas.find((schema) => {
    if (schema === undefined || !("properties" in schema) || schema.properties === undefined) {
      return false;
    }
    return "role" in schema.properties && "createdAt" in schema.properties;
  });
  assert.ok(projectSchema);
  if (projectSchema && "properties" in projectSchema && projectSchema.properties) {
    assert.ok(projectSchema.properties["id"]);
    assert.ok(projectSchema.properties["name"]);
    assert.ok(projectSchema.properties["updatedAt"]);
    assert.equal(projectSchema.properties["deleted_at"], undefined);
    assert.equal(projectSchema.properties["revision"], undefined);
    assert.equal(projectSchema.properties["passwordHash"], undefined);
  }
  const me = document.paths["/auth/me"]?.get;
  assert.ok(me?.responses?.["200"]);
  assert.ok(me?.responses?.["401"]);
  const sessionUser = document.components?.schemas?.["SessionUserBody"];
  assert.ok(sessionUser && "properties" in sessionUser);
  if (sessionUser && "properties" in sessionUser)
    assert.deepEqual(Object.keys(sessionUser.properties ?? {}).sort(), ["email", "id"]);
  const register = document.paths["/auth/register"]?.post;
  const login = document.paths["/auth/login"]?.post;
  const refresh = document.paths["/auth/refresh"]?.post;
  const logout = document.paths["/auth/logout"]?.post;
  for (const status of ["201", "400", "401", "409", "429"]) {
    assert.ok(register?.responses?.[status], `POST /auth/register ${status}`);
  }
  for (const status of ["200", "400", "401", "429"]) {
    assert.ok(login?.responses?.[status], `POST /auth/login ${status}`);
  }
  for (const status of ["200", "401", "403"]) {
    assert.ok(refresh?.responses?.[status], `POST /auth/refresh ${status}`);
  }
  for (const status of ["204", "401", "403"]) {
    assert.ok(logout?.responses?.[status], `POST /auth/logout ${status}`);
  }
  const credentials = Object.values(document.components?.schemas ?? {}).find((schema) => {
    if (schema === undefined || !("properties" in schema) || schema.properties === undefined) {
      return false;
    }
    return "email" in schema.properties && "password" in schema.properties;
  });
  assert.ok(credentials, "credentials schema");
  if (credentials && "properties" in credentials && credentials.properties) {
    assert.equal(credentials.properties["email"] === undefined, false);
    assert.equal(credentials.properties["password"] === undefined, false);
  }
});

test("every operation with a request body documents the shared 413", () => {
  const file = path.resolve(__dirname, "../openapi.json");
  const document = JSON.parse(readFileSync(file, "utf8")) as OpenAPIObject;
  let withBody = 0;
  for (const [route, item] of Object.entries(document.paths)) {
    for (const method of ["get", "post", "put", "patch", "delete"] as const) {
      const operation = item[method];
      if (operation === undefined) continue;
      const documented = operation.responses["413"] !== undefined;
      assert.equal(documented, operation.requestBody !== undefined, `${method} ${route}`);
      if (documented) withBody += 1;
    }
  }
  assert.ok(withBody > 0);
  assert.ok(document.paths["/projects/{projectId}/agent-runs"]?.post?.responses["413"]);
});

test("a run admission documents the platform, the length, the music and the B-roll", () => {
  const file = path.resolve(__dirname, "../openapi.json");
  const document = JSON.parse(readFileSync(file, "utf8")) as OpenAPIObject;
  const schema = document.components?.schemas?.["StartAgentRunDto"];
  assert.ok(schema && "properties" in schema && schema.properties);
  // Additive: a client that knows neither field sends the same request as before.
  assert.deepEqual(schema.required, ["idempotencyKey"]);
  const { targetPlatform, targetDurationUs, targetMusicMood, targetBroll } = schema.properties;
  assert.ok(targetBroll && "type" in targetBroll);
  assert.equal(targetBroll.type, "boolean");
  assert.ok(targetMusicMood && "enum" in targetMusicMood);
  assert.deepEqual(targetMusicMood.enum, [...musicMoods]);
  assert.ok(targetPlatform && "enum" in targetPlatform);
  assert.deepEqual(
    targetPlatform.enum,
    platformPresets.map((p) => p.id),
  );
  assert.ok(targetDurationUs && "pattern" in targetDurationUs);
  const pattern = new RegExp(targetDurationUs.pattern!);
  assert.deepEqual(
    ["45000000", "61000000", "45", "0", "045000000", "45500000", "-45000000"].map((v) =>
      pattern.test(v),
    ),
    [true, true, false, false, false, false, false],
  );
});
