import { expect, it } from "vitest";
import {
  CommandBus,
  SetFontRole,
  applyCommand,
  applyInverse,
  parseCommand,
  replay,
} from "./commands.js";
import { FONT_ROLES, restoreFontRoles } from "./font-roles.js";
import { Timeline } from "./timeline.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const FONT = id(50);
const plain = new Timeline(id(1), id(2), "0");

it("US-407: a role takes a default font or a registered font, and undo restores the last one", () => {
  const bus = new CommandBus(plain);
  bus.apply(SetFontRole(id(10), plain.id, { role: "titles", fontId: FONT }));
  bus.apply(SetFontRole(id(11), plain.id, { role: "captions", fontId: "cairo" }));
  bus.apply(SetFontRole(id(12), plain.id, { role: "captions", fontId: "inter" }));
  expect(bus.timeline.toSnapshot().fontRolesV1).toEqual({ captions: "inter", titles: FONT });
  // The order of the assignments is not part of the state.
  expect(Object.keys(bus.timeline.toSnapshot().fontRolesV1!)).toEqual(["captions", "titles"]);
  const history = bus.serializeHistory();
  expect(JSON.parse(history).schemaVersion).toBe("1.5.0");
  expect(CommandBus.restoreHistory(history).timeline.toSnapshot()).toEqual(
    bus.timeline.toSnapshot(),
  );
  expect(replay(plain, bus.commandLog()).toSnapshot()).toEqual(bus.timeline.toSnapshot());
  bus.undo();
  expect(bus.timeline.fontRolesV1).toEqual({ captions: "cairo", titles: FONT });
  bus.undo();
  bus.undo();
  // Without an assignment the snapshot, and so its hash, is the same as before the feature.
  expect(bus.timeline.toSnapshot()).toEqual(plain.toSnapshot());
  expect("fontRolesV1" in bus.timeline.toSnapshot()).toBe(false);
  expect(bus.redo().fontRolesV1).toEqual({ titles: FONT });
});

it("US-407: the version of a command and of its documents is exact", () => {
  const command = SetFontRole(id(10), plain.id, { role: "captions", fontId: "cairo" });
  expect(command.schemaVersion).toBe(6);
  for (const schemaVersion of [1, 2, 3, 4, 5, 7, "6"])
    expect(() => parseCommand({ ...command, schemaVersion })).toThrow();
  const { timeline, inverse } = applyCommand(plain, command);
  expect(inverse.schemaVersion).toBe("1.5.0");
  expect(() => applyInverse(timeline, { ...inverse, schemaVersion: "1.3.0" })).toThrow();
  expect(applyInverse(timeline, inverse).toSnapshot()).toEqual(plain.toSnapshot());
});

it("US-407: a role never holds a path, a URL or an unknown name", () => {
  for (const fontId of [
    "",
    "Cairo",
    "dejavu",
    "cairo\n",
    "../cairo",
    "/usr/share/fonts/evil.ttf",
    "https://example.com/font.ttf",
    `${FONT}.ttf`,
    FONT.toUpperCase(),
    null,
    7,
  ])
    expect(() =>
      parseCommand({
        schemaVersion: 6,
        id: id(10),
        timelineId: plain.id,
        type: "SetFontRole",
        payload: { role: "captions", fontId },
      }),
    ).toThrow();
  for (const role of ["subtitle", "__proto__", "constructor", null])
    expect(() =>
      SetFontRole(id(10), plain.id, { role: role as "captions", fontId: "cairo" }),
    ).toThrow();
  for (const roles of [{}, { body: "cairo" }, { captions: undefined }, [], null])
    expect(() => restoreFontRoles(roles)).toThrow();
  expect(
    Object.keys(restoreFontRoles(Object.fromEntries(FONT_ROLES.map((r) => [r, FONT])))),
  ).toEqual([...FONT_ROLES]);
});
