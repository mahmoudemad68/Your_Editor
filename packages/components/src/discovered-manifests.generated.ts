/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import type { ComponentDefinition } from "./manifest.js";
import crossfade_v1 from "./plugins/crossfade-v1/manifest.js";
import dip_v1 from "./plugins/dip-v1/manifest.js";
import slide_v1 from "./plugins/slide-v1/manifest.js";
import solid_v1 from "./plugins/solid-v1/manifest.js";
import title_v1 from "./plugins/title-v1/manifest.js";
import zoom_through_v1 from "./plugins/zoom-through-v1/manifest.js";

export const manifests: readonly ComponentDefinition[] = [
  crossfade_v1,
  dip_v1,
  slide_v1,
  solid_v1,
  title_v1,
  zoom_through_v1,
];
