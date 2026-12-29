import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  FontApi,
  FontFailureCode,
  FontRecord,
  FontRejectionCode,
  FontSelection,
  SelectedFont,
} from "../../contracts/fonts-port";
import type { ProjectApi, ProjectRecord } from "../../project-contract";
import type { Language } from "../preferences";
import { PreferencesProvider } from "../preferences-provider";
import { fontCopy } from "./copy";
import { FontProjects } from "./font-projects";
import { ProjectFonts } from "./project-fonts";

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const UPLOADED = "018f6b6e-7c3a-7000-8000-000000000002";

const font = (overrides: Partial<FontRecord> = {}): FontRecord => ({
  id: "cairo",
  source: "default",
  family: "Cairo",
  weights: [200, 400, 1000],
  styles: ["normal"],
  scripts: ["Latn", "Arab"],
  supportsArabic: true,
  variable: true,
  licenseDescription: "Open licence text",
  licenseUrl: "https://licence.test/ofl",
  tags: ["modern"],
  format: "ttf",
  byteSize: 100,
  sha256: "a".repeat(64),
  displayFilename: null,
  arabicFallback: true,
  ...overrides,
});
const uploaded = font({
  id: UPLOADED,
  source: "project",
  family: "Brand Sans",
  weights: [700],
  scripts: ["Latn"],
  supportsArabic: false,
  variable: false,
  licenseDescription: null,
  licenseUrl: null,
  tags: [],
  sha256: "b".repeat(64),
  displayFilename: "brand-bold.ttf",
  arabicFallback: false,
});

const failed = (code: FontFailureCode, retryAfterSeconds?: number) => ({
  ok: false as const,
  status: 400,
  code,
  ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
});

function fakeApi(overrides: Partial<FontApi> = {}, selection: FontSelection = null): FontApi {
  return {
    list: async () => ({ ok: true, data: [font(), uploaded] }),
    file: async (_project, id) => ({
      ok: true,
      data: {
        url: `https://storage.test/${id}?signature=x`,
        expiresInSeconds: 60,
        mimeType: "font/ttf",
        sha256: "a".repeat(64),
      },
    }),
    beginUpload: async () => ({
      ok: true,
      data: {
        uploadUrl: "https://storage.test/put",
        requiredHeaders: { "if-none-match": "*" },
        expiresInSeconds: 60,
      } as never,
    }),
    completeUpload: async () => ({ ok: true, data: uploaded }),
    selection: async () => ({ ok: true, data: selection }),
    saveSelection: async (_project, fonts) => ({ ok: true, data: fonts }),
    ...overrides,
  };
}

interface Face {
  family: string;
  source: string;
  descriptors: FontFaceDescriptors;
}
let faces: Set<Face>;
let failFace: boolean;
beforeEach(() => {
  faces = new Set();
  failFace = false;
  Object.defineProperty(document, "fonts", { value: faces, configurable: true });
  Object.defineProperty(globalThis, "FontFace", {
    configurable: true,
    value: class implements Face {
      constructor(
        readonly family: string,
        readonly source: string,
        readonly descriptors: FontFaceDescriptors,
      ) {}
      async load() {
        if (failFace) throw new Error("blocked");
        return this;
      }
    },
  });
});
afterEach(cleanup);

function show(
  api: FontApi,
  {
    role = "editor",
    language = "en",
    putObject = async () => ({ ok: true, status: 200 }),
  }: {
    role?: ProjectRecord["role"];
    language?: Language;
    putObject?: Parameters<typeof ProjectFonts>[0]["putObject"];
  } = {},
) {
  return render(
    <PreferencesProvider language={language}>
      <ProjectFonts
        project={{ id: PROJECT, role }}
        api={api}
        hashFile={async () => "c".repeat(64)}
        putObject={putObject}
      />
    </PreferencesProvider>,
  );
}

const file = (name: string, content = "font data", type = "") =>
  new File([content], name, { type });
async function choose(language: Language, ...files: File[]) {
  const input = await screen.findByLabelText(fontCopy(language).choose);
  fireEvent.change(input, { target: { files } });
  return input as HTMLInputElement;
}
const box = (name: RegExp | string, scope = screen as Pick<typeof screen, "getByRole">) =>
  scope.getByRole("checkbox", { name }) as HTMLInputElement;
