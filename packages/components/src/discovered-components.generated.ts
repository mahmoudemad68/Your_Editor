/** Written by `discover.mjs` from the folders of `plugins`. Do not edit. */
import { componentPlugin, type ComponentPlugin } from "./factory.js";
import animated_text_v1 from "./plugins/animated-text-v1/manifest.js";
import animated_text_v1Component from "./plugins/animated-text-v1/component.js";
import callout_v1 from "./plugins/callout-v1/manifest.js";
import callout_v1Component from "./plugins/callout-v1/component.js";
import keyword_pop_v1 from "./plugins/keyword-pop-v1/manifest.js";
import keyword_pop_v1Component from "./plugins/keyword-pop-v1/component.js";
import lower_third_v1 from "./plugins/lower-third-v1/manifest.js";
import lower_third_v1Component from "./plugins/lower-third-v1/component.js";
import progress_bar_v1 from "./plugins/progress-bar-v1/manifest.js";
import progress_bar_v1Component from "./plugins/progress-bar-v1/component.js";
import solid_v1 from "./plugins/solid-v1/manifest.js";
import solid_v1Component from "./plugins/solid-v1/component.js";
import title_animation_v1 from "./plugins/title-animation-v1/manifest.js";
import title_animation_v1Component from "./plugins/title-animation-v1/component.js";
import title_v1 from "./plugins/title-v1/manifest.js";
import title_v1Component from "./plugins/title-v1/component.js";

export const plugins: readonly ComponentPlugin[] = [
  componentPlugin(animated_text_v1, animated_text_v1Component),
  componentPlugin(callout_v1, callout_v1Component),
  componentPlugin(keyword_pop_v1, keyword_pop_v1Component),
  componentPlugin(lower_third_v1, lower_third_v1Component),
  componentPlugin(progress_bar_v1, progress_bar_v1Component),
  componentPlugin(solid_v1, solid_v1Component),
  componentPlugin(title_animation_v1, title_animation_v1Component),
  componentPlugin(title_v1, title_v1Component),
];
