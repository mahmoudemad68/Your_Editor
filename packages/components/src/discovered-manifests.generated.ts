/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import type { ComponentDefinition } from "./manifest.js";
import solid_v1 from "./plugins/solid-v1/manifest.js";
import title_v1 from "./plugins/title-v1/manifest.js";

export const manifests: readonly ComponentDefinition[] = [
  solid_v1,
  title_v1,
];