const card = (family: string) =>
  within(screen.getByRole("heading", { level: 4, name: family }).closest("li")!);

test("an upload is stored, checked and added to the list", async () => {
  const calls: unknown[] = [];
  const api = fakeApi({
    list: async () => ({ ok: true, data: [font()] }),
    beginUpload: async (project, declared) => {
      calls.push(["begin", project, declared]);
      return fakeApi().beginUpload(project, declared);
    },
    completeUpload: async (project, declared) => {
      calls.push(["complete", project, declared]);
      return { ok: true, data: uploaded };
    },
  });
  show(api, {
    putObject: async ({ url, headers }) => {
      calls.push(["put", url, headers]);
      return { ok: true, status: 200 };
    },
  });
  await screen.findByText(fontCopy("en").noProjectFonts);
  const input = await choose("en", file("brand-bold.ttf"));
  assert.equal(input.accept, ".ttf,.otf,font/ttf,font/otf");
  await screen.findByText(fontCopy("en").added);
  const declared = {
    filename: "brand-bold.ttf",
    mimeType: "font/ttf",
    byteSize: 9,
    sha256: "c".repeat(64),
  };
  assert.deepEqual(calls, [
    ["begin", PROJECT, declared],
    ["put", "https://storage.test/put", { "if-none-match": "*" }],
    ["complete", PROJECT, declared],
  ]);
  assert.ok(card("Brand Sans").getByText("brand-bold.ttf"));
  assert.equal(screen.queryByText(fontCopy("en").noProjectFonts), null);
});

const REFUSALS: readonly FontRejectionCode[] = [
  "empty_font",
  "file_size_limit_exceeded",
  "unsupported_format",
  "compressed_font_unsupported",
  "format_mismatch",
  "malformed_font",
  "checksum_mismatch",
  "table_limit_exceeded",
  "missing_table",
  "variable_font_unsupported",
  "resource_limit_exceeded",
  "unusable_metadata",
];
for (const language of ["en", "ar"] as const) {
  test(`every refusal of the API is explained in ${language}, without a retry`, async () => {
    for (const code of REFUSALS) {
      show(fakeApi({ completeUpload: async () => failed(code) }), { language });
      await choose(language, file("a.otf"));
      await screen.findByText(fontCopy(language).failures[code]);
      assert.equal(
        screen.queryByRole("button", { name: /a\.otf/ }),
        null,
        `${code} cannot succeed later`,
      );
      cleanup();
    }
  });
}

test("a WOFF or WOFF2 file is declared as it is, and the API answers with the reason", async () => {
  const declared: string[] = [];
  const api = fakeApi({
    beginUpload: async (_project, { mimeType }) => {
      declared.push(mimeType);
      return failed("compressed_font_unsupported");
    },
  });
  show(api);
  await choose("en", file("a.woff"), file("b.WOFF2"));
  await waitFor(() =>
    assert.equal(
      screen.getAllByText(fontCopy("en").failures.compressed_font_unsupported).length,
      2,
    ),
  );
  assert.deepEqual(declared, ["font/woff", "font/woff2"]);
});

test("an empty file and a file that is no font are refused before any request", async () => {
  const api = fakeApi({
    beginUpload: async () => assert.fail("no request"),
  });
  show(api);
  await choose("en", file("empty.ttf", ""), file("notes.txt"));
  await screen.findByText(fontCopy("en").failures.empty_font);
  await screen.findByText(fontCopy("en").failures.unsupported_format);
});

test("a busy check says how long to wait, and the same file can be sent again", async () => {
  let attempts = 0;
  const api = fakeApi({
    completeUpload: async () => {
      attempts += 1;
      return attempts === 1 ? failed("busy", 5) : { ok: true, data: uploaded };
    },
  });
  // The second PUT finds the file that the first one stored.
  show(api, {
    putObject: async () =>
      attempts === 0 ? { ok: true, status: 200 } : { ok: false, status: 412 },
  });
  const input = await choose("en", file("a.ttf"));
  await screen.findByText(/The font check is busy.*Try again after 5 s\./);
  fireEvent.click(screen.getByRole("button", { name: /a\.ttf/ }));
  assert.ok(document.activeElement === input, "the keyboard position stays in the upload section");
  await screen.findByText(fontCopy("en").added);
  assert.equal(attempts, 2);
});

