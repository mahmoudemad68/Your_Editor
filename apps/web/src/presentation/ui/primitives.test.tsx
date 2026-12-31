import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { StatusBadge, type Status } from "./badge";
import { Button, IconButton } from "./button";
import { Checkbox, Radio, RadioGroup, Switch } from "./choices";
import { SearchField, Select, Textarea, TextField } from "./fields";
import { Progress } from "./progress";
import { Slider } from "./slider";
import { SegmentedControl, Tabs } from "./tabs";

afterEach(cleanup);

test("a button can keep focus while it loads, and still ignores activation", () => {
  let clicks = 0;
  const view = (state: { loading?: boolean; disabled?: boolean }) => (
    <Button size="md" focusableWhenLoading onClick={() => clicks++} {...state}>
      Export
    </Button>
  );
  const { getByRole, rerender } = render(view({ loading: true }));
  const button = getByRole("button", { name: "Export", busy: true }) as HTMLButtonElement;
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.ok(button.hasAttribute("data-loading"));
  fireEvent.click(button);
  assert.equal(clicks, 0);
  rerender(view({ loading: true, disabled: true }));
  assert.equal(button.disabled, true);
  rerender(view({}));
  assert.equal(button.hasAttribute("aria-disabled"), false);
  fireEvent.click(button);
  assert.equal(clicks, 1);
});

