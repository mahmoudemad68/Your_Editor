/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import { componentPlugin, type ComponentPlugin } from "./factory.js";
import crossfade_v1 from "./plugins/crossfade-v1/manifest.js";
import crossfade_v1Component from "./plugins/crossfade-v1/component.js";
import dip_v1 from "./plugins/dip-v1/manifest.js";
import dip_v1Component from "./plugins/dip-v1/component.js";
import slide_v1 from "./plugins/slide-v1/manifest.js";
import slide_v1Component from "./plugins/slide-v1/component.js";
import solid_v1 from "./plugins/solid-v1/manifest.js";
import solid_v1Component from "./plugins/solid-v1/component.js";
import title_v1 from "./plugins/title-v1/manifest.js";
import title_v1Component from "./plugins/title-v1/component.js";
import zoom_through_v1 from "./plugins/zoom-through-v1/manifest.js";
import zoom_through_v1Component from "./plugins/zoom-through-v1/component.js";

export const plugins: readonly ComponentPlugin[] = [
  componentPlugin(crossfade_v1, crossfade_v1Component),
  componentPlugin(dip_v1, dip_v1Component),
  componentPlugin(slide_v1, slide_v1Component),
  componentPlugin(solid_v1, solid_v1Component),
  componentPlugin(title_v1, title_v1Component),
  componentPlugin(zoom_through_v1, zoom_through_v1Component),
];