test("a preview uses the real file from the signed URL, with sample text for its scripts", async () => {
  const view = show(fakeApi());
  const arabic = await waitFor(() =>
    card("Cairo").getByText((_text, element) => element?.matches('p[lang="ar"]') ?? false),
  );
  assert.equal(arabic.getAttribute("dir"), "rtl");
  assert.match(arabic.style.fontFamily, new RegExp(`font-preview-${"a".repeat(64)}`));
  await waitFor(() => assert.equal(faces.size, 2));
  const [cairo, brand] = [...faces].sort((a, b) => a.family.localeCompare(b.family));
  assert.equal(cairo?.source, 'url("https://storage.test/cairo?signature=x")');
  assert.deepEqual(cairo?.descriptors, { weight: "200 1000", style: "normal" });
  assert.equal(brand?.source, `url("https://storage.test/${UPLOADED}?signature=x")`);
  assert.deepEqual(brand?.descriptors, { weight: "700", style: "normal" });
  // No Arabic sample in a font without Arabic: it would show another font.
  assert.ok(card("Brand Sans").getByText(fontCopy("en").noArabic));
  view.unmount();
  assert.equal(faces.size, 0, "the page keeps no preview font");
});

test("a failed preview shows no sample text and can be loaded again", async () => {
  failFace = true;
  show(fakeApi({ list: async () => ({ ok: true, data: [font()] }) }));
  await screen.findByText(fontCopy("en").previewFailed);
  assert.equal(screen.queryByText(/quick brown fox/), null);
  failFace = false;
  fireEvent.click(screen.getByRole("button", { name: /Load the preview of .*Cairo/ }));
  await screen.findByText(/quick brown fox/);
});

for (const language of ["en", "ar"] as const) {
  test(`the keyboard position survives a preview retry in ${language}`, async () => {
    const copy = fontCopy(language);
    const retries: ((loaded: boolean) => void)[] = [];
    let first = true;
    const api = fakeApi({
      list: async () => ({ ok: true, data: [font()] }),
      file: async (...request) => {
        if (first) {
          first = false;
          return failed("unavailable");
        }
        const loaded = await new Promise<boolean>((resolve) => retries.push(resolve));
        return loaded ? fakeApi().file(...request) : failed("unavailable");
      },
    });
    show(api, { language });
    await screen.findByText(copy.previewFailed);
    const preview = screen.getByRole("group", { name: /^(Preview of|معاينة) .*Cairo/ });
    const retry = within(preview).getByRole("button");
    retry.focus();

    // Still loading: the same button is there, busy, and a second press sends nothing.
    fireEvent.click(retry);
    await waitFor(() => assert.equal(retries.length, 1));
    assert.ok(within(preview).getByText(copy.previewLoading));
    assert.equal(screen.queryByText(copy.previewFailed), null);
    assert.ok(document.activeElement === retry, "focus stays while the preview loads");
    assert.equal(retry.getAttribute("aria-disabled"), "true");
    assert.equal(retry.getAttribute("aria-busy"), "true");
    fireEvent.click(retry);
    await act(async () => {});
    assert.equal(retries.length, 1);

    // Failed again: the focus is on a button that works.
    await act(async () => retries[0]?.(false));
    await screen.findByText(copy.previewFailed);
    assert.ok(document.activeElement === retry, "focus stays after a failure");
    assert.equal(retry.getAttribute("aria-disabled"), null);
    assert.equal(retry.getAttribute("aria-busy"), null);

    // Loaded: the button goes, and the preview takes the focus.
    fireEvent.click(retry);
    await waitFor(() => assert.equal(retries.length, 2));
    await act(async () => retries[1]?.(true));
    await within(preview).findByText(/quick brown fox/);
    assert.equal(within(preview).queryByRole("button"), null);
    assert.ok(document.activeElement === preview, "focus moves to the preview");
  });
}