test("button preserves the name and blocks activation while loading or disabled", () => {
  let clicks = 0;
  const { getByRole, rerender } = render(
    <Button size="lg" onClick={() => clicks++} loading>
      Export
    </Button>,
  );
  const button = getByRole("button", { name: "Export", busy: true }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  fireEvent.click(button);
  assert.equal(clicks, 0);

  rerender(
    <Button size="lg" onClick={() => clicks++} disabled>
      Export
    </Button>,
  );
  assert.equal((getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled, true);
  assert.equal(button.hasAttribute("aria-busy"), false);
  fireEvent.click(button);
  assert.equal(clicks, 0);

  rerender(
    <Button size="lg" onClick={() => clicks++}>
      Export
    </Button>,
  );
  fireEvent.click(button);
  assert.equal(clicks, 1);
});

test("icon button and a disabled slotted link expose usable names and states", () => {
  let clicks = 0;
  const { getByRole } = render(
    <>
      <IconButton aria-label="Play preview" icon={<span>▶</span>} />
      <Button asChild size="sm" disabled>
        <a href="#projects" onClick={() => clicks++}>
          Projects
        </a>
      </Button>
    </>,
  );
  assert.equal(getByRole("button", { name: "Play preview" }).textContent, "▶");
  const link = getByRole("link", { name: "Projects" });
  assert.equal(link.getAttribute("aria-disabled"), "true");
  assert.equal(link.tabIndex, -1);
  assert.equal(fireEvent.click(link), false);
  assert.equal(clicks, 0);
});

test("fields associate their labels, helper text and errors with native inputs", () => {
  const { getByRole } = render(
    <>
      <TextField label="Project name" helper="Shown in the list" error="Enter a name" />
      <Textarea label="Notes" disabled />
      <Select label="Language">
        <option>English</option>
      </Select>
      <SearchField label="Find clips" />
    </>,
  );
  assert.equal(
    getByRole("textbox", {
      name: "Project name",
      description: "Shown in the list Enter a name",
    }).getAttribute("aria-invalid"),
    "true",
  );
  assert.equal((getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement).disabled, true);
  assert.equal((getByRole("combobox", { name: "Language" }) as HTMLSelectElement).value, "English");
  assert.equal(getByRole("searchbox", { name: "Find clips" }).getAttribute("type"), "search");
});

test("checkboxes support mixed values and switches expose checked state", () => {
  const { getByRole } = render(
    <>
      <Checkbox label="Captions" />
      <Checkbox label="All tracks" mixed />
      <Switch label="Show grid" />
      <Switch label="Guides" disabled />
    </>,
  );
  const checkbox = getByRole("checkbox", { name: "Captions", checked: false }) as HTMLInputElement;
  assert.equal(
    (getByRole("checkbox", { name: "All tracks" }) as HTMLInputElement).indeterminate,
    true,
  );
  const toggle = getByRole("switch", { name: "Show grid", checked: false }) as HTMLInputElement;
  checkbox.click();
  toggle.click();
  assert.equal(getByRole("checkbox", { name: "Captions", checked: true }), checkbox);
  assert.equal(getByRole("switch", { name: "Show grid", checked: true }), toggle);
  assert.equal((getByRole("switch", { name: "Guides" }) as HTMLInputElement).disabled, true);
});

test("the hidden input of a choice is placed inside its label, so focus can scroll it into view", () => {
  const { getByRole } = render(
    <>
      <Checkbox label="Captions" />
      <Radio label="Original" name="source" />
      <Switch label="Show grid" />
    </>,
  );
  for (const role of ["checkbox", "radio", "switch"])
    assert.ok(getByRole(role).closest("label")?.classList.contains("relative"), role);
});

test("RadioGroup names a native group and shares its form value", () => {
  const { getByRole } = render(
    <RadioGroup label="Audio source" name="source">
      <Radio label="Original" value="original" defaultChecked />
      <Radio label="Voiceover" value="voiceover" />
      <Radio label="Unlicensed" value="unlicensed" disabled />
    </RadioGroup>,
  );
  const group = within(getByRole("group", { name: "Audio source" }));
  const first = group.getByRole("radio", { name: "Original", checked: true }) as HTMLInputElement;
  const second = group.getByRole("radio", {
    name: "Voiceover",
    checked: false,
  }) as HTMLInputElement;
  assert.equal(first.name, "source");
  assert.equal(second.name, first.name);
  second.click();
  assert.equal(group.getByRole("radio", { name: "Voiceover", checked: true }), second);
  assert.equal(first.checked, false);
  assert.equal(
    (group.getByRole("radio", { name: "Unlicensed" }) as HTMLInputElement).disabled,
    true,
  );
});

const selection = [
  { value: "media", label: "Media", panel: "Media content" },
  { value: "exports", label: "Exports", panel: "Export content", disabled: true },
  { value: "projects", label: "Projects", panel: "Projects content" },
  { value: "clips", label: "Clips", panel: "Clips content" },
];

test("Tabs link tab and panel, automatically select with arrows, skip disabled and wrap", () => {
  const { getByRole, queryByRole } = render(<Tabs label="Workspace" options={selection} />);
  const list = getByRole("tablist", { name: "Workspace" });
  const first = getByRole("tab", { name: "Media", selected: true });
  const third = getByRole("tab", { name: "Projects" });
  const last = getByRole("tab", { name: "Clips" });
  const panel = getByRole("tabpanel", { name: "Media" });
  assert.equal(first.getAttribute("aria-controls"), panel.id);
  assert.equal(first.tabIndex, 0);
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowRight" });
  assert.ok(document.activeElement === third, "Expected focus on third");
  assert.equal(first.tabIndex, -1);
  assert.equal(third.tabIndex, 0);
  assert.equal(queryByRole("tabpanel", { name: "Media" }), null);
  assert.equal(getByRole("tabpanel", { name: "Projects" }).textContent, "Projects content");
  fireEvent.keyDown(third, { key: "End" });
  assert.ok(document.activeElement === last, "Expected focus on last");
  fireEvent.keyDown(last, { key: "ArrowRight" });
  assert.ok(document.activeElement === first, "Expected focus on first");
  assert.ok(list.contains(first));
});

test("SegmentedControl moves focus and selection in logical RTL order", () => {
  const changes: string[] = [];
  const { getByRole } = render(
    <SegmentedControl
      label="View"
      className="rtl"
      options={selection}
      onValueChange={(id) => changes.push(id)}
    />,
  );
  const group = getByRole("radiogroup", { name: "View" });
  group.style.direction = "rtl";
  const first = getByRole("radio", { name: "Media", checked: true });
  const third = getByRole("radio", { name: "Projects" });
  const last = getByRole("radio", { name: "Clips" });
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowLeft" });
  assert.equal(getByRole("radio", { name: "Projects", checked: true }), third);
  assert.ok(document.activeElement === third, "Expected focus on third");
  assert.equal(first.tabIndex, -1);
  fireEvent.keyDown(third, { key: "ArrowDown" });
  assert.equal(getByRole("radio", { name: "Clips", checked: true }), last);
  fireEvent.keyDown(last, { key: "Home" });
  assert.ok(document.activeElement === first, "Expected focus on first");
  assert.deepEqual(changes, ["projects", "clips", "media"]);
});

test("Slider exposes a named native range and spoken value", () => {
  const { getByRole } = render(
    <Slider
      label="Position"
      kind="scrub"
      defaultValue={12}
      max={60}
      formatValue={(n) => `${n} seconds`}
    />,
  );
  const slider = getByRole("slider", { name: "Position" }) as HTMLInputElement;
  assert.equal(slider.valueAsNumber, 12);
  assert.equal(slider.getAttribute("aria-valuetext"), "12 seconds");
  assert.equal(slider.dir, "ltr");
});

test("Progress exposes determinate, indeterminate and stage states", () => {
  const { getByRole, getByText } = render(
    <>
      <Progress label="Uploading" kind="linear" value={64} />
      <Progress label="Processing" kind="circular" state="indeterminate" />
      <Progress
        label="Stages"
        kind="stepper"
        currentStage={1}
        stages={["Upload", "Process", "Ready"]}
      />
    </>,
  );
  assert.equal((getByRole("progressbar", { name: "Uploading" }) as HTMLProgressElement).value, 64);
  assert.equal(
    getByRole("progressbar", { name: "Processing" }).hasAttribute("aria-valuenow"),
    false,
  );
  assert.equal(getByText("Process").closest("li")?.getAttribute("aria-current"), "step");
});

test("each StatusBadge includes readable text and hides its decorative icon", () => {
  const statuses: Record<Status, string> = {
    queued: "Queued",
    processing: "Processing",
    ready: "Ready",
    failed: "Failed",
    cancelled: "Cancelled",
    demo: "Demo",
  };
  const { getByText } = render(
    <>
      {Object.keys(statuses).map((status) => (
        <StatusBadge key={status} status={status as Status} />
      ))}
    </>,
  );
  for (const name of Object.values(statuses)) {
    const badge = getByText(name);
    const icon = badge.querySelector("svg");
    assert.equal(icon?.getAttribute("aria-hidden"), "true");
    assert.equal(icon?.getAttribute("width"), "20", `${name} icon follows the Figma 20 px glyph`);
    const filled = /(^|\s)bg-/.test(badge.className);
    assert.equal(filled, name !== "Queued" && name !== "Cancelled", `${name} fill`);
  }
});

test("icon-only buttons keep the labelled button's inline padding (Figma MD 40 × 36 px)", () => {
  const { getByRole } = render(
    <>
      <IconButton size="sm" aria-label="Small" icon={<span>+</span>} />
      <IconButton aria-label="Medium" icon={<span>+</span>} />
      <IconButton size="lg" aria-label="Large" icon={<span>+</span>} />
    </>,
  );
  const classes = (name: string) => getByRole("button", { name }).className.split(/\s+/);
  assert.ok(classes("Small").includes("w-ui-32") && classes("Small").includes("min-h-ui-28"));
  assert.ok(classes("Medium").includes("w-ui-40") && classes("Medium").includes("min-h-ui-36"));
  assert.ok(classes("Large").includes("w-ui-48") && classes("Large").includes("min-h-ui-44"));
});
