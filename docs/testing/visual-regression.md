# Visual regression of renders

`pnpm render:visual` compares frames of the real render proof with reference frames in
[`tools/render/visual-baselines/`](../../tools/render/visual-baselines). CI runs it in the
`real production render` job after `pnpm render:test`, so the required `ci` check needs it (US-425).

## What is compared

`cases.json` lists every timeline and fixture render of the proof, with the times of its frames in
integer microseconds (ADR-008). A time selects the frame that is on screen then. All frames of a case
are side by side in one PNG, in the order of the times. `components` in the same file names, for each
React component and each folder in `packages/components/src/plugins`, the cases that draw it.

These fail the comparison, so nothing is left out silently:

- a render of the proof without a case, or a case without a render;
- a case without a reference, or a reference without a case;
- a run of the proof that did not finish.

A unit test also fails when a component has no case. Output of the FFmpeg edit tools (crop, resize,
speed and so on) is not a render of a timeline and is not compared here. Image clips have no case,
because the proof has no image source: uploads only admit video.

## Limits

`LIMITS` in [`visual-diff.mjs`](../../tools/render/visual-diff.mjs) holds the limits. The distance of
two colors is measured in YIQ, which weighs brightness above hue. It is 0 for the same color and 1 for
black against white. A frame fails when one of these is true:

| Check          | Limit                                                                                                  | Finds                                  |
| -------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Changed pixels | A quarter of the shorter side of the frame, counting pixels that moved more than 0.15 (38 gray levels) | A thin line, moved text, another glyph |
| Block shift    | The mean color of one 8 × 8 block moved more than 0.05 (13 gray levels)                                | A faint new color of an area           |
| Size           | Any difference                                                                                         | Another output size                    |

A line of one pixel across the whole frame fails when it differs from the picture by more than about
40 gray levels. A fainter thin line, or one shorter than a quarter of the shorter side, can pass.

An H.264 encoder run with the same content passes up to CRF 23, for the presets `fast`, `veryfast` and
`medium` and for one or four threads. The final profile uses CRF 18. Sixteen decoded renders that were
encoded a second time gave these largest values:

| Second encoder run | Changed pixels, share of the limit | Block shift | Result                 |
| ------------------ | ---------------------------------- | ----------- | ---------------------- |
| CRF 18             | 1%                                 | 0.022       | all pass               |
| CRF 23             | 27%                                | 0.039       | all pass               |
| CRF 28             | above the limit                    | 0.055       | detailed pictures fail |

The whole set was also rendered with two and with four CPUs: 381 of 384 frames were identical, and the
other three stayed within a fifth of the pixel limit and a block shift of 0.031.

`tests/integration/visual-regression.test.mjs` proves both directions on the committed references: it
adds a line of one pixel, before and after encoding, and it encodes the unchanged frame again. It needs
FFmpeg but no Docker, and runs in the `repository checks` job.

## Read a failure

The log names each failed case, the time of the frame and the measured values. The run also has the
artifact `visual-differences-<sha>`, kept for 14 days, with a folder for each failed case:

- `expected.png`: the reference;
- `actual.png`: the frames of this run;
- `difference.png`: changed pixels in red and shifted blocks in orange, on a pale copy. An unchanged
  frame of a failed case is white.

First decide whether the change is intended. If it is not, repair the component. Many failed cases at
once usually have one cause, such as a new Chromium, Remotion, FFmpeg or font version.

## Update the references

The production containers in CI are the only source of references. Another machine smooths text in
another way even with the same Chromium and fonts, so a local render, with or without Docker, never
becomes a reference. The update command enforces this: it takes frames only from a folder whose
`report.json` names a CI run, and it refuses to run in CI. So a reference changes only through a commit
in a pull request.

1. Push the change and let `real production render` fail. Read the differences as above. Stop if one is
   not intended.
2. Take the frames from the artifact of that run:

   ```sh
   gh run download <run id> --name visual-differences-<sha> --dir .local/visual-differences
   pnpm render:visual:update --from .local/visual-differences
   ```

   This copies `actual.png` byte for byte over the references that no longer match, prints the SHA-256
   of each and the run, and removes references without a case. Add labels to adopt just those cases:
   `pnpm render:visual:update --from .local/visual-differences word-captions`.