test("a preview takes no focus from a person who moved on", async () => {
  let finish = () => {};
  let attempts = 0;
  const api = fakeApi({
    list: async () => ({ ok: true, data: [font()] }),
    file: async (...request) => {
      attempts += 1;
      if (attempts === 1) return failed("unavailable");
      await new Promise<void>((resolve) => (finish = resolve));
      return fakeApi().file(...request);
    },
  });
  show(api);
  const retry = await screen.findByRole("button", { name: /Load the preview of .*Cairo/ });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => assert.equal(attempts, 2));
  const elsewhere = box(fontCopy("en").allFonts);
  elsewhere.focus();
  await act(async () => finish());
  await screen.findByText(/quick brown fox/);
  assert.ok(document.activeElement === elsewhere);
});

test("an Editor chooses fonts and hints; only a confirmed save is called saved", async () => {
  const sent: (readonly SelectedFont[])[] = [];
  let answer: FontFailureCode | null = "unavailable";
  const api = fakeApi({
    saveSelection: async (_project, fonts) => {
      sent.push(fonts);
      return answer ? failed(answer) : { ok: true, data: fonts };
    },
  });
  show(api);
  const copy = fontCopy("en");
  await screen.findByText(copy.neverSaved);
  const save = screen.getByRole("button", { name: copy.save });
  assert.equal(save.getAttribute("aria-disabled"), "true");
  fireEvent.click(save);
  assert.equal(sent.length, 0, "there is nothing to save");

  assert.equal(box(copy.allFonts).checked, true);
  fireEvent.click(box(/^Let the AI use .*Cairo/));
  assert.equal(screen.queryByText(copy.neverSaved), null);
  assert.equal(box(copy.allFonts).indeterminate, true);
  assert.ok(screen.getByText(copy.allowed("1", "2")));
  fireEvent.click(box("Titles", card("Brand Sans")));
  fireEvent.click(box("Captions", card("Brand Sans")));
  assert.ok(screen.getByText(copy.unsaved));

  const expected = [{ fontId: UPLOADED, roles: ["captions", "titles"] }];
  fireEvent.click(save);
  await screen.findByText(copy.failures.unavailable);
  assert.equal(screen.queryByText(copy.saved), null);
  answer = null;
  fireEvent.click(save);
  await screen.findByText(copy.saved);
  assert.deepEqual(sent, [expected, expected]);
  assert.equal(save.getAttribute("aria-disabled"), "true");
});

for (const language of ["en", "ar"] as const) {
  test(`a tick during a save is called unsaved until it is saved too, in ${language}`, async () => {
    const copy = fontCopy(language);
    const sent: (readonly SelectedFont[])[] = [];
    const answers: ((failure: FontFailureCode | null) => void)[] = [];
    const api = fakeApi(
      {
        saveSelection: async (_project, fonts) => {
          sent.push(fonts);
          const failure = await new Promise<FontFailureCode | null>((resolve) =>
            answers.push(resolve),
          );
          return failure ? failed(failure) : { ok: true, data: fonts };
        },
      },
      [],
    );
    show(api, { language });
    const save = await screen.findByRole("button", { name: copy.save });
    const status = save.parentElement!.querySelector('[role="status"]')!;
    const allow = (family: string) => fireEvent.click(card(family).getAllByRole("checkbox")[0]!);

    allow("Cairo");
    assert.equal(status.textContent, copy.unsaved);
    fireEvent.click(save);
    assert.equal(status.textContent, "");
    allow("Brand Sans");
    assert.equal(status.textContent, "", "the save is still running");
    assert.equal(save.textContent, copy.saving);
    assert.equal(save.getAttribute("aria-disabled"), "true");
    fireEvent.click(save);
    assert.equal(sent.length, 1, "a second save cannot overtake the first one");

    await act(async () => answers[0]?.(null));
    assert.equal(status.textContent, copy.unsaved);
    assert.equal(screen.queryByText(copy.saved), null);
    assert.equal(save.getAttribute("aria-disabled"), null);

    // A failed save leaves the change unsaved, and says both.
    fireEvent.click(save);
    await act(async () => answers[1]?.("unavailable"));
    assert.ok(screen.getByText(copy.failures.unavailable));
    assert.equal(status.textContent, copy.unsaved);

    fireEvent.click(save);
    await act(async () => answers[2]?.(null));
    assert.equal(status.textContent, copy.saved);
    assert.equal(save.getAttribute("aria-disabled"), "true");
    assert.deepEqual(
      sent.map((fonts) => fonts.map(({ fontId }) => fontId)),
      [["cairo"], ["cairo", UPLOADED], ["cairo", UPLOADED]],
    );
  });
}

