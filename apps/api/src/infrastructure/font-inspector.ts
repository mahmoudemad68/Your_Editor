import { randomBytes } from "node:crypto";
import {
  createUuidV7,
  type FontId,
  fontId,
  type FontUploadFormat,
  type Instant,
} from "@editagent/domain";
import {
  BUNDLED_FONTS,
  type BundledFont,
  FONT_VALIDATOR,
  FontValidator,
  FontValidatorBusy,
  readBundledFont,
} from "@editagent/font-core";
import {
  type DefaultFonts,
  FontInspectionBusy,
  type FontInspector,
  type InspectedFont,
} from "../application/fonts.js";

/** Runs font-core in its bounded threads. */
export class ThreadFontInspector implements FontInspector {
  readonly validator = FONT_VALIDATOR;
  constructor(private readonly fonts = new FontValidator()) {}

  async inspect(bytes: Uint8Array, format: FontUploadFormat): Promise<InspectedFont> {
    try {
      return await this.fonts.validate(bytes, format);
    } catch (error) {
      throw error instanceof FontValidatorBusy ? new FontInspectionBusy() : error;
    }
  }
}

export const bundledFonts: DefaultFonts = {
  list: () => BUNDLED_FONTS,
  read: (font) => readBundledFont(font as BundledFont),
};

export class NodeFontIdGenerator {
  next(at: Instant): FontId {
    return fontId(createUuidV7(Number(at), randomBytes(10)));
  }
}
