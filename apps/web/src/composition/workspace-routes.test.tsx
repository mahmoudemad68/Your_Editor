import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import EditorPage from "../app/(workspace)/projects/[projectId]/editor/page";
import ProjectLayout from "../app/(workspace)/projects/[projectId]/layout";
import { ProtectedSession } from "../presentation/session-view";

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";
const PROJECT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";

async function assertNotFound(render: () => unknown, label: string) {
  await assert.rejects(
    async () => {
      await render();
    },
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { digest?: unknown }).digest === NOT_FOUND_DIGEST,
    label,
  );
}

const layout = (projectId: string) =>
  ProjectLayout({ children: "project content", params: Promise.resolve({ projectId }) });
const editor = (projectId: string, query: { media?: string; timeline?: string } = {}) =>
  EditorPage({ params: Promise.resolve({ projectId }), searchParams: Promise.resolve(query) });

const INVALID = [
  "demo_project_podcast_en",
  "Demo_project_podcast_en",
  "demo_project_missing",
  "not-a-uuid",
  "",
  // UUID, but not version 7.
  "018f6b6e-7c3a-4b2c-8d3e-9c0b1a2d3e4f",
  `${PROJECT}x`,
  ` ${PROJECT}`,
  "..",
];

test("live project routes are a 404 for identifiers that are not UUIDv7", async () => {
  for (const id of INVALID) {
    await assertNotFound(() => layout(id), `layout ${JSON.stringify(id)}`);
    await assertNotFound(() => editor(id), `editor ${JSON.stringify(id)}`);
  }
});

test("live project routes keep rendering for UUIDv7 identifiers", async () => {
  for (const id of [PROJECT, PROJECT.toUpperCase()]) {
    assert.equal(await layout(id), "project content");
    const page = (await editor(id, { media: "m", timeline: "t" })) as {
      type: unknown;
      props: { children: { props: Record<string, unknown> } };
    };
    // The full-screen editor keeps the protected-session boundary (no app navigation shell).
    assert.equal(page.type, ProtectedSession);
    assert.deepEqual(page.props.children.props, {
      projectId: id,
      mediaId: "m",
      initialTimelineId: "t",
    });
  }
  const bare = (await editor(PROJECT)) as {
    type: unknown;
    props: { children: { props: Record<string, unknown> } };
  };
  assert.equal(bare.type, ProtectedSession);
  assert.deepEqual(bare.props.children.props, { projectId: PROJECT });
});
