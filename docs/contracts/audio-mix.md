# Audio mix, music and loudness

US-314. The audio mix is part of the timeline: the gain of the voice, one music bed, and how the music is ducked under detected speech. A render can also bring the finished soundtrack to the loudness of a platform.

## Mix document 1.0.0

Schema: `packages/schemas/src/audio-mix-v1.schema.json`. Validation: `restoreAudioMix` in `packages/domain/src/modules/editing/audio-mix.ts`. A timeline without a mix is unchanged.

| Field                                   | Meaning                                                                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `voiceGainDb`                           | Gain of every clip outside the music track, -60 to 12 dB. A loudness target can make it a [balance](#voice-gain-under-a-loudness-target). |
| `music.trackId`, `music.gainDb`         | The audio track with the bed, and its gain, -60 to 12 dB. `music` is `null` without a bed.                                                |
| `music.fadeInUs`, `music.fadeOutUs`     | Fades at the two ends of the whole bed, not of its repetitions, at most 30 s                                                              |
| `ducking.separationDb`                  | Level of the music below the speech in every speech region, 12 to 40 dB. `ducking` is `null` without speech evidence.                     |
| `ducking.attackUs`, `ducking.releaseUs` | The music is down when speech starts, after falling for `attackUs`. It comes back up over `releaseUs`. 5 ms to 2 s or 5 s.                |
| `ducking.speech[]`                      | Up to 16 sources, each with its asset ID, source hash and the hash of the media analysis that the regions come from                       |
| `ducking.speech[].regions[]`            | Detected speech `[startUs, endUs)` in source time: ordered and disjoint, at most 700 for the whole mix                                    |

Times are integer microseconds as canonical decimal strings (ADR-008). Speech uses source time, like captions, so a later cut or move keeps the ducking on the right words.

## Commands and versions

- `AddMusic` adds the source, one audio track with the bed and the mix, or replaces the current bed.
- `SetAudioMix` changes only the mix.

Both are command version 5. Undo restores the previous timeline. A document that contains a mix has version 1.4.0: `project-v1_4`, `edit-history-v1_4` and `edit-command-v5`. Documents without one keep their earlier version, and an older version with a mix is rejected. A document that also has [font roles](font-registry.md#font-roles-us-407) has version 1.5.0, with or without a mix. One with a [zoom](zoom.md) has version 1.6.0, one with a [component](components.md) 1.7.0, one with [B-roll](broll.md) 1.8.0, and one with a [transition plugin](transitions.md) 1.9.0, whatever else it holds.

`planMusicClips` lays the bed on whole frames. `loop` repeats the used part of the source, at most 128 times, and trims the last repetition. `once` plays it one time.

## Tools

| Tool                         | Input                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| `editing.add-music@2.0.0`    | Asset, used source range, placement, `loop` or `once`, and all levels                               |
| `editing.mix-audio@2.0.0`    | All levels. Without a bed only the voice gain can change.                                           |
| `editing.select-music@1.0.0` | Moods, a tempo range and all levels. See [Music from the registry](#music-from-the-registry-us-414) |

Speech is named by asset ID, source hash and analysis hash. The caller cannot send regions. `PostgresAudioEvidence` accepts only a stored analysis that has this hash and covers the whole source, and only a music asset of the project that is validated and has sound. The analysis hash is the [recorded document hash](media-analysis.md#recorded-document-hash), the same value that captions and silence reviews use, so sources up to the 30 minute media limit can be named. Without a speech reference the music does not duck. `unanalyzedAssetIds` in the result lists the voices for which no analysis was named, so that the caller can see where music stays loud.

Version 2.0.0 has the same closed input as 1.0.0, but `voiceGainDb` means something else under a loudness target. It replaces 1.0.0, which no run was ever granted, so no stored call depends on it.

No API route offers the tools. A [revision](agent-planning.md) can use `editing.mix-audio`, and a [short-form run whose creator asked for music](#how-a-creator-gets-music) uses `editing.select-music`. No agent run is granted `editing.add-music` yet. See the [agent security model](../security/agent-security-model.md).

## Music from the registry (US-414)

`editing.select-music` chooses a track of the [asset registry](asset-registry.md) and lays it under the whole video. It gives one `AddMusic` command, so a mix, an undo and a render work as with any other bed. A bed that is already there is replaced.

| Input              | Rule                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `moods`            | 1 to 5 different values of the closed list `MUSIC_MOODS` (`packages/domain/src/modules/editing/music-selection.ts`) |
| `minBpm`, `maxBpm` | 20 to 300, both inclusive                                                                                           |
| Levels, `speech`   | As for the other two tools, without the fades                                                                       |

The caller cannot name a track, a place, a fade or a license, and cannot send text. If no track fits, the tool gives `music_no_match` and changes nothing.

### How a creator gets music

A creator picks a mood in the "Background music" field of the short-form form, or sends `targetMusicMood` in the [run request](agent-runs.md#admission-and-state). The field is empty at the start, and without a mood the run has no music: no capability, no stage and no words about it. The mood is stored with the platform and the length of the run and never changes. It gives the run the `music` capability, which grants this exact tool and version.

The [music stage](agent-planning.md#music) runs last, when the length of the video is final. Trusted code builds the call: the mood, the whole tempo range, the analysed speech of the source, and the levels of `SHORT_FORM_MUSIC` (`packages/agent-core/src/short-form.ts`). The bed is at -12 dB, or at the level that the [project remembers](creative-memory.md), and at least 18 dB below the speech. No model has a part in it.

The first saved timeline with the track adds its [credit row](#library-music-in-a-timeline). A video without a track that fits is finished without music, and the run says so.

A [revision](agent-planning.md) can change the level of the music, but it cannot add or replace a track. Its model reads a free text, and a mood in it would need a new intent, a new prompt version and an answer for a text that asks for a song by name. A new short-form run with another mood does the same without a text.

The worker that executes these runs is the controlled one. By default production has no planner and finishes no agent run, with or without music. With the [configured planner](agent-planning.md#the-configured-planner) the mood grants the same capability and the same stage.

### Choice

Only `first_party` and `curated` tracks count, because no person hears the track before it is in the video, and nobody reviewed the claims of an `untrusted` pack. The [license rules](asset-registry.md#licenses) of today apply, also to a track from before them. A track needs at least one of the moods, a tempo in the range, and enough music to fill the video: it is as long as the video, or it has a [loop](asset-registry.md#loop-of-a-track-us-414).

Of the tracks that fit, the tool takes the one with the most requested moods, then the one that repeats least, then the lowest asset ID. The same request on the same registry and the same timeline therefore gives the same track, clips and fades.

The [search by meaning](asset-registry.md#search-by-meaning-us-412) is not part of the choice. It finds a relevant track in 62% of its first five music results, it needs a queue and a model, and the moods and the tempo are exact facts of the registry.

### Length, loop and fades

- A track that is long enough is trimmed to the length of the video.
- A shorter one repeats only the loop that the registry stores for it. It plays from its start to the end of the loop and goes on at the start of the loop, so an intro is heard once and an outro never. A video starts clips on frames, and a loop seldom ends on one. The repetition starts on the next frame and skips that part of a frame in the loop, so the beat goes on exactly. The mixer joins the two with ramps of 5 ms. A cut is made only where the import has measured the sound on both sides, which is up to 200 ms behind the loop.
- A shorter one without a loop is not chosen, however well its moods fit. Its file may start or end in silence or in another part of the music, and then every repetition would be an audible break. If no other track fits either, the answer is `music_no_match`.
- The fade in lasts up to two beats. The fade out lasts about two bars and starts on a beat. Both are shorter in a short video, where together they take less than half of it.

`tests/integration/music-mix.test.mjs` measures length, loops, fades and ducking in the sound of a real render mix, at 25 and at 30000/1001 frames per second. It uses a track of the starter pack and recorded speech. It listens for holes of 50 ms on both sides of every cut. Tracks with a silent first second, a silent lead-in to the end of the loop and a rest at the cut show that the import refuses such a loop.

### Library music in a timeline

A track of the registry belongs to no project. Three rules let a timeline use one:

- The executor accepts a library track only in a command of a tool that the review marks with `libraryMusic`. `editing.add-music` cannot name one.
- Saving the timeline records the [credit of the project](asset-registry.md#credits-of-a-project-us-414). A track that was taken down after the tool chose it is not saved, and the video has no music.
- The render worker reads the file only when the project has that credit and the registry still has the asset.

The [agent context](agent-context.md) has no analysis entry for such a source, so a run that needs a transcript does not wait for the words of its music.

## Ducking

Every speech region of every used clip outside the bed is measured by itself: the music in it gets the gain that puts it `separationDb` below the speech, plus 1 dB for the encoder. Music that is quiet enough already is not changed, and speech below -60 dBFS ducks nothing. With a loudness target, the level in the finished mix counts. When two regions are too close for a release and an attack, the music moves straight from one level to the other and does not come up in between.

Two cases join regions, and the distance then holds for the joined region as a whole: more than the allowed number of regions, where the smallest gaps are closed first, and voices that overlap. A rest of less than 100 ms that a cut leaves next to another region joins it too.

## Loudness

A render job can carry `loudness`, and so can `POST` of a timeline render:

| Field             | Range     | Meaning                                   |
| ----------------- | --------- | ----------------------------------------- |
| `integratedLufs`  | -36 to -5 | Target                                    |
| `toleranceLu`     | 0.1 to 5  | Largest accepted distance from the target |
| `maxTruePeakDbtp` | -9 to 0   | Highest accepted true peak                |

The fields are those of `preset.loudness` in the platform presets (US-308). A preset plugs in by passing that object on. The caller sets the numbers: [SRS section 9](../requirements/srs.md) asks for a true peak of at most -1.5 dBTP and US-314 for -1 dBTP, and this contract does not decide between them.

`writeSoundtrack` (`packages/media-core/src/soundtrack.ts`) works on the whole soundtrack:

1. Without ducked music, `loudnorm` measures the mix in a first pass and gets the measured values in the second one. The result is encoded as AAC and measured. If it misses the goal, the pass is repeated with a corrected target, at most five times.
2. With ducked music, only the voice goes through `loudnorm`, which changes levels over time and would bring music that was mixed in before up to 8 dB closer to the speech. The music is then ducked against the finished voice. The sum gets one constant gain and a peak limiter, and the distance is measured again behind the limiter. Where it is too small, the music is ducked further, starting from the distance that the region really has. If a region is still short after four rounds, the job fails with `render_output_music_level_invalid`. The same input would give the same mix, so there is no retry.

After the encode, `validateOutput` measures the published file. It fails the job with `render_output_loudness_invalid` when the file misses the target. Sound under 400 ms or below -59 LUFS has no loudness to bring to a target, so only its peak is checked.

A payload without `loudness` keeps the levels of the timeline.

### Voice gain under a loudness target

The target sets the level of the finished sound, so a voice gain cannot make the speech louder or quieter in the file. What is left of it is the balance between voice and music:

- **Without ducked music**, `voiceGainDb` is applied before the normalization of the whole mix.
- **With ducked music**, the voice is brought to the target without `voiceGainDb`, and the music moves the other way. 6 dB lowers the music by 6 dB. -6 dB raises it by 6 dB, but never above the loudness of the voice (the target). Music that is already louder than that at `music.gainDb` is not raised. The limiter can add a few decibels to a raised balance.

The ducking still holds: under speech the music stays `separationDb` below, whatever `voiceGainDb` says. So the setting is heard between the speech, and under it only when the music is already quieter than `separationDb` asks for.

A quiet recording is brought to the target like any other. The voice counts as missing, and the music alone makes the programme, in two cases:

- It is at or below -70 LUFS, which BS.1770 treats as silence.
- It is at or below -60 LUFS, and the clips that are not turned down by 40 dB or more are silent by themselves, or there are none. A muted clip therefore stays quiet next to a clip with a silent sound track.

If the voice is at or below -60 LUFS and those other clips are a quiet recording, only they are brought to the target. The clips that were turned down keep the level they have in the timeline.

Sound under 400 ms cannot be normalized. It keeps the levels of the timeline, with `voiceGainDb` as a plain gain.

## Limits

- `editing.add-music` takes only an asset of the project. Uploads accept only video files, so that music is the sound of an uploaded video. Music of the registry comes from `editing.select-music`, after an operator has [imported a pack](asset-registry.md#import).
- The registry has no time signature and no position of the first beat. The fades assume a first beat at the start of the file, so with another track the fade out can start between two beats. The loop does not depend on it.
- The import measures the level on both sides of a loop, of both channels together. A hole in only one of them can pass. Whether the melody and the harmony fit is up to the person who reviews the pack.
- A pack can name moods outside `MUSIC_MOODS`. No request finds a track by those.
- A bed has at most 128 clips, so a very short track cannot fill a very long video and is not chosen for it.
- The preview in the browser plays no music. It is heard in a rendered preview.
- The bed does not follow later cuts: after the length of the timeline changes, add the music again.
- A soundtrack of isolated beats without sustained sound can be impossible to bring to a target below its peak limit. The job then fails instead of delivering the wrong loudness.
- Normalizing with ducked music is slow. Six mixes of 60 s of real speech took 33 to 57 s each on a busy development machine. Long programmes can therefore reach the render timeout, which is 300 s for a preview and 600 s for a final render.
