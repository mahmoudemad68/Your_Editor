# Contact sheets (US-420)

A contact sheet is one picture with many small frames of a finished render. It lets a person or a vision model check every cut without playing the video. The render worker makes the sheets of a `TimelineV1` render just after its job is Completed.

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
- **Limit.** A render has at most 960 frames in 80 sheets, which is room for at least 480 cut points. Cut points take their room first, then components, then the regular frames. When a group does not fit, as many of its members as there is room for are kept, evenly spaced: a cut point keeps all its frames or none, and `omittedCutPoints` and `omittedComponents` count what was left out.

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

A missing sheet is a 409 with a closed `code`:

| `code`                       | Meaning                                                                                                                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `export_not_completed`       | The job is queued, running, failed or cancelled                                                                                                                                                          |
| `contact_sheets_unavailable` | The export is completed and has no sheets: they are still being made (at most about 2 minutes), could not be made, or the render is from before this feature. A client that polls has to stop on its own |

## Failure and cancellation

The export does not depend on its sheets. They are made after the job is committed as Completed, so an error, a timeout or even the death of the worker in this step cannot fail or repeat the export. The worker takes no other job until the sheets are finished, which takes at most 120 seconds. If they fail, run out of time or the worker stops, the uploaded part is removed and the worker logs `render.contact_sheets.skipped`. If the worker is killed, sheets without a manifest can stay in storage; the API does not show them. Sheets are not tried again.

A job that is cancelled before it completes gets no sheets. A completed job cannot be cancelled.

## Memory

`/render-work` is a memory file system, and a file counts against the container that writes it. The worker therefore never copies the finished MP4. It moves the file that the executor wrote out of the render's workspace and reads it there. What the worker adds does not grow with the size of the render: small lossless pictures, labels and sheets.

A render above 512 MiB (the limit for staged inputs) gets no sheets, with `errorCode: render_contact_sheets_too_large`. This is a second line of defence for a repeated attempt of an export, where the worker itself downloads the stored MP4 to validate it. At the highest bitrate of the `final` profile, 512 MiB is about 6 minutes.

## Cost

Nearly all of the time is H.264 decoding, on the one CPU of the coordinator. A frame can only be reached from the keyframe before it, and x264 sets one at least every 250 frames, so the cost depends on how many groups of pictures hold a sample.

Measured on 1 CPU with 1 GiB and no swap, FFmpeg 6.1.1, for two kinds of synthetic 1080p30 renders of 10 minutes at 6 Mbps (about 430 MiB):

| Cuts | Wall time and CPU seconds | Peak memory of the worker |
| ---- | ------------------------- | ------------------------- |
| 1    | 21 to 31                  | 123 MiB                   |
| 10   | 26 to 42                  | 118 MiB                   |
| 100  | 71 to 84                  | 122 MiB                   |
| 300  | 118, or over the limit    | 140 MiB                   |

So a cut every 6 seconds fits, with about a third of the time to spare. A cut every 2 seconds in 10 minutes is at the limit, and such a render, a longer one or a slower host can end without sheets.

## FFmpeg

The coordinator reads the validated MP4 with the FFmpeg and FFprobe runners of `media-core`: argument arrays, local files only, a time limit for each process, and the filter policy. FFprobe first lists the packets, without decoding, and the first bytes of each packet tell whether other frames depend on it. Then one FFmpeg process for each needed group of pictures seeks to its keyframe and decodes up to the last sample there. When all samples of a group are reference frames, the decoder leaves out the other frames; that changes no pixel of the samples. Neighbouring groups share a process when that is cheaper, and there are never more than 128 of these processes, plus one for each sheet.

No filter, codec or library was added to the FFmpeg build. It has no text filter, so the worker draws the labels with a small built-in bitmap font and passes them as PNG files. The filter policy admits two new bounded forms for this: a `crop` that moves down by a fixed step for each frame, and `tpad` with a frame count of at most 20.
