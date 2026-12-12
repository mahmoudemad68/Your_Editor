import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import AuthError from "../app/[locale]/(auth)/error";
import DemoError from "../app/[locale]/(demo)/error";
import DemoNotFound from "../app/[locale]/(demo)/not-found";
import RootNotFound from "../app/[locale]/not-found";
import { RouteError } from "../presentation/global/route-error";
import { renderToStaticMarkup } from "react-dom/server";
import PublicError from "../app/[locale]/(public)/error";
import WorkspaceError from "../app/[locale]/(workspace)/error";
import WorkspaceNotFound from "../app/[locale]/(workspace)/not-found";

import { LOCALIZED_NOT_FOUND_PATH, PAGE_ROUTE_PATTERNS } from "./page-routing";

test("the proxy route patterns match every public page in the locale route tree", () => {
  const root = resolve("src/app/[locale]");
  const paths = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /^page\.[jt]sx?$/.test(entry.name))
    .map((entry) => relative(root, entry.parentPath).split(sep))
    .filter((parts) => !parts.some((part) => part.startsWith("@")))
    .map((parts) => "/" + parts.filter((part) => !part.startsWith("(")).join("/"));
  assert.deepEqual(
    paths.sort(),
    [...PAGE_ROUTE_PATTERNS, "/[...missing]", LOCALIZED_NOT_FOUND_PATH].sort(),
  );
});

afterEach(cleanup);

const SECRET_MESSAGE = "db password=hunter2 at internal-host:5432";
const SECRET_DIGEST = "tag-7f3a9c";
const SECRET_STACK = "at secretFunction (/srv/app/internal/module.js:12:34)";

function hostileError(): Error & { digest: string } {
  const error = new Error(SECRET_MESSAGE) as Error & { digest: string };
  error.digest = SECRET_DIGEST;
  error.stack = `Error: ${SECRET_MESSAGE}\n    ${SECRET_STACK}`;
  return error;
}

const boundaries = [
  {
    name: "root content",
    Boundary: ({ retry }: { error: Error; retry: () => void }) => <RouteError retry={retry} />,
    home: "/",
    label: "Go to projects",
  },
  { name: "(auth)", Boundary: AuthError, home: "/", label: "Go to projects" },
  { name: "(public)", Boundary: PublicError, home: "/", label: "Go to projects" },
  { name: "(workspace)", Boundary: WorkspaceError, home: "/", label: "Go to projects" },
  { name: "(demo)", Boundary: DemoError, home: "/demo", label: "All demo scenarios" },
];

for (const { name, Boundary, home, label } of boundaries) {
  test(`${name} error boundary shows fixed copy, never the error's message, digest or stack`, () => {
    let retries = 0;
    const { container } = render(<Boundary error={hostileError()} retry={() => retries++} />);
    const text = container.textContent ?? "";
    const html = container.innerHTML;
    for (const secret of [
      SECRET_MESSAGE,
      SECRET_DIGEST,
      SECRET_STACK,
      "hunter2",
      "secretFunction",
    ]) {
      assert.equal(text.includes(secret), false, `text leaks ${secret}`);
      assert.equal(html.includes(secret), false, `markup leaks ${secret}`);
    }
    const heading = screen.getByRole("heading", { level: 1 });
    assert.equal(heading.textContent, "Something went wrong");
    assert.equal(document.activeElement, heading, "focus moves to the heading");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    assert.equal(retries, 1);
    assert.equal(screen.getByRole("link", { name: label }).getAttribute("href"), home);
  });
}

const notFoundPages = [
  { name: "root", Page: RootNotFound, home: "/", label: "Go to projects" },
  { name: "(workspace)", Page: WorkspaceNotFound, home: "/", label: "Go to projects" },
  { name: "(demo)", Page: DemoNotFound, home: "/demo", label: "All demo scenarios" },
];

for (const { name, Page, home, label } of notFoundPages) {
  test(`${name} not-found page is non-disclosing and links to ${home}`, () => {
    const html = renderToStaticMarkup(<Page />);
    assert.match(html, /<h1[^>]*>.*Page unavailable.*<\/h1>/);
    assert.match(html, /Check the address or return to your projects\./);
    assert.match(html, /الصفحة غير متاحة/);
    render(<Page />);
    assert.ok(
      screen.getByRole("heading", { level: 1 }).contains(screen.getByText("Page unavailable")),
    );
    assert.ok(screen.getByText("Check the address or return to your projects."));
    assert.equal(screen.getByText(label).closest("a")?.getAttribute("href"), home);
  });
}
