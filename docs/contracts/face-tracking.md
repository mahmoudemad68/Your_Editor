# Face detection and tracking (US-207)

The `faces` section of [MediaAnalysis](media-analysis.md) says where faces are over time. Each track is one face that was followed without a break. The schema is unchanged; this page states what the analyzer puts into it.

A track is not a person. Nothing is recognized: the detector returns boxes, the tracker compares boxes, and no face descriptor is computed or stored. When a person leaves and comes back, or the picture cuts away and back, they get a new track. Two people who stand at the same place before and after a cut can end up in one track.

## Coordinates

| Field                       | Meaning                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| `box.x`, `box.y`            | Top-left corner, as a share of the picture's width and height                                  |
| `box.width`, `box.height`   | Size, as the same shares. The box is not empty and lies inside the picture.                    |
| `observations[].atUs`       | Source time in integer microseconds (ADR-008) of the frame that was looked at                  |
| `observations[].confidence` | Score of the detector for that frame, 0 to 1. Not a probability and not smoothed.              |
| `startUs`, `endUs`          | First observation, and one sample interval after the last one, at most the end of the source   |
| `trackId`                   | `face-1`, `face-2` and so on by first appearance. Unique in one document, not across analyses. |

**The picture is the source in display orientation**: after its rotation and with square pixels, as a player shows it. The origin is the top-left corner of the upright picture. For a phone video stored as 1920x1080 with a rotation of 90 degrees, `x` runs along the 1080 pixels of the upright 1080x1920 picture. To get source pixels, multiply by the display width and height, not by the stored width and height. [Subject tracks](subject-track.md) use the same orientation.

This holds because the analyzer reads the proxy of US-128. The proxy recipe rotates the picture upright, makes its pixels square and scales it without cropping, so a share of the proxy is the same share of the source. A proxy that still carries a rotation, or whose size differs from its stored metadata, is refused. Coordinates are rounded to 1/10,000 of the picture.

Observations are sparse. A face that is missed for up to `max_gap_us` stays in its track, and the gap stays visible as missing observations.

## How it works

1. **Input.** The verified proxy derivative, never the uploaded file. The media worker decoded and re-encoded the upload in its sandbox. The isolated analysis child downloads the proxy once from private storage into a file without a name and checks its SHA-256 before a decoder sees a byte. PyAV then decodes that same open file, restricted to one H.264 stream in an MP4 container, without other protocols. Storage that answers differently later cannot change what is decoded. A proxy has at most 1 GiB. Pictures, frames and bytes are bounded, and a frame count that differs from the container's is refused.
2. **Detection.** MediaPipe Face Detector with the BlazeFace full-range model, on sampled frames.
3. **Tracking.** IoU matching in the style of ByteTrack. Confident detections are matched to all open tracks, then weak detections to tracks seen in the sample before. Weak detections never start a track. A second box on a face that is already followed is ignored, because a turned head is often reported twice.
4. **Smoothing.** A centered, weighted mean of the box edges. It looks both ways in time, so it adds no lag.

The same proxy, settings and worker image give the same document on the CPU.

## Settings

Environment variables with the prefix `EDITAGENT_FACES_`, read by the media worker, which stores them with the job. `compose.yaml` passes the first three. They are part of the analyzer identity, so the next request for an asset analyses it again after a change.

