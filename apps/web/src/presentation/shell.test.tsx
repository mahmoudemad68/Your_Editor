import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FolderOpen, Settings } from "lucide-react";
import { messagesFor } from "./i18n";
import { ShellFrame, liveNavigation, type ShellNavGroup } from "./shell";

afterEach(cleanup);

const NAV: ShellNavGroup[] = [
  {
    key: "workspace",
    label: "Workspace",
    items: [
      { key: "projects", label: "Projects", icon: FolderOpen, href: "/", current: true },
      { key: "fonts", label: "Fonts", icon: Settings, badge: "Coming later" },
    ],
  },
];

function renderShell(bannerLandmark = true) {
  return render(
    <ShellFrame
      brandHref="/"
      nav={NAV}
      bannerLandmark={bannerLandmark}
      topActions={<button type="button">Top action</button>}
      sidebarFooter={<button type="button">Sign out</button>}
    >
      <main>
        <h1>Page</h1>
      </main>
    </ShellFrame>,
  );
}

test("the shell exposes banner, navigation, session region, main and a skip link", () => {
  renderShell();
  assert.ok(screen.getByRole("banner"));
  const nav = screen.getByRole("navigation", { name: "Application" });
  assert.equal(
    within(nav).getByRole("link", { name: "Projects" }).getAttribute("aria-current"),
    "page",
  );
  // Planned areas are text with a badge, not links.
  assert.equal(within(nav).queryByRole("link", { name: /Fonts/ }), null);
  assert.ok(within(nav).getByText("Coming later"));
  assert.ok(screen.getByRole("region", { name: "Your session" }));
  assert.ok(screen.getByRole("main"));
  const skip = screen.getByRole("link", { name: "Skip to main content" });
  assert.equal(skip.getAttribute("href"), "#main-content");
  assert.ok(document.getElementById("main-content"));
  // The skip link is the first focusable element in the shell.
  const first = document.querySelector("a[href], button");
  assert.ok(first === skip, "the skip link is the first focusable element");
});

test("without its own banner landmark (demo) the top bar is a named region", () => {
  renderShell(false);
  assert.equal(screen.queryByRole("banner"), null);
  assert.ok(screen.getByRole("region", { name: "Workspace bar" }));
});

test("the drawer is a modal dialog only while open and closes with Escape", () => {
  renderShell();
  const toggle = screen.getByRole("button", { name: "Open navigation" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-controls"), "app-nav");
  assert.equal(screen.queryByRole("dialog"), null);

  fireEvent.click(toggle);
  const drawer = screen.getByRole("dialog", { name: "Navigation" });
  assert.equal(drawer.getAttribute("aria-modal"), "true");
  assert.equal(drawer.id, "app-nav");
  assert.equal(
    screen
      .getByRole("button", { name: "Close navigation", hidden: true })
      .getAttribute("aria-expanded"),
    "true",
  );
  // The page behind the drawer cannot be reached while it is open.
  assert.ok(document.getElementById("main-content")?.hasAttribute("inert"));
  assert.ok(
    document.activeElement === within(drawer).getByRole("button", { name: "Close menu" }),
    "focus is on the expected control",
  );

  fireEvent.keyDown(document, { key: "Escape" });
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(document.getElementById("main-content")?.hasAttribute("inert"), false);
  assert.ok(
    document.activeElement === screen.getByRole("button", { name: "Open navigation" }),
    "focus is on the expected control",
  );
});

test("the drawer close button and choosing a destination close it", () => {
  renderShell();
  fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
  fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
  assert.equal(screen.queryByRole("dialog"), null);
  assert.ok(
    document.activeElement === screen.getByRole("button", { name: "Open navigation" }),
    "focus is on the expected control",
  );

  fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("link", { name: "Projects" }));
  assert.equal(screen.queryByRole("dialog"), null);
});

test("live navigation marks planned areas consistently and highlights the project section", () => {
  const t = messagesFor("en");
  const items = liveNavigation("/projects/abc", t).flatMap((group) => group.items);
  const planned = items.filter((item) => item.badge !== undefined);
  assert.deepEqual(
    planned.map((item) => item.label),
    ["Assets", "Fonts", "Components", "BrandKits"],
  );
  assert.ok(planned.every((item) => item.badge === "Coming later"));
  const projects = items.find((item) => item.key === "projects");
  assert.equal(projects?.current, false);
  assert.equal(projects?.section, true);
  assert.equal(
    liveNavigation("/", t).find((group) => group.key === "workspace")?.items[0]?.current,
    true,
  );
});
