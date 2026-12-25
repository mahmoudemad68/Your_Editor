# Contact sheets (US-420)

A contact sheet is one picture with many small frames of a finished render. It lets a person or a vision model check every cut without playing the video. The render worker makes the sheets of each `TimelineV1` render after the MP4 is validated and stored.

## Which frames

| Order | Frames                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------- |
| 1     | The frame before and the frame at each cut point                                               |
| 2     | The first frame of each clip on a graphics track (a component entrance)                        |
| 3     | One frame every 5 seconds from the start; further apart in a long video, so never more than 32 |

- **Cut point.** A composition frame where a clip on a video or overlay track starts or ends. That includes the first and last clip. A cut at time 0 has no frame before it, and a cut at the end has no frame after it, so each of those has one frame.
- **Position.** Positions come from the canonical timeline in integer microseconds and the same clock that the renderers use ([rendering](rendering.md)). The render has a constant rate, so the frame rate of a source, constant or variable, has no part in them.
- **Close cuts.** Each frame appears once. A frame between two cuts lists both.
- **Captions.** Timed captions do not add frames. A frame that is chosen for another reason shows the caption that is visible at that moment.
- **Limit.** A render has at most 960 frames in 80 sheets, which is room for at least 480 cut points. Cut points take their room first, then components, then the regular frames. A group that does not fit is thinned evenly: a cut point keeps all its frames or none, and `omittedCutPoints` and `omittedComponents` count what was left out.

## Layout

The grid has 4 columns and up to 3 rows, filled in playback order. Only the last sheet can have fewer rows, and its unused cells are black. A composition that is at least as wide as it is high uses 320 × 180 pictures; a higher one uses 192 × 324. A picture is fitted into its cell and never stretched. The largest sheets are 1280 × 648 and 768 × 1080 pixels.

Below each picture is a label of 36 pixels with the time as `HH:MM:SS.mmm` and the reason: `CUT 3 BEFORE`, `CUT 3 AFTER`, `CUT 3 - 4` (between two cuts), `COMPONENT 1` or `INTERVAL`. The time is the start of the frame on the composition clock. Only the most important reason is drawn; the manifest has all of them.

## Storage

The sheets lie beside the render `renders/<renderVersion>/<project>/<job>.mp4`:

- `renders/<renderVersion>/<project>/<job>/contact-sheets/001.jpg`, `002.jpg` and so on
- `renders/<renderVersion>/<project>/<job>/contact-sheets/manifest.json`

The manifest (`ContactSheetManifestV1` in `packages/schemas`) names the job, the SHA-256 of the MP4, and the frame, time, cell and reasons of every picture. It is uploaded last, so a manifest in storage means that all its sheets are there. Uploads use the same conditional writes and checksums as the MP4.

## API

`GET /projects/:projectId/exports/:jobId/contact-sheets` has the access rules of `/download`: every member can read, a non-member gets 404, a signed-out caller gets 401, and membership is checked again after signing. The response is the manifest, with a link that is valid for 60 seconds in place of the checksum and size of each sheet. It has no storage keys as fields.

It returns 409 while the render is not completed, and also for a completed render without sheets. That is a render from before this feature, or one whose sheets could not be made.

## Failure and cancellation

The export does not depend on its sheets. They get at most 120 seconds, and never the last 15 seconds of the job's own time limit. If they fail, run out of time or the worker stops, the uploaded part is removed, the worker logs `render.contact_sheets.skipped` and the job completes. They are not tried again. A cancellation removes the sheets together with the render.

One 1080p render of 10 minutes took 18 seconds with 20 cuts (72 frames) and 63 seconds with 470 cuts (954 frames) on a busy 4-core development host. A very long and dense render on a slow worker can therefore reach the limit and have no sheets.

## FFmpeg

The coordinator reads the validated MP4 with the FFmpeg runner of `media-core`: argument arrays, local files only, a time limit for each process, and the filter policy. Samples within 250 frames of each other share one decode; others start with a seek. No filter, codec or library was added to the FFmpeg build. It has no text filter, so the worker draws the labels with a small built-in bitmap font and passes them as PNG files. The filter policy admits two new bounded forms for this: a `crop` that moves down by a fixed step for each frame, and `tpad` with a frame count of at most 20.
