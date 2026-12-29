import { randomBytes } from "node:crypto";
import { createUuidV7, type FontId, fontId, type Instant, type UserId } from "@editagent/domain";
import {
  BUNDLED_FONTS,
  type BundledFont,
  FONT_VALIDATOR,
  FontValidator,
  FontValidatorBusy,
  FontValidatorTimeout,
  readBundledFont,
} from "@editagent/font-core";
import {
  type DefaultFonts,
  FontInspectionBusy,
  type FontInspector,
  type FontUpload,
  type InspectedFont,
} from "../application/fonts.js";

/** Runs font-core in its bounded threads. */
export class ThreadFontInspector implements FontInspector {
  readonly validator = FONT_VALIDATOR;
  constructor(private readonly fonts = new FontValidator()) {}

  async inspect(upload: FontUpload, account: UserId): Promise<InspectedFont> {
    try {
      return await this.fonts.validate(upload, upload.format, account);
    } catch (error) {
      if (error instanceof FontValidatorBusy || error instanceof FontValidatorTimeout)
        throw new FontInspectionBusy(Math.ceil(error.retryAfterMs / 1000));
      throw error;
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
