# Podcast fixture and Reel cassette

Input of the [prompt-to-reel test](../../../docs/testing/README.md#prompt-to-reel-journey) (US-321).

## Fixture

`generate.mjs` makes `podcast.mp4`: one minute of speech under a dark cover with its waveform.
It is generated on every run and not committed. `manifest.json` holds its size, length and sentences.

The speech is [`../asr/en-chunks.wav`](../asr/manifest.json), unchanged except for AAC encoding. The
generator refuses a file with another hash.

> WikiSalon Wikidata Adding References.webm, by Doreva Belfiore and the Philadelphia WikiSalon,
> <https://commons.wikimedia.org/wiki/File:WikiSalon_Wikidata_Adding_References.webm>,
> [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0). Changes: excerpt, new picture.

No pixel of the picture is as bright as caption text, so the test can find captions by brightness.

## Cassette

`reel-45s.cassette.json` holds the language-model replies for one short-form run:

- `configuration.shortForm.target`: the platform and the length (Reels, 45 seconds), as the creator
  sets them in the fields of the run request. The text of the prompt sets neither.
- `reading`: the target again, with what the prompt asks for (captions, fill), and the hash of the
  request it answers.
- `scores`: relevance, clarity and hook of each sentence.

The replies were written by hand as the output of a fixed planner. **No language model was called**:
there is no approved provider. The test therefore proves the product around the model, not the
quality of a model's choices. `provenance` and the public report say so.

Everything else in the run is real, also the selection of sentences: the cassette gives the
scores and the product decides what fits into 45 seconds.

The player (`ShortFormCassette` in `workers/agent-worker/src/replay-scenario.ts`) refuses a reading
request with another hash, and any sentence that shares less than 60% of its words with a recorded one.

### After a change of the prompt, presets or configuration

The hash no longer matches and `tests/integration/reel-cassette.test.mjs` fails. Check that the reply
still answers the request, then build and run:

```sh
node tools/render/reel-cassette.mjs --write
```

### Re-recording with a real provider

Blocked until the Project Owner approves a provider and a key. Then:

1. Send the two requests of the run (`read_short_form_request` and `score_highlight_units`) for this
   fixture to the approved provider, outside CI. The loop itself accepts only replay models today.
2. Replace `reading.reply` and the `scores` with the replies. Copy nothing else: no headers, request
   ids, usage or account data. The integration test refuses unknown fields.
3. Update `provenance` with the provider, model and date, and the test that pins it.
4. Run the command above and the prompt-to-reel test. Change its expectations only if the new cut
   is a correct answer to the prompt.
