# Silence review fixture

`speech-gaps.mp4` is the input of the US-225 end-to-end test: real speech with two known silences,
over an FFmpeg test pattern. 10.2 seconds, 30 fps, 320×180.

| Source time    | Content                                                               |
| -------------- | --------------------------------------------------------------------- |
| 0 – 1.595 s    | "for some time to come"                                               |
| 1.595 – 3.4 s  | Digital silence                                                       |
| 3.4 – 7.695 s  | "I think about these past two decades and how far Wikipedia has come" |
| 7.695 – 10.2 s | Digital silence, up to the end                                        |

The video is not committed. `generate.mjs` assembles it at test time, as the graduation and caption
proofs do with their sources, from [`../asr/en.wav`](../asr/manifest.json). That sample is CC0-1.0
and its hash is checked first. No other media is used and nothing is downloaded.

```sh
node tests/fixtures/silence/generate.mjs /tmp/speech-gaps.mp4
```

`manifest.json` holds the expected result of a review with the default padding of 100 ms:

- **`words`**: the 18 words that the pinned Small model hears, in lower case without punctuation. The
  edited video must still contain all of them.
- **`expectedDurationUs`**: 6.7 s. It is not 10.2 s minus the gaps and their padding, which is 6.2 s.
  The speech detector holds a region for about 140 ms beyond the audible sound, the contract keeps
  another 100 ms around each region, and each cut is then rounded inward to a step of three frames.
- **`toleranceFrames`**: the result must be less than 4 frames (133 ms) from that value, the frame
  error in [silence-review.md](../../../docs/contracts/silence-review.md#frame-error). One cut that
  moves by one step (100 ms) still passes. A missing cut does not.

A new model or detector can change these values. Measure them again. Do not widen the tolerance.
