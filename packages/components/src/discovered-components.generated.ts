/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import { componentPlugin, type ComponentPlugin } from "./factory.js";
import solid_v1 from "./plugins/solid-v1/manifest.js";
import solid_v1Component from "./plugins/solid-v1/component.js";
import title_v1 from "./plugins/title-v1/manifest.js";
import title_v1Component from "./plugins/title-v1/component.js";

export const plugins: readonly ComponentPlugin[] = [
  componentPlugin(solid_v1, solid_v1Component),
  componentPlugin(title_v1, title_v1Component),
];
