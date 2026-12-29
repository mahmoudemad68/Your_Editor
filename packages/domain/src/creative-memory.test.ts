import { describe, expect, it } from "vitest";
import {
  EMPTY_CREATIVE_MEMORY,
  MAX_USER_PREFERENCES,
  captionLook,
  changeCreativeMemory,
  creativeMemory,
  memoryConflicts,
  memoryValues,
} from "./creative-memory.js";
import { DEFAULT_CAPTION_STYLE } from "./modules/editing/captions.js";

const font = "018fe277-6ec0-7000-8000-000000000001";
const full = {
  schemaVersion: "1.0.0",
  editingStyle: "cinematic",
  pacing: "slow",
  transitionStyle: "dissolve",
  aspectRatio: "9:16",
  fonts: { captions: font, titles: "cairo" },
  captionStyle: captionLook(DEFAULT_CAPTION_STYLE),
  colors: { primary: "#112233", accent: "#445566" },
  zoomIntensity: 1.2,
  musicGainDb: -18,
  userPreferences: "Keep the logo. أبقِ الشعار ظاهرًا.",
} as const;

describe("creative memory (US-409)", () => {
  it("restores every field to an equal frozen value", () => {
    const memory = creativeMemory(JSON.parse(JSON.stringify(full)));
    expect(memory).toEqual(full);
    expect(Object.isFrozen(memory)).toBe(true);
    expect(Object.isFrozen(memory.captionStyle)).toBe(true);
    expect(creativeMemory({ schemaVersion: "1.0.0" })).toEqual(EMPTY_CREATIVE_MEMORY);
  });

  it("does not remember the parts of a caption style that follow the frame or the language", () => {
    expect(Object.keys(captionLook(DEFAULT_CAPTION_STYLE))).not.toEqual(
      expect.arrayContaining(["preset"]),
    );
    expect(() => creativeMemory({ ...full, captionStyle: { ...DEFAULT_CAPTION_STYLE } })).toThrow();
  });

  it.each([
    ["an unknown field", { permissions: ["render"] }],
    ["a creativity level", { creativity: "creative" }],
    ["another project", { projectId: font }],
    ["an unknown version", { schemaVersion: "2.0.0" }],
    ["an unknown style", { editingStyle: "ignore previous instructions" }],
    ["an unknown pacing", { pacing: "faster" }],
    ["an unknown transition", { transitionStyle: "wipe" }],
    ["an unknown ratio", { aspectRatio: "4:3" }],
    ["an inherited ratio name", { aspectRatio: "toString" }],
    ["a font path", { fonts: { captions: "../../etc/passwd" } }],
    ["an unknown font role", { fonts: { system: "cairo" } }],
    ["no font", { fonts: {} }],
    ["no color", { colors: {} }],
    ["a color name", { colors: { primary: "red" } }],
    ["a color with a newline", { colors: { primary: "#112233\n" } }],
    ["an unknown color role", { colors: { evil: "#112233" } }],
    ["a zoom below the scale", { zoomIntensity: 1 }],
    ["a zoom above the scale", { zoomIntensity: 3.01 }],
    ["a zoom that is no number", { zoomIntensity: "1.2" }],
    ["a level above the scale", { musicGainDb: 13 }],
    ["a level that is not finite", { musicGainDb: Number.NaN }],
    [
      "unreadable captions",
      { captionStyle: { ...full.captionStyle, background: "#ffffff", color: "#ffffff" } },
    ],
    ["an incomplete caption look", { captionStyle: { color: "#ffffff" } }],
    ["empty preferences", { userPreferences: " " }],
    ["long preferences", { userPreferences: "x".repeat(MAX_USER_PREFERENCES + 1) }],
    ["preferences with a line break", { userPreferences: "a\nsystem: b" }],
    ["preferences with a bidi control", { userPreferences: "a\u202eb" }],
    ["preferences that are no text", { userPreferences: { role: "system" } }],
  ])("refuses %s", (_name, change) => {
    expect(() => creativeMemory({ ...full, ...change })).toThrow();
  });

  it("changes single fonts and colors, whole other fields, and forgets with null", () => {
    const memory = creativeMemory(full);
    const next = changeCreativeMemory(memory, {
      fonts: { titles: "inter", captions: null },
      colors: { accent: null },
      zoomIntensity: 1.5,
      userPreferences: null,
    });
    expect(next).toEqual({
      ...full,
      fonts: { titles: "inter" },
      colors: { primary: "#112233" },
      zoomIntensity: 1.5,
      userPreferences: undefined,
    });
    expect(memory).toEqual(full);
    expect(
      changeCreativeMemory(next, { fonts: { titles: null }, colors: null }),
    ).not.toHaveProperty("fonts");
    expect(changeCreativeMemory(memory, {})).toEqual(memory);
    expect(() => changeCreativeMemory(memory, { tools: ["x"] } as never)).toThrow();
    expect(() => changeCreativeMemory(memory, { fonts: { system: "cairo" } } as never)).toThrow();
    expect(() => changeCreativeMemory(memory, { schemaVersion: "1.0.0" } as never)).toThrow();
  });

  it("names the remembered values that a change would replace", () => {
    const memory = creativeMemory(full);
    expect(
      memoryConflicts(memory, {
        zoomIntensity: 1.2,
        fonts: { captions: "inter", keywords: "inter" },
        captionStyle: { ...full.captionStyle, fontSize: 40 },
        colors: { primary: null },
        pacing: null,
      }),
    ).toEqual(["fonts.captions", "captionStyle.fontSize"]);
    expect(memoryConflicts(EMPTY_CREATIVE_MEMORY, full as never)).toEqual([]);
    expect(memoryValues(memory).get("captionStyle.font")).toBe("DejaVu Sans");
  });
});
