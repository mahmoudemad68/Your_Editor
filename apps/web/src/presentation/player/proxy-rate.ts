import type { FrameRate } from "../editor/time";

/**
 * Frame rate of every derived proxy (`PROXY_FPS` in packages/media-core/src/ffmpeg-presets.ts).
 * The preview API does not return it yet, so this is the only place the web app states it. It is
 * not the editor's composition rate, which each timeline stores and which only happens to share
 * this value by default.
 */
export const PROXY_FRAME_RATE: FrameRate = { numerator: "30", denominator: "1" };
