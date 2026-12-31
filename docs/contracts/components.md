# Components

US-401. A component is a picture that code draws on the timeline: a title, a colored area, a progress bar. This page is the contract for the author of one. The code is in [`packages/components`](../../packages/components).

A new component is one new folder. The list of the tools, the check of the props, the browser preview and the final render take it from there. No other production code changes, and `tests/integration/component-plugin.test.mjs` proves it: it copies the repository, adds only the folder [`meter-v1`](../../tests/fixtures/component-plugin/meter-v1), runs the ordinary builds, and lists, places and renders the component.

## Add a component

1. Create `packages/components/src/plugins/<name>-v<major>/` with two files:

   ```ts
   // manifest.ts
   import { z } from "zod";
   import { defineComponent } from "../../manifest.js";
   import { color, displayText } from "../../props.js";

   export default defineComponent({
     name: "meter",
     version: "1.0.0",
     description: "A bar at the bottom that fills up while the component is shown, with a label.",
     category: "progress",
     props: z.strictObject({ label: displayText(40), color: color() }),
     duration: { minimumUs: "500000", maximumUs: "60000000", defaultUs: "2000000" },
     aspectRatios: ["16:9", "9:16"],
     requiredFonts: ["montserrat"],
     tags: ["bar"],
     preview: { props: { label: "50%", color: "#ff0000" }, atUs: "1000000" },
   });
   ```

   ```tsx
   // component.tsx
   import type { ComponentImplementation } from "../../factory.js";
   import type definition from "./manifest.js";

   const Meter: ComponentImplementation<typeof definition> = ({
     props,
     frame,
     durationInFrames,
     width,
     Text,
     textStyle,
   }) => (
     <div
       style={{
         ...textStyle,
         width: (width * (frame + 1)) / durationInFrames,
         backgroundColor: props.color,
       }}
     >
       <Text text={props.label} />
     </div>
   );
   export default Meter;
   ```

