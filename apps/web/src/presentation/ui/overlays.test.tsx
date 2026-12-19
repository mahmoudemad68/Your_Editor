import "../dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { ContextMenu, Menu, MenuItem } from "./menu";
import { ToastProvider, useToast } from "./toast";
import { Tooltip } from "./tooltip";

afterEach(cleanup);

test("Menu supports roving focus, disabled actions, selection and Escape", () => {
  const changes: string[] = [];
  const { getByRole, queryByRole } = render(
    <Menu label="Clip actions">
      <MenuItem onSelect={() => changes.push("duplicate")}>Duplicate</MenuItem>
      <MenuItem disabled onSelect={() => changes.push("rename")}>
        Rename
      </MenuItem>
      <MenuItem tone="destructive" onSelect={() => changes.push("delete")}>
        Delete
      </MenuItem>
    </Menu>,
  );
  const trigger = getByRole("button", { name: "Clip actions", expanded: false });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const menu = within(getByRole("menu", { name: "Clip actions" }));
  const first = menu.getByRole("menuitem", { name: "Duplicate" });
  const second = menu.getByRole("menuitem", { name: "Rename" });
  const last = menu.getByRole("menuitem", { name: "Delete" });

  assert.ok(document.activeElement === first, "Expected focus on first");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  fireEvent.keyDown(first, { key: "ArrowDown" });
  assert.ok(document.activeElement === second, "Expected focus on second");
  assert.equal(second.getAttribute("aria-disabled"), "true");
  fireEvent.click(second);
  assert.deepEqual(changes, []);
  fireEvent.keyDown(second, { key: "End" });
  assert.ok(document.activeElement === last, "Expected focus on last");
  fireEvent.keyDown(last, { key: "ArrowDown" });
  assert.ok(document.activeElement === first, "Expected focus on first");
  fireEvent.keyDown(first, { key: "Escape" });
  assert.equal(queryByRole("menu"), null);
  assert.ok(document.activeElement === trigger, "Expected focus on trigger");

  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  assert.ok(document.activeElement === last, "Expected focus on last");
  fireEvent.click(last);
  assert.deepEqual(changes, ["delete"]);
  assert.ok(document.activeElement === trigger, "Expected focus on trigger");
});

test("ContextMenu supports right click, Shift+F10, typeahead, Escape and outside dismissal", () => {
  const { getByRole, queryByRole } = render(
    <>
      <ContextMenu label="Selection actions">
        <MenuItem>Copy</MenuItem>
        <MenuItem>Delete</MenuItem>
      </ContextMenu>
      <button type="button">Outside</button>
    </>,
  );
  const trigger = getByRole("button", { name: "Selection actions" });
  fireEvent.contextMenu(trigger, { clientX: 70, clientY: 90 });
  const first = getByRole("menuitem", { name: "Copy" });
  const last = getByRole("menuitem", { name: "Delete" });
  assert.ok(document.activeElement === first, "Expected focus on first");
  fireEvent.keyDown(first, { key: "d" });
  assert.ok(document.activeElement === last, "Expected focus on last");
  fireEvent.keyDown(last, { key: "Escape" });
  assert.ok(document.activeElement === trigger, "Expected focus on trigger");
  assert.equal(queryByRole("menu"), null);

  fireEvent.keyDown(trigger, { key: "F10", shiftKey: true });
  assert.ok(document.activeElement === first, "Expected focus on first");
  fireEvent.pointerDown(getByRole("button", { name: "Outside" }));
  assert.equal(queryByRole("menu"), null);
});

