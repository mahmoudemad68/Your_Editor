# Creator-reviewed silence removal

US-223. The application proposes silences, a creator reviews them, and only the silences the
creator confirms are cut. Owner decision of 2026-12-24.

**This is not automatic silence removal.** [CP2](../evaluation/CP2_SILENCE_QUALIFICATION.md) is
`NOT_MET` and still governs every automatic caller: `assertSafeAutomaticSilenceRemoval` refuses
each non-empty request, the agent planner refuses silence under any label, and `remove_silences`
grants an agent run nothing. The reviewed mode does not call, change or relax any of these. It
makes no accuracy claim: a proposed range is quiet by measurement, and quiet speech or music can be
quiet too. That is why a person listens and confirms.

## Routes

All are under `/projects/{projectId}/timelines/{timelineId}/silence-removals`. Times are decimal
strings of integer microseconds, half open ([ADR-008](../architecture/adr/008-integer-time.md)).

| Route                                  | Role           | Effect                                          |
| -------------------------------------- | -------------- | ----------------------------------------------- |
| `GET /proposal?clipId=…[&paddingUs=…]` | Any member     | Proposed cuts of one clip. Changes nothing      |
| `POST /`                               | Owner, Editor  | Removes the confirmed cuts as one undoable edit |
| `POST /{commandId}/undo`               | The same actor | Restores the timeline exactly                   |
| `GET /`                                | Any member     | The latest 100 confirmed edits, newest first    |

A signed-out caller gets 401, a cookie mutation without its CSRF token 403, a Viewer who tries to
edit 403, and a non-member 404.

### Proposal

`paddingUs` is the sound that stays at each end of a silence and around speech: 50,000 to 1,000,000,
default 100,000. The lower limit is the CP2 word padding.

```json
{
  "mode": "creator-reviewed",
  "timelineId": "…",
  "clipId": "…",
  "stateSha256": "…",
  "analysisSha256": "…",
  "paddingUs": "100000",
  "cuts": [
    {
      "id": "<sha256>",
      "timeline": { "startUs": "2120000", "endUs": "3880000" },
      "source": { "startUs": "2120000", "endUs": "3880000" },
      "silence": { "startUs": "2000000", "endUs": "4000000" },
      "loudestRmsDbfs": -70
    }
  ],
  "remaining": 0
}
```

- `timeline` is what the edit removes, in the time of the timeline version `stateSha256`, before any
  cut moves later content. Use it for the preview. `source` is the same cut in the source media, and
  `silence` the measured silence around it.
- `loudestRmsDbfs` is the loudest point of the energy curve inside the cut, or null. It is a level,
  not a confidence. The detector has no calibrated confidence, so none is reported.
- `remaining` counts later silences of the clip that do not fit one edit of 100 cuts. After the edit
  they are in the last piece of the clip, and a proposal for that piece returns them.
- An empty `cuts` list means that nothing can be removed safely.

A review covers one clip, because one `RemoveRanges` command cuts one clip. A timeline that was split
needs one review for each clip. The cut ripples through every track.

The same timeline version, analysis, clip and padding always give the same cuts and IDs. An ID is a
hash over all of them, so it is worthless in any other proposal.

How a cut is derived:

1. Take the silences measured by `ffmpeg-audio` `us204-v1`. No other producer counts, and the
   absence of speech is not silence.
2. Keep `paddingUs` at each end. A silence that reaches the clip edge is cut up to the edge.
3. Keep every transcript word and every detected speech region with `paddingUs` around it, also a
   word beyond the clip edge. A silence with speech inside is split.
