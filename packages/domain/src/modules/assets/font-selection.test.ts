import { describe, expect, it } from "vitest";
import { DomainError } from "../../kernel/error.js";
import { allowedFonts, fontSelection, MAX_SELECTED_FONTS } from "./font-selection.js";

const FONT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";

describe("project font selection", () => {
  it("keeps default and uploaded fonts, with role hints in a fixed order", () => {
    expect(
      fontSelection([
        { fontId: "noto-sans-arabic", roles: ["metadata", "captions"] },
        { fontId: FONT, roles: [] },
      ]),
    ).toEqual([
      { fontId: "noto-sans-arabic", roles: ["captions", "metadata"] },
      { fontId: FONT, roles: [] },
    ]);
    expect(fontSelection([])).toEqual([]);
  });

  it("refuses repeated fonts, unknown or repeated roles, bad ids and too many fonts", () => {
    for (const values of [
      [
        { fontId: "inter", roles: [] },
        { fontId: "inter", roles: ["titles"] },
      ],
      [{ fontId: "inter", roles: ["subtitles"] }],
      [{ fontId: "inter", roles: ["titles", "titles"] }],
      [{ fontId: "../inter", roles: [] }],
      [{ fontId: "018f6b6e-7c3a-4b2c-8d3e-9c0b1a2d3e4f", roles: [] }],
      Array.from({ length: MAX_SELECTED_FONTS + 1 }, (_, index) => ({
        fontId: `font-${"a".repeat(index % 20)}${index}`,
        roles: [],
      })),
    ])
      expect(() => fontSelection(values)).toThrow(DomainError);
  });

  it("passes only selected fonts to the agent", () => {
    const fonts = [{ id: "cairo" }, { id: "inter" }, { id: FONT }];
    expect(allowedFonts(fonts, null)).toEqual(fonts);
    expect(allowedFonts(fonts, [])).toEqual([]);
    expect(
      allowedFonts(
        fonts,
        fontSelection([
          { fontId: FONT, roles: [] },
          { fontId: "inter", roles: ["titles"] },
        ]),
      ),
    ).toEqual([{ id: "inter" }, { id: FONT }]);
  });
});