3. Look at every changed PNG yourself, then commit them with the change that caused them. Say in the pull
   request why the picture changed, and add the run to [Adopted references](#adopted-references). GitHub
   shows both versions of a PNG in the diff.

The reviewer opens each image in the pull request, and can compare it with the artifact while that
exists. A reference that changed without an explanation is a finding. The run in `report.json` prevents
mistakes. It does not prove the origin, because a file can be edited.

## Add a component or a fixture timeline

Render it in one of the proofs of `pnpm render:test`, add its label and times to `cases`, and name the
component in `components`. The next CI run fails with "there is no reference frame yet" and uploads
`actual.png`. Adopt the reference from it as above. Choose times at which the component is visible.
Encode a generated source with `-threads 1`, so that its picture does not depend on the number of CPUs.
Keep the picture small and plain: the two references with noise at 1080 × 1920 are most of the size of
the folder.

## Adopted references

The first references came from a render outside the containers, with the font settings of the host.
Its `10-sub-pixel-rgb.conf` turned on LCD subpixel smoothing, which gives glyphs coloured edges. The
production image smooths in gray. The first CI run therefore failed for the five cases with text listed
below, and their production frames replaced the references. The same host render without that one file
gave exactly the pixels of the production frames, so nothing else had changed.

The other 111 cases passed that run and are unchanged. Of these, `fonts-inter`, `fonts-project`,
`caption-unicode` and `emoji-tofu-control` still have coloured edges, which use up to 64% of their pixel
limit. Adopt their production frames when they next change.

Artifact `17851005131` (`visual-differences-f488d51d4b591982011c729a724ae046f43fa8d7`) of run
`51786434786`, 2026-12-25. It is older than the run entry in `report.json`, so its files were copied by
hand.

| Reference                      | SHA-256                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `fixture.png`                  | `1e828e0e5a2866747670de4fbc0fefa88e378f8edbe3c415cde9c682d3f9b909` |
| `title-safe-text.png`          | `7d8c5ee664eb7db40764403706e301604d2956c0cf8e9c8bfd6a97d15e12d255` |
| `profile-remotion-preview.png` | `1ed943d5652e435ea6c7488c8e8a8dc9d965f4455183b5406c25256dc0ace742` |
| `fonts-installed.png`          | `86da6a4d9a376bbd467415553312f81beabec673da191369e5391d0a9b6b7e43` |
| `word-captions.png`            | `75603af09427b8b5b624344bd0d43ee4686dbdfe33bbdc1b523e2cf200829a54` |

### Motion graphics pack (US-402)

The twelve `motion-*` cases are new, so the first CI run of the pull request failed with "there is no
reference frame yet" for each, and their production frames became the references. Each case shows the
English entry and settled frames and the Arabic settled and exit frames of one component, at 16:9 and
9:16. All other cases passed that run and are unchanged.

Artifact `18329389597` (`visual-differences-6288d72da35072247dabf427afd9c094c0c1cf58`) of run
`52960887061`, 2026-12-31, adopted with `pnpm render:visual:update`.

| Reference                         | SHA-256                                                            |
| --------------------------------- | ------------------------------------------------------------------ |
| `motion-animated-text-16x9.png`   | `6b5d3747d0270cbc189b35898d4c1baca65a0a2e29c6491b5bd3fece8c131fa4` |
| `motion-animated-text-9x16.png`   | `85638514e98ee06a0458ba4587daf31a893e34f1690405ca0da54c9ec3306022` |
| `motion-keyword-pop-16x9.png`     | `a4743692dd48203777ddeb994fbf894bf7eb9f0f632aa3a7fe509ca3335c386a` |
| `motion-keyword-pop-9x16.png`     | `fa8116c7d714f02d7d9d8664df4205997fa0f54677d3f97bd200b90c77a24163` |
| `motion-lower-third-16x9.png`     | `539ed3bb5baf3eeea2d29d51e6fed640dcd9866e4887b5e83f4337b1bbab9e7a` |
| `motion-lower-third-9x16.png`     | `79ec6e094591a8651dc181bc69144144c81796dd751dc45875aecbdce002cb73` |
| `motion-callout-16x9.png`         | `ad58c1c9adc0409993c5bab8df0975de33a84832d2a10e14789fd01abbdc9f92` |
| `motion-callout-9x16.png`         | `a255749f3551bc6fdf4398a9103b27c405fe5d270a2f9d4d52fb1810596d6511` |
| `motion-progress-bar-16x9.png`    | `60514f8fda6e8c17ecf2b218bbc5e91f8daee59e4e4832ea1d0ce424b4ede0cf` |
| `motion-progress-bar-9x16.png`    | `767a139c487c90aba85b1e34ac686832411887e980a05a7d87b0660a156eddfc` |
| `motion-title-animation-16x9.png` | `af88b281ba5bcc60a276e1b246e818b5e4f062dca082a2474ad8ecee368da05c` |
| `motion-title-animation-9x16.png` | `50b8aa8740e4462dc66abef754cc6c49c4214259a10043ec36564825693e8bab` |