| Setting                | Default   | Why                                                                                                                                                         |
| ---------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SAMPLES_PER_SECOND`   | 5         | 1 to 10. The two-speaker fixture keeps its tracks at 2, 5 and 10. 5 leaves room for faster movement, and a 10-minute video takes about 45 s on two CPUs.    |
| `DEVICE`               | `cpu`     | `gpu` uses the GPU delegate of MediaPipe. It fails when there is no GPU and does not fall back. No GPU run has been measured.                               |
| `TIMEOUT_MS`           | 1,200,000 | Deadline of the job, counted from its creation. At most 1,800,000.                                                                                          |
| `DETECTION_CONFIDENCE` | 0.3       | Lowest score that can continue a track                                                                                                                      |
| `START_CONFIDENCE`     | 0.5       | Lowest score that can start a track. 0.6 broke tracks after a gap.                                                                                          |
| `MIN_IOU`              | 0.2       | Overlap with the predicted box. Low, because a head can move by a good part of its width between two samples.                                               |
| `MAX_GAP_US`           | 1,000,000 | Covers a turn of the head or a hand before the face. It equals the longest loss that reframing bridges. A longer gap raises the risk of joining two people. |
| `MIN_OBSERVATIONS`     | 5         | Drops flickers. A face seen in fewer samples, one second at the default rate, gives no track.                                                               |
| `SMOOTHING_US`         | 300,000   | Uses the direct neighbours at 5 samples per second. 0 turns it off.                                                                                         |

## Limits

- At most 128 tracks and 45,000 observations. Above that the shortest tracks are dropped, and the receipt records how many (`droppedTracks`). The schema allows 108,000 observations, but the agent context refuses a document of that size.
- At most 32 faces for each frame, and 30 minutes of source.
- The model card gives a range of about 5 m, faces of at least 5% of the picture's side, and a tilt of up to 45 degrees. Smaller and more tilted faces can be missed.
- The detector has false positives. In a 10-minute interview, 8 of 42 tracks were a hand with a microphone, each at most 18 samples long with a mean confidence of at most 0.54. A consumer should prefer long tracks with a high confidence.
- Shot boundaries are not detected. A cut normally ends a track because the boxes do not overlap.
- An empty `tracks` list is a result: no face was followed. `not_available` means that no analysis ran, for example because the source has no proxy.

## Jobs

`analysis.faces.v1` on the queue `media-analysis-v1-faces`, with the job, receipt, retry and reuse rules of the [other analyzers](transcription-analysis.md). A video without sound gets this one job. An asset without a proxy gets none, and its other sections are not affected.

**Faces do not change the evidence pin.** Every section is shown as soon as its job ends. Captions, silence edits, ducking and agent runs pin the [sections they use](media-analysis.md#recorded-document-hash), and faces are not among them. Work that started while the faces job was running, or before a retry of it, keeps its evidence.

A failure of the detector does not affect other sections. The section fails with one of the [fixed reasons](analysis-failure-reasons.md): a damaged proxy or one with unexpected properties is `invalid_input`, a missed deadline is `timeout`, and a missing or changed model or runtime is `analyzer_unavailable`.

An asset that was analysed before US-207 keeps its document. The next analysis request for it adds the faces and keeps its schema version and its pin. There is no backfill.

Deploy the AI worker before or together with the media worker. An older AI worker does not consume the new queue, and the faces would fail at the deadline.

The proxy is staged in the directory of `EDITAGENT_ANALYSIS_SCRATCH`, or in the job workspace if that is not set. `compose.yaml` sets it to a volume, because `/tmp` of the container is smaller than the largest proxy. A full disk fails the attempt as `unavailable`, and the job is tried again.

## Model and runtime

The build of the image fetches these files and checks their SHA-256. The worker checks them again when it starts and when a job loads them. Nothing is downloaded while a job runs. The pins are in `workers/ai-worker/src/editagent_ai_worker/infrastructure/face_model.py`; locally, run `pnpm faces:setup`.

| Part      | Version                | License    | Notes                                                                                                                                                                                                                                                                                                          |
| --------- | ---------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BlazeFace | full range, float16, 1 | Apache-2.0 | `https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite`, 1,083,786 bytes, SHA-256 `3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b`                                                                                      |
| MediaPipe | 0.10.33                | Apache-2.0 | Later releases contain network code, and 1.x reports usage to Google. Do not upgrade without checking that. The wheel contains parts of OpenCV 4.10.0, which a software bill of materials does not list; see the [inventory](../operations/supply-chain-security.md#components-that-the-scanners-do-not-list). |
| absl-py   | 2.5.1                  | Apache-2.0 | The only other new Python package. OpenCV, Matplotlib and sounddevice are excluded; MediaPipe only needs them for drawing and audio.                                                                                                                                                                           |
| libglvnd  | 1.7.0-1+b2             | MIT        | Three dispatch libraries from Debian that MediaPipe links to, also on the CPU. They are not installed in the system. Needs glibc 2.38 and x86-64.                                                                                                                                                              |

The model card excludes surveillance and the identification of people. This analyzer does neither.

## Results

Measured on two CPUs with the default settings. The fixtures and their origin are in [tests/fixtures/faces](../../tests/fixtures/faces/README.md).

| Case                              | Result                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Two speakers, 12 s                | Two tracks, no identity switch, no break, every sample covered, at 2, 5 and 10 samples per second                  |
| One speaker, 8 s                  | One track, 40 of 40 samples                                                                                        |
| Phone video, rotated by 90 or 270 | One track, 20 of 20 samples, at the same place as in the upright recording                                         |
| Interview with cuts, 10 minutes   | 44.9 to 46.9 s including decoding, about 148 MB of memory. 34 real tracks, one for each face and shot, and 8 false |

The fixtures are short and show few people. They prove that tracking works, not how often it fails on user footage. The time on a GPU is not measured.
