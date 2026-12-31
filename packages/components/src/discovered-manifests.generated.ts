/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import type { ComponentDefinition } from "./manifest.js";
import solidV1 from "./plugins/solid-v1/manifest.js";
import titleV1 from "./plugins/title-v1/manifest.js";

export const manifests: readonly ComponentDefinition[] = [
  solidV1,
  titleV1,
];