4. Drop what is shorter than 100,000 µs.
5. Plan with the US-309 planner. It moves both ends inward to the frame grid and drops a cut that
   would leave a piece shorter than 100,000 µs on any media track. See
   [Frame error](#frame-error).
6. Check the final frames again: inside one measured silence, outside all padded speech.

#### Frame error

A cut is almost always a little shorter than the padded silence. The difference always stays in the
video as extra silence. It never cuts into the padding or into speech.

The start moves to the next frame, which costs less than one frame. The length is then rounded down
to a whole number of steps. A step is the shortest run of frames that lasts a whole number of
microseconds: one frame at 25 and 50 fps, three at 24, 30 and 60 fps. Rounding costs less than one
step. Together, for each cut:

| Frame rate    | Worst case          | Measured worst case  |
| ------------- | ------------------- | -------------------- |
| 30 fps        | just under 4 frames | about 131 ms         |
| 24 fps        | just under 4 frames | about 166 ms         |
| 25 and 50 fps | just under 2 frames | about 80 ms (25 fps) |

The average is about half of that, and the differences of several cuts add up. A client must
therefore show the `timeline` range of each cut and the `removedUs` of the answer, and must not
compute a duration from the silence and the padding.

#### Analysis pin

`analysisSha256` is the SHA-256 of the canonical JSON of the stored analysis without its scenes, faces
and objects, which no silence review uses. It equals the hash that captions and agent runs use for the same document, but it has no size limit of its own: a
30 minute analysis is about 3 MB, and `contentHash` of the Tool SDK refuses more than 1 MiB. The
schema of the analysis bounds the document. A request uses the pin that was
[recorded when the analysis was written](media-analysis.md#recorded-document-hash).

### Confirmation

```json
{
  "requestId": "<uuid v7>",
  "stateSha256": "…",
  "analysisSha256": "…",
  "clipId": "…",
  "paddingUs": "100000",
  "confirmedIds": ["<id>", "<id>"]
}
```

Copy the pins from the proposal and send the IDs the creator left selected, 1 to 100. The body is
closed: there is no field for a time, and an unknown field is refused. The server locks the timeline
and the caller's membership, derives the proposal again from the locked timeline and the current
analysis, and applies one `RemoveRanges` command (command version 3) that removes exactly the
confirmed cuts. If it would remove anything else, it applies nothing.

The answer is the new `timeline` and `stateSha256`, the `commandId`, `cutCount` and `removedUs`.
Render it with the existing `POST /timelines/{timelineId}/render`; there is no separate render path.

Sending the same request again with the same `requestId` returns the same edit and applies nothing
twice. Its `timeline` is then the current one.

### Errors

Every 409 of these routes has a closed `code`:

| `code`                   | Meaning                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `stale_proposal`         | The timeline, its analysis or the caller's access changed since the review. Propose again |
| `request_reused`         | This `requestId` belongs to another confirmation, or to one that has been undone          |
| `analysis_unavailable`   | No current analysis of a validated source                                                 |
| `silence_not_measured`   | The analysis has no completed silence measurement from the acoustic producer              |
| `transcript_unavailable` | No completed transcript. Without one nothing protects words, so nothing is proposed       |
| `not_undoable`           | Undo only: not the caller's own edit, already undone, or no longer the latest change      |

An ID that the current proposal does not contain, a padding out of range and a malformed body are 400.

### Web app

The browser reaches these routes under `/api/projects/{projectId}/editor/{timelineId}/silence-removals`.
The web server allows only the four routes, rebuilds the query from checked values, and returns a
closed view of each answer. It drops `confirmedIds` from the history. Of an error body it passes on
only a known closed `code`; a 409 without one reaches the browser without a code and is shown as a
changed timeline.

#### Listening to a cut

The proxy of a video has no sound, so the web app plays it next to the speech that US-128 extracted
from the same source (`asr`, 16 kHz mono). Two requests serve one audition.

`GET /projects/{projectId}/media/{mediaAssetId}/preview?speechAudio=true` tells whether the source
can be heard:

- The answer then has `speechAudio: { available, picture }`. Without the parameter the field is
  absent. Any other value is 400.
- `available` is true when a usable `asr` file is stored with its recorded size. Usable means that
  its row names the current bytes and the current duration of the source, and a derivation version
  that the API knows (`us128-v1`), because the file is cut by time. The newest usable file counts.
- `picture: { originUs, endUs }` is where the proxy's picture lies on the timeline of the speech, in
  source time. It is null unless the [inspection proved it](media-inspection-jobs.md#picture-timing)
  for the current bytes and for the presets that made both files.

`GET /projects/{projectId}/media/{mediaAssetId}/speech?startUs=…&endUs=…` answers with the sound:

- The answer is a complete WAV file that holds the samples in `[startUs, endUs)` and no others. A
  sample belongs to the range when its time is not before `startUs` and is before `endUs`. If the
  range ends with the source, its last sample can be missing, because the extraction rounds the
  length.
- Times are canonical decimal microseconds. An empty range, or one longer than 300 seconds, is 400.
- A range outside the source, or a source without usable speech, is 404. The same rule as for
  `available` decides which file is usable, and no other file is looked up or read. A storage
  failure, or an answer of the storage that is not exactly the range that was asked for, is 502.
- The answer is `private, no-store`. No link to the speech file leaves the server.
- A user may ask for 60 ranges a minute and have 3 requests open; 8 may be open for all users
  together. Above that the answer is 429 with `Retry-After` in seconds, after the membership check
  and before the storage is asked. A request takes its place only if it is still open, and keeps it
  until its caller has the whole answer, disconnects or gets an error, and for 30 seconds at most,
  counted from the start. Closing gives the place back at once, also while the database or the
  storage is still at work. What they return then is dropped, and nothing more is asked. The
  counters are in the memory of one API process, like the [limit on undo and
  redo](timeline-versions.md#rate-limit).
- A lookup in the database cannot be called back. At most 8 of them may be unsettled, closed requests
  included. Above that the answer is 503, not 429. A lookup has the time that its request has left, and
  never more than the limits of the pool.

Any member may use both. Membership and the asset are checked on every request, before anything is
looked up, signed or read. The caller names a Project, a MediaAsset and two times, never an object.

The player maps `timeline` of the cut into the clip and plays it only if the result equals `source`,
and only if `picture` is present and covers the whole cut. It then subtracts `originUs` from source
time to place the proxy. The sound ends by itself at `endUs`, because the file has nothing more. The
picture stops on the last proxy frame that starts before `endUs`.

The sound is the clock, but it never passes the picture on the screen:

- The proof is a frame that the browser reports as shown (`requestVideoFrameCallback`), with a higher
  count and a later time than the one before it. The clock of the picture proves nothing: it can run
  on while the screen stands still. After every start, seek and stall the proof begins again.
- The sound begins about one frame behind the picture, and stops shortly before the end of the last
  frame that was shown. No event and no further report is needed for that. So what starts together
  in the source is on both sides of a stall, or on neither.
- A picture that gets too far ahead waits for the sound, also while the browser opens the sound
  device. A picture that runs out of data stops before it is empty, and goes on with a second of
  data.
- Neither is ever moved ahead to catch up with the other. If the browser leaves out frames, or shows
  no new one for 250 ms, the picture is moved back to where the sound is.
- A wait of more than 250 ms is shown as loading, and one of 20 seconds as a failure with a retry.
- The cut is over when the sound has ended and the last frame was shown too.
- A browser that does not report frames plays no cut. The row says so and offers a retry.
- A hidden page and a page that is left stop the cut. It plays again only on request.
- While a cut plays, the playhead moves and the written times stay. They are drawn when the cut is
  over, because drawing text for every frame costs a slow computer frames of the picture.

A cut that loads, is blocked by the browser, fails, has no speech, has no proven or no complete
picture, cannot prove what it shows, or is longer than one answer says so in its row. It is never
played as silence.

Known limits:

- What is heard is a reference for speech: one channel, nothing above 8 kHz, before any edit. Stereo
  content can cancel in the mix to mono. The composition preview stays silent.
- A source that was inspected before this evidence existed cannot be heard until its inspection runs
  again. See [Picture timing](media-inspection-jobs.md#picture-timing).
- While the page itself is blocked, nothing can stop the picture or the sound. The picture can run past
  `endUs` until the page responds, and then returns to the last frame of the cut. The sound cannot run
  past `endUs`.
- Chrome goes on with about 70 ms of sound after it was told to pause, and is heard about as much later
  than it was told to play. A tone that starts in that time is heard before a stall, and its picture
  after it. The first sound after a start or a stall can be that much late.
- What a browser shows and does not report counts as not shown. The sound waits, and the picture shows
  that part again together with the sound.
- A browser can leave out single frames when the computer is too slow to draw them, also while the
  picture and the sound are together.
- The ordinary source preview does not use `originUs`.

### Version history

[Undo, redo and restore](timeline-versions.md#undo-redo-and-restore) of the timeline reach a confirmed
edit too, with the same rule: only the actor who confirmed it can revert it or bring it back, also when
later changes lie on top. Everyone else gets 409 `not_undoable` or `not_redoable`.

## Record

`editing_silence_commands` (migration `0031`) holds one row for each confirmed edit, written in the
same transaction as the timeline: the actor, the time, the request, the hashes before and after, the
command with its inverse, and a `confirmation` with `mode: "creator-reviewed"`, the clip, the
padding, the source and analysis hashes, and the ID and range of each confirmed cut. An undo sets the
status and the time and keeps the row. The version history does the same when its actor goes back past
the edit, and clears both when they bring it back, so `committed` means that the cut is in effect. The history route returns the IDs, counts, status and whether
the caller can undo, and names no actor, like the caption history.

The record shows that a signed-in Owner or Editor sent the confirmation. The server cannot see
whether that person listened first; the client has to present each cut before it sends its ID.

## Agents

No tool, agent run, job or worker reaches these routes or their use case. See
[Silence review is not a tool](../security/agent-security-model.md#silence-review-is-not-a-tool).
