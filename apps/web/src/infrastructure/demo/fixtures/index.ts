import { failures } from "./failures";
import { lessonAr } from "./lesson-ar";
import { mixedLanguage } from "./mixed-language";
import { podcastEn } from "./podcast-en";
import type { DemoFixture } from "./types";

export type { DemoFixture } from "./types";
export { FIXTURE_VERSION } from "./build";

/** All demo scenarios, in selector order. */
export const DEMO_FIXTURES: readonly DemoFixture[] = [podcastEn, lessonAr, mixedLanguage, failures];
