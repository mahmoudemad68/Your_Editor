import { describe, expect, it } from "vitest";
import { instant } from "../../kernel/clock.js";
import { DomainError } from "../../kernel/error.js";
import { projectId } from "../../kernel/id.js";
import {
  Font,
  FONT_REJECTION_MESSAGES,
  fontQuarantineKey,
  FontRejected,
  type FontSnapshot,
  fontTags,
  fontUploadFormat,
  MAX_FONT_BYTES,
  supportsArabic,
} from "./font.js";

const PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const SOURCE = "ab".repeat(32);
const CONTENT = "cd".repeat(32);
const snapshot: FontSnapshot = {
  id: "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
  projectId: PROJECT,
  displayFilename: "Cairo.ttf",
  sourceFormat: "ttf",
  sourceSha256: SOURCE,
  format: "ttf",
  contentSha256: CONTENT,
  byteSize: 1000,
  family: "Cairo",
  weights: [400, 700],
  styles: ["normal"],
  scripts: ["Latn", "Arab"],
  variable: false,
  licenseDescription: "OFL",
  licenseUrl: "https://openfontlicense.org/",
  tags: ["clean"],
  validator: "font-core-1",
  createdAt: instant(10n),
  updatedAt: instant(10n),
};

describe("Font", () => {
  it("round-trips a snapshot and derives a key from the stored bytes, not the upload", () => {
    const font = Font.restore(snapshot);
    expect(font.toSnapshot()).toEqual(snapshot);
    expect(font.storageKey).toBe(`projects/${PROJECT}/fonts/sha256/${CONTENT}.ttf`);
    expect(fontQuarantineKey(projectId(PROJECT), SOURCE)).toBe(
      `projects/${PROJECT}/fonts/quarantine/${SOURCE}`,
    );
    expect(supportsArabic(font.metadata)).toBe(true);
    expect(supportsArabic({ scripts: ["Latn"] })).toBe(false);
  });

  it("replaces tags in a fixed order and keeps everything else", () => {
    const font = Font.restore(snapshot).withTags(["educational", "modern"], instant(20n));
    expect(font.tags).toEqual(["modern", "educational"]);
    expect(font.toSnapshot()).toEqual({
      ...snapshot,
      tags: ["modern", "educational"],
      updatedAt: 20n,
    });
    expect(() => font.withTags([], instant(5n))).toThrow(DomainError);
    expect(() => fontTags(["clean", "clean"])).toThrow(DomainError);
    expect(() => fontTags(["retro"])).toThrow(DomainError);
  });

  it.each<Partial<Record<keyof FontSnapshot, unknown>>>([
    { displayFilename: "" },
    { sourceFormat: "woff2" },
    { sourceFormat: "otf" },
    { format: "woff2" },
    { contentSha256: "CD".repeat(32) },
    { sourceSha256: "../x" },
    { byteSize: 0 },
    { byteSize: MAX_FONT_BYTES + 1 },
    { family: "" },
    { family: "a‮b" },
    { family: "x".repeat(129) },
    { weights: [] },
    { weights: [700, 400] },
    { weights: [0] },
    { weights: [1001] },
    { styles: [] },
    { styles: ["bold"] },
    { scripts: ["Arab", "Arab"] },
    { licenseDescription: "" },
    { licenseUrl: "javascript:alert(1)" },
    { validator: "" },
    { tags: ["retro"] },
  ])("refuses %o", (change) => {
    expect(() => Font.restore({ ...snapshot, ...change } as FontSnapshot)).toThrow(DomainError);
  });

  it("accepts only TTF and OTF, and explains why a web font is refused", () => {
    expect(fontUploadFormat("font/ttf")).toBe("ttf");
    expect(fontUploadFormat("font/otf")).toBe("otf");
    for (const value of ["font/woff", "font/woff2"])
      expect(() => fontUploadFormat(value)).toThrow(
        expect.objectContaining({ code: "compressed_font_unsupported" }),
      );
    for (const value of ["application/octet-stream", "constructor", ""])
      expect(() => fontUploadFormat(value)).toThrow(DomainError);
  });

  it("explains a rejection without echoing the file", () => {
    const error = new FontRejected("malformed_font");
    expect(error.code).toBe("malformed_font");
    expect(error.message).toBe(FONT_REJECTION_MESSAGES.malformed_font);
  });
});
