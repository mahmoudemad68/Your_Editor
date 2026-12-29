# Subject track and auto-reframing

US-310. A subject track says where one subject is in a source video. `editing.reframe-video` turns it into a crop path, stores the path on the timeline, and the Remotion renderer shows it.

**Nothing produces a subject track yet.** [Face tracks](face-tracking.md) (US-207) are in the media analysis, but nobody chooses the subject among them and no `SubjectTrackReader` exists. Until then a caller can only reframe without a subject, and no crop path has been measured on real faces.

## Subject track 1.0.0

Schema: `packages/schemas/src/subject-track-v1.schema.json`. Validation: `parseSubjectTrack` in `packages/domain/src/modules/editing/subject-track.ts`.

| Field                          | Meaning                                                                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                | `"1.0.0"`                                                                                                                                                           |
| `assetId`, `sourceSha256`      | The source the track was made from                                                                                                                                  |
| `sourceDurationUs`             | Duration of that source, at most one hour                                                                                                                           |
| `width`, `height`              | Display size of the source in square pixels, after rotation                                                                                                         |
| `producer`                     | Name and version of the detector, at most 128 characters each                                                                                                       |
| `segments[]`                   | Ranges `[startUs, endUs)` in which the subject is visible: ordered, disjoint, at most 4,096. Outside them there is no subject. No segments means no subject at all. |
| `segments[].observations[]`    | At least one for each segment and at most 108,000 in total, with increasing `atUs` inside the segment                                                               |
| `observations[].x, y`          | Top-left corner of the box, in the pixels of `width` and `height`                                                                                                   |
| `observations[].width, height` | Size of the box. The box is not empty and lies inside the picture.                                                                                                  |
| `observations[].confidence`    | 0 to 1                                                                                                                                                              |

Times are integer microseconds in source time, as canonical decimal strings (ADR-008). Observations can be one for each frame or sparser. Between two of them the box moves linearly; before the first and after the last it stands still.

The content is untrusted. Unknown fields, numbers that are not finite, boxes outside the picture, unordered times and documents above a limit are rejected as a whole.

### What a producer has to provide

- One track with one chosen subject for each source. Choosing the speaker among several faces is not part of reframing.
- Boxes clipped to the picture, in display orientation. `FaceAnalysis` in the media analysis has normalized boxes; multiply them by the display size.
- A range without a face as a gap between segments, not as a box with a low confidence. Observations below 0.5 are ignored.
- Boxes that belong to the same subject. There is no outlier filter for a box that jumps to another face for a few frames.
- An implementation of `SubjectTrackReader` (`packages/tool-sdk/src/subject-evidence.ts`). It checks that the asset still has the given source hash and the stored document the given track hash, and returns the display size from the media inspection. The tool compares the track with that size and with the source of the timeline.

## Crop path

`planReframe` computes one path for each clip, so every clip boundary is a reset. Shots inside a clip are not detected. Defaults are in `REFRAME_MOTION`; lengths are shares of the crop window.

1. The window is the largest one of the target ratio inside the source. It moves along one axis and never leaves the picture.
2. Ranges with a subject: a loss of at most 1 s is bridged, and an appearance shorter than 0.5 s is dropped. Every range starts at its own subject position without a pan.
3. A One Euro filter smooths the center and the size of the box. Compared with a Kalman filter it needs no motion or noise model of a detector that does not exist yet, and it lags less behind a subject that moves.
4. The window rests while the subject is within 15% of its center and at least 5% away from its edge. It then follows, at most one window per second.
5. It cannot reverse its direction for 0.7 s, and a centered average of 0.4 s eases pans in and out. A path with more than 0.5% of back-and-forth movement within 0.3 s is refused.
6. The path is reduced to the keyframes that reproduce it within 0.1% of the window. Long paths accept up to 2%; a path that still does not fit is refused. When the clips of a timeline together exceed its limit, the largest paths become coarser first. A coarser path with too much jitter is not used.

A subject that keeps moving faster than the maximum pan speed (about 600 px/s in a 1080p source for 9:16) leaves the frame.

Ranges without a subject use the chosen fallback: `center`, a fixed center crop, or `blur`, the whole picture over a blurred and dimmed copy that fills the frame.

## Storage

The path is an effect of kind `reframe` on a video or overlay clip. Its value is `packages/schemas/src/reframe-v1.schema.json`. Keyframe times are source time, the clock of `inPoint` and `outPoint`, so moving, trimming and splitting a clip does not change what is shown. The path always covers the source range of its clip. The renderer reads it at the integer time of each composition frame, so a change at the time of a frame shows on that frame.

The command `ReframeTimeline` (`schemaVersion` 4) sets the composition to 1080x1920, 1080x1080 or 1920x1080 and replaces the path of every picture clip. Undo restores the previous timeline. No other command can add a path. Limits are 2,000 segments and keyframes for each clip and 8,000 for each timeline.

A document that contains a path has version 1.3.0: `project-v1_3`, `edit-history-v1_3` and `edit-command-v4`. Documents without one keep their earlier version, and an older version with a path is rejected.

There is no migration step. Each document gets the oldest version that can hold its content, so adding a path to a 1.1.0 timeline with captions makes it 1.3.0 directly. Command version 3 and history version 1.2.0 belong to range removal (US-309). A history with a range removal and a path is 1.3.0, whichever came first. No project version 1.2.0 is written.

## Tool

`editing.reframe-video@1.0.0` takes `aspectRatio` (`9:16`, `1:1`, `16:9`), `noSubject` (`center-crop`, `blurred-background`) and up to 16 `subjects`, each an asset ID, its source hash and a track hash. It returns a proposal with one command. It detects nothing and renders nothing. See the [agent security model](../security/agent-security-model.md) for its permissions.

No API route offers the tool. A short-form agent run (US-308) is granted it and calls it without a subject, because nothing produces a track yet. See [short-form runs](agent-planning.md#short-form-runs-us-308).

## Limits

- Timed captions have a style for one orientation. Reframing a timeline to another orientation is refused while it has such captions; reframe first, then add captions.
- A timeline with a [zoom](zoom.md) cannot be reframed. Reframe first, then zoom.
- A clip inserted after reframing has no path and is shown letterboxed until the timeline is reframed again.
- The FFmpeg renderer has no crop paths. A timeline with a path always renders with Remotion, and the FFmpeg renderer refuses it with `UnsupportedRenderFeatureError`.