2. Run `pnpm exec turbo run build --filter=@editagent/components...`. The build finds the folder.
3. Render it in one of the proofs of `pnpm render:test` and add its [visual case](../testing/visual-regression.md#add-a-component-or-a-fixture-timeline). A test fails when a component has none.
4. Run `pnpm --filter @editagent/components test`, `pnpm lint` and `pnpm architecture`.

## Discovery

`discover.mjs` runs before each build and type check. It reads the folders of `src/plugins` and writes two lists of static imports: the manifests, and the manifests with their React code. A process loads its list when it starts. The lists are committed, and a test fails when they do not match the folders.

Discovery ends there. Nothing reads a component from the network, an environment variable, a project, the storage or a folder at run time, and a render payload holds only a name, a version and props. The build refuses a folder with another name pattern, a folder without one of the two files, and a symbolic link. A test compares the folder name with the name and the major version in the manifest.

The API, the agent worker and the media worker read only the manifests, so they do not load React or Remotion. `pnpm architecture` checks this.

## Manifest

`ComponentManifestV1Schema` in `src/manifest.ts` is the only definition. Its export for readers without Zod is [component-manifest-v1.schema.json](component-manifest-v1.schema.json), which a test compares. The rules between fields are only in the Zod schema.

| Field           | Meaning                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1.0.0`                                                                                                                                  |
| `name`          | Lower-case words with hyphens, at most 40 characters                                                                                     |
| `version`       | Exact semantic version. The registry holds several versions, and nothing picks the latest                                                |
| `description`   | What it shows, at most 500 characters. A model reads it                                                                                  |
| `category`      | One value of `COMPONENT_CATEGORIES`. The [creativity level](../security/agent-security-model.md#creativity-level) of a run decides on it |
| `propsSchema`   | JSON Schema of the props. `defineComponent` makes it from the Zod schema                                                                 |
| `duration`      | Shortest, longest and usual duration, in integer microseconds (ADR-008)                                                                  |
| `aspectRatios`  | The ratios that the layout is made for: `16:9`, `9:16`, `1:1`                                                                            |
| `requiredFonts` | Default fonts of the [font registry](font-registry.md), at most 4. An unknown ID is refused. Text uses them in this order                |
| `tags`          | Words to find it by                                                                                                                      |
| `source`        | `builtin`, `external` or `generated`                                                                                                     |
| `trustLevel`    | `trusted` or `untrusted`                                                                                                                 |
| `preview`       | Valid props and a time inside the usual duration, for a preview picture                                                                  |

`defineComponent` sets `source` and `trustLevel`, so an author does not choose them.

A released version does not change its picture or its props, and its folder stays, because stored timelines name the exact version. A changed picture gets a new major version in a new folder. Raise the minor or patch version only while no timeline can hold the old one.

## Props

Props are a closed `z.strictObject` with at most 32 properties and four levels. These kinds are allowed, also inside closed objects and lists of at most 64 items:

| Kind                                | Write                                   |
| ----------------------------------- | --------------------------------------- |
| Color `#rrggbb`                     | `color()`                               |
| Text on the screen                  | `displayText(maximumLength)`            |
| A choice                            | `z.enum([...])` or `z.literal("...")`   |
| A number with a minimum and maximum | `z.int().min(…).max(…)` or `z.number()` |
| Yes or no                           | `z.boolean()`                           |

Every other kind is refused when the registry is made. A free string that is no color or choice counts as text on the screen: the render plans fonts for it, and a character without a font fails the render. There is no kind for a URL, a path, an asset, CSS or HTML.

A stored string is never empty. Make optional text `.optional()` and leave it out.

Invalid props are refused with the JSON pointer of each field, such as `/props/fontSize`. A value and a property name that the manifest does not have are never repeated; the second one is `[unknown-property]`. The render contract has two layers. The JSON schema of the timeline refuses what no component can have, such as `null`, an empty text or more than 1,000 characters, and the registry refuses the rest. Both name the field. The first one gives its place in the render job, such as `/props/timeline/componentsV1/0/props/fontSize`. These names are on the internal cause of the error (`RenderSchemaError` or `ComponentError`); the public reason of the job stays `Invalid render contract.` or `Invalid timeline render contract.`

The check of the props runs in three places, always with the same schema:

1. `ToolRegistry.validate`, before a call of `editing.add-component` is admitted;
2. the render contract, before Chromium starts;
3. the browser preview, before it draws.

## Drawing

The component gets [`ComponentFrame`](../../packages/components/src/factory.ts) and its props. The same values have to give the same picture, because a render draws frames in any order and in several browser tabs:

- Give the root element `key={frame}` when anything in it moves. Chrome repaints only the part of a tab that changed, and an edge at the border of that part can get another gray level. The picture would then depend on the frame that the tab drew before. A new element is always painted as a whole.
- Animate from `frame`, never from a clock. Take a random-looking value from `random("seed")` of Remotion.
- Take the size from `width` and `height`. The output can be smaller.
- Draw every text of the props with `<Text>` and `textStyle`, exactly as given. A changed text, for example in upper case, can need glyphs that nobody planned. Give text of your own as a prop too.
- Load nothing: no image, video, font or request.

ESLint refuses the usual mistakes in `src/plugins`: `Date`, `performance`, `Math.random`, timers, `fetch`, media loaders, a dynamic import and raw HTML. `pnpm architecture` lets a plugin import only this package, React, Remotion and Zod. Both read source text and support review. They are not a sandbox.

## Motion graphics pack

US-402. Six components in `src/plugins`, each at version 1.0.0, for 16:9, 9:16 and 1:1.

| Component         | Category      | Shows                                                                       | Texts, longest             |
| ----------------- | ------------- | --------------------------------------------------------------------------- | -------------------------- |
| `animated-text`   | `text`        | A sentence that arrives word by word                                        | `text` 160                 |
| `keyword-pop`     | `text`        | One keyword on a colored label that pops up                                 | `text` 40                  |
| `lower-third`     | `lower_third` | A name with an optional second line                                         | `name` 60, `detail` 80     |
| `callout`         | `callout`     | A short text with an arrow to a place, or with a box around it              | `text` 80                  |
| `progress-bar`    | `progress`    | A bar that fills from one percentage to another, with an optional label     | `label` 60                 |
| `title-animation` | `title`       | An opening title with an optional subtitle, over the video or on a backdrop | `title` 80, `subtitle` 120 |

- **Brand.** Every color is a prop. The font is the one that the project chose for the role `titles`, and it reaches the component as `textStyle`. Without a choice it is Montserrat, with Cairo for Arabic. Neither is a prop of its own: the render plans the fonts of a component before it draws, from the project and the manifest.
- **Direction.** The first text decides it. An Arabic name moves a lower third to the right and fills a progress bar from the right. A second text has its own direction inside its line. Words are never separate boxes, so mixed lines keep their order. The place of a callout is a place in the picture and does not mirror.
- **Size.** Each text takes the largest size at which it fits its area, measured again for every frame from the largest size down, so the result does not depend on the frame before. A word is broken only when it does not fit at a readable size.
- **Time.** All motion comes from the frame number. A part of the animation takes at most a third of the clip, so a short clip still shows its text.

The [component gallery](../ui/design-system.md#component-gallery) shows them in the browser.

`tests/integration/motion-graphics.test.mjs` renders every frame twice, in separate browsers with one and three tabs, and compares the bytes. `cases.json` of the [visual comparison](../testing/visual-regression.md) has each component in 16:9 and 9:16, in English and in Arabic.

## Trust

Only `builtin` with `trusted` runs. It means that the code is in this repository and passed its review and its checks.

`external` and `generated` components are a part of the manifest, so that later stories (EP-25) do not need another format. They are refused twice today:

- the manifest schema refuses `trusted` for them;
- `ComponentRegistry.add` refuses everything but `builtin` and `trusted` with `untrusted_component`.

`ComponentFactory` adds its components to a registry of its own first, so the same rule holds where the React code is. None of them can be listed, placed or rendered. A story that admits one has to add the sandbox and the approval first, and then change that rule.

## On the timeline

Timeline documents have components since version 1.7.0. An instance has an ID, the name, the version and the props, and a clip on a graphics track shows it. `AddComponent` (edit command 8) adds both. A document that also has [B-roll](broll.md) is 1.8.0 and keeps its components. An instance that no clip shows any more is removed. A document stores no code and no manifest.

The older names `solid-v1` and `title-v1` of the editor presentation draw `solid@1.0.0` and `title@1.0.0`. The [render contract](rendering.md#timeline-composition-and-registered-components) checks their props as it did before the registry, so a title of an older job can hold characters that `displayText()` refuses in a new one.

## Tools

| Tool                               | Permissions                        | Does                                                                                                       |
| ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `components.list-components@1.0.0` | `project.read`                     | Lists the components of the categories in the call, with their props schema and an example                 |
| `editing.add-component@1.0.0`      | `project.read`, `timeline.propose` | Checks the component, category, duration, ratio, props and frames, and proposes one `AddComponent` command |

An interval has to show at least one frame of the timeline. `add-component` counts the frames with `firstFrameFrom` of the domain, which the render mapping uses too, and refuses an interval without one as `/endUs` with the rule `visible_frame`. A shortest duration in the manifest cannot replace this check, because it does not know the frame rate.

Both are reviewed and registered. No capability grants them and no plan format has a step for them, so no agent run can call them yet. The [security model](../security/agent-security-model.md#components) says what a later story has to add.

## Limits

- A graphics clip always starts at the beginning of its component. After a split, both halves play from the start.
- Duration, aspect ratio and visible frames are checked when the component is added. A later trim, split or change of the ratio does not check them again. The render refuses a clip that has become shorter than a frame, like every other clip.
- A font that the project chose for the role `titles` wins over `requiredFonts`.
- The [style memory](creative-memory.md) does not compare the colors of a component.
- The worker admits 128 components in one render.
