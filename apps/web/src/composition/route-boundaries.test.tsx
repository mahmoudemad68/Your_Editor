import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import AuthError from "../app/(auth)/error";
import DemoError from "../app/(demo)/error";
import DemoNotFound from "../app/(demo)/not-found";
import RootNotFound from "../app/not-found";
import PublicError from "../app/(public)/error";
import WorkspaceError from "../app/(workspace)/error";
import WorkspaceNotFound from "../app/(workspace)/not-found";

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
    assert.equal(heading.textContent, "This page could not be shown");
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
    render(<Page />);
    assert.equal(screen.getByRole("heading", { level: 1 }).textContent, "Page not found");
    assert.ok(screen.getByText("This page does not exist, or you do not have access to it."));
    assert.equal(screen.getByRole("link", { name: label }).getAttribute("href"), home);
  });
}