test("destructive Dialog starts on Cancel, traps Tab at the edges and returns focus", async () => {
  function Fixture() {
    const [open, setOpen] = useState(false);
    return (
      <Dialog
        open={open}
        onOpenChange={setOpen}
        variant="destructive"
        trigger={<Button size="md">Open confirmation</Button>}
        title="Delete project?"
        description="This permanently removes the project."
        confirm={{ label: "Delete project", onConfirm: () => undefined }}
      />
    );
  }
  const { getByRole, queryByRole } = render(<Fixture />);
  const trigger = getByRole("button", { name: "Open confirmation" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = within(
    getByRole("dialog", {
      name: "Delete project?",
      description: "This permanently removes the project.",
    }),
  );
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Delete project" });
  const close = dialog.getByRole("button", { name: "Close" });
  assert.ok(document.activeElement === cancel, "Expected focus on cancel");
  confirm.focus();
  fireEvent.keyDown(confirm, { key: "Tab" });
  assert.ok(document.activeElement === close, "Expected focus on close");
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  assert.ok(document.activeElement === confirm, "Expected focus on confirm");
  fireEvent.keyDown(confirm, { key: "Escape" });
  assert.equal(queryByRole("dialog"), null);
  await waitFor(() => assert.ok(document.activeElement === trigger, "Expected focus on trigger"));
});

test("ToastProvider announces routine and urgent messages through separate persistent live regions", () => {
  function Fixture() {
    const { notify } = useToast();
    return (
      <>
        <Button size="sm" onClick={() => notify({ title: "Export ready", tone: "success" })}>
          Notify
        </Button>
        <Button size="sm" onClick={() => notify({ title: "Export failed", tone: "error" })}>
          Notify error
        </Button>
      </>
    );
  }
  const { getByRole } = render(
    <ToastProvider>
      <Fixture />
    </ToastProvider>,
  );
  const status = getByRole("status");
  const alert = getByRole("alert");
  const notify = getByRole("button", { name: "Notify" });
  assert.equal(status.textContent, "");
  assert.equal(alert.textContent, "");
  notify.focus();
  fireEvent.click(notify);
  assert.match(status.textContent ?? "", /Export ready/);
  assert.equal(alert.textContent, "");
  assert.ok(document.activeElement === notify, "Expected focus on notify");
  fireEvent.click(getByRole("button", { name: "Notify error" }));
  assert.match(alert.textContent ?? "", /Export failed/);
  assert.doesNotMatch(status.textContent ?? "", /Export failed/);
  assert.ok(getByRole("region", { name: "Notifications" }));
});

test("Tooltip describes its trigger and dismisses on Escape without stealing focus", () => {
  const { getByRole, queryByRole } = render(
    <Tooltip content="Split at playhead">
      <Button size="sm">Split</Button>
    </Tooltip>,
  );
  const trigger = getByRole("button", { name: "Split", description: "Split at playhead" });
  fireEvent.focusIn(trigger);
  assert.equal(getByRole("tooltip").textContent, "Split at playhead");
  fireEvent.keyDown(trigger, { key: "Escape" });
  assert.equal(queryByRole("tooltip"), null);
});

test("a hovered tooltip hides on Escape but leaves that Escape to an open menu", () => {
  const { getByRole, queryByRole } = render(
    <>
      <Tooltip content="Split at playhead">
        <Button size="sm">Split</Button>
      </Tooltip>
      <Menu label="Clip actions">
        <MenuItem>Duplicate</MenuItem>
      </Menu>
    </>,
  );
  const split = getByRole("button", { name: "Split" });
  fireEvent.pointerOver(split, { pointerType: "mouse" });
  assert.equal(getByRole("tooltip").textContent, "Split at playhead");

  const trigger = getByRole("button", { name: "Clip actions" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const item = getByRole("menuitem", { name: "Duplicate" });
  assert.ok(document.activeElement === item, "Expected focus in the menu");

  fireEvent.keyDown(item, { key: "Escape" });
  // Compare booleans: a failing assertion on a happy-dom node is very slow to format.
  assert.equal(queryByRole("menu") === null, true, "the first Escape closes the menu");
  assert.equal(queryByRole("tooltip") === null, true, "the hovered tooltip is dismissed too");
  assert.ok(document.activeElement === trigger, "Expected focus back on the trigger");
});

test("a tooltip on the focused trigger consumes Escape so outer layers stay open", () => {
  const outer: string[] = [];
  const { getByRole, queryByRole } = render(
    <div onKeyDown={(event) => outer.push(event.key)}>
      <Tooltip content="Split at playhead">
        <Button size="sm">Split</Button>
      </Tooltip>
    </div>,
  );
  const trigger = getByRole("button", { name: "Split" });
  trigger.focus();
  fireEvent.focusIn(trigger);
  fireEvent.pointerOver(trigger, { pointerType: "mouse" });
  assert.ok(getByRole("tooltip"));
  fireEvent.keyDown(trigger, { key: "Escape" });
  assert.equal(queryByRole("tooltip") === null, true, "the tooltip hides");
  assert.deepEqual(outer, [], "the tooltip owns the Escape");
  fireEvent.keyDown(trigger, { key: "Escape" });
  assert.deepEqual(outer, ["Escape"], "with the tooltip gone, Escape reaches the outer layer");
});