test("one control allows every font or none, and an empty choice is explained", async () => {
  const sent: (readonly SelectedFont[])[] = [];
  const api = fakeApi(
    {
      saveSelection: async (_project, fonts) => {
        sent.push(fonts);
        return { ok: true, data: fonts };
      },
    },
    [{ fontId: "cairo", roles: ["captions"] }],
  );
  show(api);
  const copy = fontCopy("en");
  const all = (await screen.findByRole("checkbox", { name: copy.allFonts })) as HTMLInputElement;
  assert.equal(all.indeterminate, true);
  fireEvent.click(all);
  assert.equal(box("Captions", card("Cairo")).checked, true, "an earlier hint stays");
  fireEvent.click(all);
  assert.ok(screen.getByText(copy.noneAllowed));
  fireEvent.click(screen.getByRole("button", { name: copy.save }));
  await screen.findByText(copy.saved);
  assert.deepEqual(sent, [[]]);
});

test("a font added after a saved choice is not allowed until somebody ticks it", async () => {
  const api = fakeApi({ list: async () => ({ ok: true, data: [font()] }) }, [
    { fontId: "cairo", roles: [] },
  ]);
  show(api);
  await choose("en", file("a.ttf"));
  await screen.findByText(fontCopy("en").addedOff);
  assert.equal(box(/^Let the AI use .*Brand Sans/).checked, false);
});

test("a Viewer sees the fonts and the choice, and can change nothing", async () => {
  show(fakeApi({}, [{ fontId: "cairo", roles: ["titles"] }]), { role: "viewer" });
  const copy = fontCopy("en");
  await screen.findByRole("heading", { name: "Cairo" });
  assert.ok(screen.getByText(copy.viewerIntro));
  assert.ok(card("Cairo").getByText(copy.isAllowed));
  assert.ok(card("Cairo").getByText("Titles"));
  assert.ok(card("Brand Sans").getByText(copy.notAllowed));
  assert.equal(screen.queryAllByRole("checkbox").length, 0);
  assert.equal(screen.queryByLabelText(copy.choose), null);
  assert.equal(screen.queryByRole("button", { name: copy.save }), null);
});

test("a list that does not load can be loaded again", async () => {
  let attempts = 0;
  const api = fakeApi({
    selection: async () => (++attempts === 1 ? failed("unavailable") : { ok: true, data: null }),
  });
  show(api);
  assert.ok(screen.getByText(fontCopy("en").loading));
  await screen.findByText(fontCopy("en").loadFailed);
  assert.equal(screen.queryAllByRole("checkbox").length, 0, "an unknown choice is not shown");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: "Cairo" });
});

test("the licence is shown as unchecked text with a safe link", async () => {
  show(fakeApi());
  await screen.findByRole("heading", { name: "Cairo" });
  const link = card("Cairo").getByRole("link", { name: fontCopy("en").licenceLink, hidden: true });
  assert.equal(link.getAttribute("href"), "https://licence.test/ofl");
  assert.match(link.getAttribute("rel") ?? "", /noopener noreferrer/);
  assert.ok(card("Cairo").getByText("Open licence text"));
  assert.ok(card("Brand Sans").getByText(fontCopy("en").noLicence));
});

test("the Fonts area lists the projects, or helps to create the first one", async () => {
  const projects = (names: string[]): Pick<ProjectApi, "listProjects"> => ({
    listProjects: async () => ({
      ok: true,
      data: names.map((name) => ({
        id: PROJECT,
        name,
        role: "owner",
        createdAt: "1700000000000",
        updatedAt: "1700000000000",
      })),
    }),
  });
  render(<FontProjects api={projects(["Launch"])} />);
  const link = await screen.findByRole("link", { name: "Launch" });
  assert.equal(link.getAttribute("href"), `/projects/${PROJECT}/fonts`);
  cleanup();
  render(<FontProjects api={projects([])} />);
  await screen.findByText(fontCopy("en").noProjects);
});
