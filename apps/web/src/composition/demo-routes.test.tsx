import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { render, within } from "@testing-library/react";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { test } from "node:test";
import DemoLayout from "../app/[locale]/(demo)/layout";
import DemoPage from "../app/[locale]/(demo)/demo/page";
import DemoComponentsPage from "../app/[locale]/(demo)/demo/components/page";
import { GET as galleryFont } from "../app/(demo)/demo/components/fonts/[fontId]/route";
import DemoEditorPage from "../app/[locale]/(demo)/demo/projects/[demoId]/editor/page";
import DemoRendersPage from "../app/[locale]/(demo)/demo/projects/[demoId]/renders/page";
import { GET as sampleExport } from "../app/(demo)/demo/projects/[demoId]/renders/sample/[file]/route";
import DemoProjectLayout from "../app/[locale]/(demo)/demo/projects/[demoId]/layout";
import DemoProjectGuardDefault from "../app/[locale]/(demo)/demo/projects/[demoId]/@guard/default";
import DemoRendersGuard from "../app/[locale]/(demo)/demo/projects/[demoId]/@guard/renders/page";
import previewFonts from "../presentation/motion-graphics/preview-fonts.json";
import { DEMO_MODE_ENV } from "./workspace-mode";

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";

function withDemoMode(value: string | undefined, run: () => Promise<void>) {
  return async () => {
    const previous = process.env[DEMO_MODE_ENV];
    if (value === undefined) delete process.env[DEMO_MODE_ENV];
    else process.env[DEMO_MODE_ENV] = value;
    try {
      await run();
    } finally {
      if (previous === undefined) delete process.env[DEMO_MODE_ENV];
      else process.env[DEMO_MODE_ENV] = previous;
    }
  };
}

async function assertNotFound(render: () => unknown) {
  await assert.rejects(
    async () => {
      await render();
    },
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { digest?: unknown }).digest === NOT_FOUND_DIGEST,
  );
}

const editor = (demoId: string) => DemoEditorPage({ params: Promise.resolve({ demoId }) });
const renders = (demoId: string, job?: string) =>
  DemoRendersPage({
    params: Promise.resolve({ demoId }),
    searchParams: Promise.resolve(job ? { job } : {}),
  });
const sample = (demoId: string, file: string) =>
  sampleExport(new Request("http://localhost/demo"), { params: Promise.resolve({ demoId, file }) });
const font = (fontId: string) =>
  galleryFont(new Request("http://localhost/demo"), { params: Promise.resolve({ fontId }) });
const projectLayout = (demoId: string) =>
  DemoProjectLayout({ children: null, guard: null, params: Promise.resolve({ demoId }) });
// The guard slot renders outside the client workspace boundary, so its 404 is a real HTTP 404.
const rendersGuard = (job?: string | string[]) =>
  DemoRendersGuard({ searchParams: Promise.resolve(job === undefined ? {} : { job }) });

for (const value of [undefined, "", "true", "ENABLED", "enabled "]) {
  test(
    `every demo route is a 404 when EDITAGENT_DEMO_MODE is ${JSON.stringify(value ?? null)}`,
    withDemoMode(value, async () => {
      await assertNotFound(() => DemoLayout({ children: null }));
      await assertNotFound(() => DemoPage());
      await assertNotFound(() => projectLayout("demo_project_podcast_en"));
      await assertNotFound(() => editor("demo_project_podcast_en"));
      await assertNotFound(() => renders("demo_project_podcast_en"));
      assert.equal((await sample("demo_project_podcast_en", "captioned")).status, 404);
      assert.equal((await font("cairo")).status, 404);
    }),
  );
}

test(
  "enabled demo routes render; unknown or live identities are still a 404",
  withDemoMode("enabled", async () => {
    assert.ok(DemoLayout({ children: null }));
    assert.ok(DemoPage());
    assert.ok(await editor("demo_project_podcast_en"));
    const layout = await projectLayout("demo_project_podcast_en");
    const [guard, boundary] = layout.props.children;
    assert.equal(guard, null);
    assert.equal(boundary.props.children, null);
    assert.equal(DemoProjectGuardDefault(), null);
    assert.equal(await rendersGuard(), null);
    assert.equal(await rendersGuard("demo_job_1"), null);
    for (const job of [
      "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
      ["demo_job_1", "demo_job_2"],
      "../../etc",
      "<script>",
    ]) {
      await assertNotFound(() => rendersGuard(job));
    }
    assert.ok(await renders("demo_project_podcast_en", "demo_job_1"));
    await assertNotFound(() =>
      renders("demo_project_podcast_en", "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f"),
    );
    assert.equal(
      (await sample("demo_project_podcast_en", "srt")).headers.get("content-disposition"),
      'attachment; filename="sample-export.srt"',
    );
    assert.equal((await sample("demo_project_podcast_en", "arbitrary")).status, 404);
    for (const id of ["demo_project_missing", "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f"]) {
      await assertNotFound(() => projectLayout(id));
      await assertNotFound(() => editor(id));
      await assertNotFound(() => renders(id));
      assert.equal((await sample(id, "srt")).status, 404);
    }
  }),
);

test(
  "the Arabic demo skip link precedes the disclosure and its exit link",
  withDemoMode("enabled", async () => {
    const view = render(
      <PreferencesProvider language="ar">
        {DemoLayout({ children: DemoPage() })}
      </PreferencesProvider>,
    );
    try {
      const skip = view.getByRole("link", { name: "انتقل إلى المحتوى الرئيسي" });
      const banner = view.getByRole("banner", { name: "الوضع التجريبي" });
      assert.equal(view.getAllByRole("link")[0], skip);
      assert.equal(skip.getAttribute("href"), "#main-content");
      assert.equal(view.getByRole("main").id, "main-content");
      assert.ok(within(banner).getByText("بيانات تجريبية — عمليات محاكاة"));
    } finally {
      view.unmount();
    }
  }),
);

test(
  "the component gallery gets the default fonts and no other file",
  withDemoMode("enabled", async () => {
    assert.ok(DemoComponentsPage().props.components.length > 0);
    for (const { id } of previewFonts) {
      const response = await font(id);
      assert.equal(response.headers.get("content-type"), "font/ttf");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.ok((await response.arrayBuffer()).byteLength > 100_000, id);
    }
    for (const id of ["", "arial", "../cairo/OFL.txt", "cairo/Cairo.ttf", "__proto__"])
      assert.equal((await font(id)).status, 404, id);
  }),
);
