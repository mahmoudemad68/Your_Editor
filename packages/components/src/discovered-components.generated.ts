/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import { componentPlugin, type ComponentPlugin } from "./factory.js";
import solidV1 from "./plugins/solid-v1/manifest.js";
import solidV1Component from "./plugins/solid-v1/component.js";
import titleV1 from "./plugins/title-v1/manifest.js";
import titleV1Component from "./plugins/title-v1/component.js";

export const plugins: readonly ComponentPlugin[] = [
  componentPlugin(solidV1, solidV1Component),
  componentPlugin(titleV1, titleV1Component),
];
