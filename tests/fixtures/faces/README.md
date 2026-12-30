# Face fixtures

Short proxies for the face detection and tracking tests (US-207), without sound. `manifest.json` has the SHA-256, the source and the cut of each file.

| File                  | Content                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `two-speakers.mp4`    | Two people next to each other, 640x360, 12 s                                                          |
| `one-speaker.mp4`     | One person, 640x360, 8 s                                                                              |
| `phone-90.mp4`        | A portrait crop of the same speaker, stored sideways with a rotation of 90 degrees, then made a proxy |
| `phone-270.mp4`       | The same with a rotation of 270 degrees                                                               |
| `phone-90-source.mp4` | The sideways file before the proxy recipe. The analyzer must refuse it.                               |

`generate.mjs` made them from two NASA recordings with the product's own proxy recipe (`us128-v1`). CI does not run it.

## Origin and terms

| Recording                                                                                                       | Used for           |
| --------------------------------------------------------------------------------------------------------------- | ------------------ |
| [Expedition 64 Astronauts Rubins and Glover speak with National Science Foundation][two], 2021-02-03, from 2:02 | `two-speakers.mp4` |
| [Expedition 65 Vande Hei Live Shots][one], 2021-03-23, from 13:00                                               | the other files    |

NASA states that its media is generally not subject to copyright in the United States ([media usage guidelines][terms]). The guidelines ask to name NASA as the source and not to suggest that NASA endorses a product.

The clips show real, recognizable people. Use them only to test this analyzer. Do not use them in product material, in demos or to train a model.

[two]: https://images.nasa.gov/details/iss064m260341739_Expedition_64_Astronauts_Rubins_and_Glover_speak_with_National_Science_Foundation_210203
[one]: https://images.nasa.gov/details/jsc2021m000102_Expedition_65_Vande_Hei_Live_Shots_210323
[terms]: https://www.nasa.gov/nasa-brand-center/images-and-media/
