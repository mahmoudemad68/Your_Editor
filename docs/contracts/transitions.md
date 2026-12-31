# Transitions

US-403. A transition smooths or stresses the cut between two clips that touch. It is a [component](components.md) of the category `transition`, so a new one is one new folder. The timeline records the component, its props, the duration and what happens to the sound.

| Component            | Picture                                                                      | Props                                      |
| -------------------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| `crossfade@1.0.0`    | The old clip fades into the new one                                          | None                                       |
| `dip@1.0.0`          | The old clip fades to one color, and the new one comes out of it             | `color`: `black` or `white`                |
| `slide@1.0.0`        | The new clip pushes the old one out of the frame                             | `direction`: `left`, `right`, `up`, `down` |
| `zoom-through@1.0.0` | The camera moves into the old clip, and the new one comes up from its middle | None                                       |

Each lasts 0.2 s to 2 s, usually 0.5 s, and is made for all three aspect ratios.

## Place and length

- The two clips are on one video or overlay track, and the first ends where the second starts.
- The window lies half on each side of the cut, in integer microseconds. An odd microsecond goes to the second clip.
- It lasts at most half of the shorter clip. It then covers at most a quarter of each clip, so it never leaves the two clips and never meets the transition at the other end of one of them.
- A cut has at most one transition. A new one replaces the old one, also a `dissolve`.
- A timeline has at most 128 transitions of this kind.

`Timeline.restore` checks all of this, so it holds for a tool, a stored document and a render payload.

## On the timeline

```json
{
  "id": "…",
  "fromClipId": "…",
  "toClipId": "…",
  "kind": "component",
  "durationUs": "500000",
  "component": { "name": "dip", "version": "1.0.0", "props": { "color": "black" } },
  "sound": "dip"
}
```

This is a third kind of the `Transition` that a track always had. `cut` and `dissolve` keep their rules and their picture. A document with the new kind has version 1.9.0: `project-v1_9` and `edit-history-v1_9`. It can hold everything of the earlier versions, and a document without one keeps its version. No stored document changes.

`AddTransition` is edit command 10 (`edit-command-v10`). Undo restores the timeline before it.

Every later edit is allowed. When it parts the two clips or leaves one of them too short, the transition is removed in the same command, and undo brings it back. A split of the first clip hands the transition to its right half.

## Picture

`TimelineV1` draws each clip in its own range and in the window gives both pictures to the component, as `from` and `to` of [`ComponentFrame`](../../packages/components/src/factory.ts). They are finished: crop, zoom, opacity and layout are done. The component only moves, mixes or covers them.

A clip plays as long as it lasts. On the other side of the cut its last or its first frame stands still, because what lies outside a clip was cut away and must not be seen. The window takes its frames with `firstFrameFrom`, like a clip. A frame depends only on its number, and the browser preview draws the same one.

Outside the window, every frame is the one of a plain cut.

## Sound

The caller chooses `sound`, and any transition can have either.

| Sound       | Two different clips                                                                                                                                                 | One recording that goes on over the cut  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `crossfade` | Each fades over the cut, at most 100 ms on each side, and both gains add up to one. On the other side of the cut a clip plays its own sound backwards from its edge | Nothing changes, so nothing can be heard |
| `dip`       | The first clip fades out in its half of the window, and the second fades in in the other half                                                                       | The same                                 |

The backward part is what fills the blend without the sound outside a clip. It is quiet, short and never a new word. A clip next to one without sound fades in its own half. Music, ducking and the loudness target work as before. The [audio mix](audio-mix.md) makes the file, and the browser plays no other.

## Tool

`editing.add-transition@1.0.0`, in `packages/tool-sdk/src/component-tools.ts`, needs `project.read` and `timeline.propose`. It proposes one `AddTransition`. `components.list-components` with the category `transition` lists the choices.

| Input                    | Refused as                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `fromClipId`, `toClipId` | `clip`: not a clip of a video or overlay track. `/toClipId` `adjacent`: the clips do not touch in this order |
| `name`, `version`        | `/version` `component`: no transition of the registry                                                        |
| `durationUs`             | `duration`: outside the manifest. `clip_length`: over half of the shorter clip. `visible_frame`: no frame    |
| `sound`                  | The closed schema                                                                                            |
| `props`                  | The rule of the props schema, with the pointer of the field                                                  |

It is a tool of the [creative level](../security/agent-security-model.md#creativity-level) only, and no capability grants it. The [style memory](creative-memory.md) compares it with `transitionStyle`.

## Add a transition

Follow [Add a component](components.md#add-a-component) with `category: "transition"`. Use `TRANSITION_DURATION` from `manifest.ts` for the lengths, and `transitionProgress` and `smooth` from `factory.ts` for the motion. Draw `from` and `to` at most once each. `tests/integration/component-plugin.test.mjs` adds the folder [`wipe-v1`](../../tests/fixtures/component-plugin/wipe-v1) and nothing else, and places and renders it.

## Limits

- The browser mounts a clip again where a transition starts, at the cut and where it ends. Playback can flicker there for a moment. A paused frame and the export are exact.
- The style memory knows `cut` and `dissolve` only. A crossfade counts as `dissolve`, and every other transition as another style.
- A transition cannot join clips of two tracks, and it does not close a gap.
- The tool picks nothing. Whether a cut needs a transition is a question for a later planner story.
