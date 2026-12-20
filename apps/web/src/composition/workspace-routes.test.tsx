import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import EditorPage from "../app/[locale]/(workspace)/projects/[projectId]/editor/page";
import { renderRouteParameters } from "../app/[locale]/(workspace)/projects/[projectId]/renders/route-parameters";
import ProjectLayout from "../app/[locale]/(workspace)/projects/[projectId]/layout";
import { DemoLinkProvider } from "../presentation/editor/demo-link";
import { ManualEditor } from "../presentation/manual-editor";
import { ProtectedSession } from "../presentation/session-view";
import { DEMO_MODE_ENV } from "./workspace-mode";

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
    await assertNotFound(() => renderRouteParameters(id, {}), `renders ${JSON.stringify(id)}`);
  }
});

type Element = { type: unknown; props: Record<string, unknown> & { children: Element } };

test("live project routes keep rendering for UUIDv7 identifiers", async () => {
  for (const id of [PROJECT, PROJECT.toUpperCase()]) {
    assert.equal(await layout(id), "project content");
    const page = (await editor(id, { media: "m", timeline: "t" })) as Element;
    // The full-screen editor keeps the protected-session boundary (no app navigation shell).
    assert.equal(page.type, ProtectedSession);
    const links = page.props.children;
    assert.equal(links.type, DemoLinkProvider);
    assert.equal(links.props.href, null, "no demo link while the demo is disabled");
    assert.equal(links.props.children.type, ManualEditor);
    assert.deepEqual(links.props.children.props, {
      projectId: id,
      mediaId: "m",
      initialTimelineId: "t",
    });
  }
  const bare = (await editor(PROJECT)) as Element;
  assert.equal(bare.type, ProtectedSession);
  assert.deepEqual(bare.props.children.props.children.props, { projectId: PROJECT });
});

test("the live editor offers the demo link only when the server enabled the demo", async () => {
  const previous = process.env[DEMO_MODE_ENV];
  try {
    for (const [value, href] of [
      ["enabled", "/demo"],
      ["true", null],
      ["ENABLED", null],
      ["", null],
    ] as const) {
      process.env[DEMO_MODE_ENV] = value;
      const page = (await editor(PROJECT)) as Element;
      assert.equal(page.props.children.props.href, href, JSON.stringify(value));
    }
  } finally {
    if (previous === undefined) delete process.env[DEMO_MODE_ENV];
    else process.env[DEMO_MODE_ENV] = previous;
  }
});

test("live renders validates deep-link identities and forwards a valid job and timeline", async () => {
  const job = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e50";
  const timeline = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e51";
  await assertNotFound(
    () => renderRouteParameters(PROJECT, { job: "demo_job_1" }),
    "live render job",
  );
  await assertNotFound(
    () => renderRouteParameters(PROJECT, { timeline: "demo_timeline_1" }),
    "live render timeline",
  );
  await assertNotFound(() => renderRouteParameters(PROJECT, { job: [job, job] }), "duplicate job");
  assert.deepEqual(renderRouteParameters(PROJECT, {}), { projectId: PROJECT });
  assert.deepEqual(renderRouteParameters(PROJECT, { job, timeline }), {
    projectId: PROJECT,
    renderJobId: job,
    renderTimelineId: timeline,
  });
});
