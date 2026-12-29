# Zoom and punch-in

US-311. `editing.add-zoom` adds one zoom to a picture clip. The zoom is planned once, stored on the timeline with the requested intensity, and shown by the Remotion renderer. It detects nothing: it reads a persisted [subject track](subject-track.md) when the call names one.

**Nothing produces a subject track yet.** [Face tracks](face-tracking.md) exist, but nothing turns one into a subject track. Until something does, a caller can only zoom at a point or at the center of the frame, and nothing then checks where a face is.

## One zoom

Schema: `packages/schemas/src/zoom-v1.schema.json`. Code: `packages/domain/src/modules/editing/zoom.ts` and `zoom-plan.ts`.

| Field                   | Meaning                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `startUs`, `endUs`      | Half-open range in source time, at least 0.1 s. The frame is unchanged outside it.                                             |
| `easeInUs`, `easeOutUs` | Length of the move in from the start and of the move out up to the end. 0 is a cut, so a hard punch-in has 0 for both.         |
| `easing`                | `linear`, `ease-in`, `ease-out` or `ease-in-out` (cubic). The move out is the mirror image of the move in.                     |
| `intensity`             | Requested magnification, 1.01 to 3                                                                                             |
| `window`                | The planned part of the frame that fills the frame at the peak, in millionths of the frame. The magnification is 1 / its size. |

Positions refer to the visible frame, after the crop path. No easing overshoots, so every window on the way contains the planned one.

## Anchor and subject

- The anchor is the given point, else the center of the subject, else the center of the frame. It keeps its place on the screen unless the subject or the edge of the frame needs another one.
- With a track, the window always holds the subject box and a margin of 2% of the frame, also when a point is given. When the box needs more room, the zoom is weaker than the intensity. When less than a 1% zoom would be left, the call is refused.
- **A subject that moves during a zoom:** the window stands still for the whole zoom and holds everything that the subject covers of the frame from `startUs` to `endUs`. A moving subject therefore makes the zoom weaker. It does not leave the picture, and the noise of a detector cannot shake the picture. Boxes and crop paths are linear between their keyframes, so the extremes are exact and not sampled.
- Observations below a confidence of 0.5 are ignored, as in reframing. A part of the subject that is already outside the frame before the zoom stays outside.

## With reframing

The crop path is applied first, and the zoom magnifies the cropped frame. Inside a crop that follows the subject, the subject moves little, so the zoom can reach its intensity. A blurred background is magnified with its picture. Captions and graphics are other tracks and keep their size.

`ReframeTimeline` is refused while the timeline has a zoom, because a zoom is planned for what the old frame shows. Reframe first.

## Storage and versions

A zoom is an effect of kind `zoom` on a video or overlay clip. A clip can have several that do not overlap, and a timeline at most 500. Moving, trimming and splitting a clip does not change what is shown. A zoom that a cut leaves completely outside its clip is removed with it, and undo restores it.

The command `AddZoom` has `schemaVersion` 7. A document that contains a zoom has version 1.6.0: `project-v1_6`, `edit-history-v1_6` and `edit-command-v7`. Documents without a zoom keep their earlier version, and an older version with a zoom is rejected. A 1.6.0 document may also hold an [audio mix](audio-mix.md) and [font roles](font-registry.md#font-roles-us-407). An undo that removes the last zoom gives back the document of the earlier version.

## Rendering

The renderer evaluates the zoom at the integer source time of each composition frame, in the same composition for the preview and the final profile. The two therefore show the same picture at different sizes. A clip with a zoom always renders with Remotion. The FFmpeg renderer refuses it with `UnsupportedRenderFeatureError`.

`workers/render-worker/src/infrastructure/zoom.test.ts` lays the real composition out without a browser at the start, the middle and the end of a zoom. `tools/render/integration.mjs` measures the pixels of a rendered zoom on a tracked crop, and runs in CI only. The same job draws a caption in a project font, which has to keep its place and size, and plays music that is ducked under a voice.

## Tool

`editing.add-zoom@1.0.0` takes a clip ID, the range, the two move lengths, the easing, the intensity, at most one subject (asset ID, source hash, track hash) and an optional point in thousandths of the frame. The subject has to be of the source that the clip shows. The tool returns a proposal with one command and the hash of the timeline it was made for.

No API route offers the tool and no agent run is granted it. The [agent security model](../security/agent-security-model.md#zoom) gives the reasons.

## Limits

- No command changes or removes one zoom. Undo is the only way back.
- A replaced or inserted clip has no zoom.
- A zoom magnifies the pixels of the rendered crop. It does not check whether the source has enough of them.
