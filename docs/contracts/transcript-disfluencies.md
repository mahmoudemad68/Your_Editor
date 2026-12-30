# Transcript disfluencies: MediaAnalysis 1.3.0 (US-203)

A completed transcript section can carry marks on filler words, repeated phrases and abandoned sentence
starts. They are evidence for a later tool. Nothing removes them from a timeline yet.

```json
"disfluencies": {
  "detectorVersion": "us203-v2",
  "lexicons": [{ "language": "ar", "version": "1.1.0" }, { "language": "en", "version": "1.1.0" }],
  "spans": [{ "type": "filler", "startUs": "200000", "endUs": "400000", "confidence": 0.95 }]
}
```

- `type` is `filler`, `repetition` (every copy except the last) or `restart` (the abandoned words only).
- A span starts at the start of a word, ends at the end of a word and covers every word between them. Spans
  are ordered and never overlap. Times are integer microseconds in source coordinates (ADR-008).
- `confidence` is the strength of the rule, from 0 to 1. It is not a calibrated probability.
- The words and their times are never changed.

| `disfluencies`     | Meaning                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| absent             | The transcript was not analyzed for disfluencies.                              |
| present, no spans  | It was analyzed and nothing was found, in the languages that `lexicons` lists. |
| present with spans | The marks that these rules made.                                               |

A lexicon applies to a word when it is the document's language, or a language that `languageSegments` observed
at that time, and the word is in its script. Where only languages without a lexicon were observed, nothing is
marked, also when the document's own language has one. This depends on the observation: in an English document,
German speech that was observed as English, or not observed at all (`unknown`), still gets the English list, and
its "um" is marked.

The schema checks order, overlap, bounds and types. It cannot check that a span ends on a word; the detector
guarantees that and its tests prove it.

## Detection

`detect_disfluencies` in `workers/ai-worker/src/editagent_ai_worker/domain/analysis/disfluency.py` is a pure
function of the words, their times and the observed languages. It uses no model. Time grows linearly with the
number of words, up to the transcript's limit of 54,000.

1. Sounds with no other meaning ("um", «اممم») are fillers. Later steps look through them.
2. A cut-off word that begins again is a restart: "I was go- I was going".
3. A phrase of up to eight words that is said twice in a row is a repetition. Both copies must fit in ten
   seconds with at most three seconds between them, and the first copy must not end a sentence. Emphasis,
   counting, spelling and doublings such as "that that" and «هو هو» are left alone. Copies made only of content
   words need a comma or a dash between them.
   - Confidence is 0.9 only when a clause hardly ever ends with the phrase ("the the", "it's it's"). Otherwise the
     first copy can end one clause and the second begin the next, and confidence is 0.6.
   - That second case is not marked at all after a subordinator in the same clause ("Whatever it is, it is
     fine"), or for a single word directly after a content word ("I told you you were right").
4. A clause that stops unfinished, and starts again with the same pronoun, is a restart. It needs a written break,
   a filler or a pause between the two. What counts as unfinished is a list, and every other ending is left alone:
   - `unfinishedWords`, which end no complete clause: "We want the, we want it", «انا رايح في، انا جاي».
   - `strandableWords` ("to", "of", "from", "with", "gonna", "wanna"), which can. The new clause must come back to
     that word: "I want to, I need to go", but not "He wanted to, he said".
   - `subjectAdverbs` ("really", "just"), only straight after a pronoun that opens the clause: "So you really, you
     can", but not "I like it really, it is good".

   A clause before a joining word ("and", "but", "because", "if", "that", «و», «عشان», «لان», «ان», «اللي») is
   complete, however long the speaker hesitates after it: "I went home because um I was tired". Loading fails if a
   word of `joiningWords` is also in one of the three lists. A clause that a subordinator opened ("if", "in case",
   "every time", «لو», «قبل ما») is never a restart.

5. Words that are only sometimes fillers ("like", "so", "you know", «يعني», «يا») are marked only when they are
   set off by punctuation, a pause or another filler, and when the neighbouring words do not give them their
   ordinary meaning. Their confidence is 0.8 or lower. "You know" and "I mean" must be set off on both sides.
   "Like" is not marked near "share", "subscribe", "comment" or "follow".

For comparison only, text is case-folded and freed of outer punctuation, direction marks, tatweel and Arabic
vowel signs, and ة counts as ه. To look a word up in a lexicon, أ إ آ ٱ also count as ا, and ى as ي.

Two words are the same word only if they agree without that second step. It would make the name علي equal to على
("on"), and أن equal to إن. The cost is that «أنا انا», one word in two spellings, is not marked. There is no
exception for it: a missed mark is cheaper than a wrong one, and «أنا أنا» and «انا انا» are marked. For the same
reason `allowedRepeats` and `unfinishedWords` are compared by spelling, so they list «هي» and «هى», «الى» and «إلى».

A capital "A" inside a sentence is a name, not the article: "We chose plan A, a good plan" is not marked.

### Known wrong marks

- A complete clause that ends in "to", "of", "from" or "with", when the next clause has the same word again within
  six words. Marked as a restart, 0.6:
  - after a relative clause without a relative pronoun: "The people you talk to, you want to keep";
  - in a contrast or a sequence: "I didn't want to, I had to", "They had to, they went to the shop";
  - after an opening that `subordinators` does not list.
- An aside or a question after an unfinished word: "I believe it's, I think, true", «انا بفكر في | انا هعمل ايه»
  with a pause at the bar. Marked as a restart, 0.6.
- «على» as a spelling of the name علي: «انا قابلت على، انا مبسوط» is marked as a restart, 0.6, and «جلس على على
  الكرسي» as a repetition, 0.9.
- "I" and "he" at the end of a clause ("World War I, I think", "It was he, he said") and «قال إن إن جاء محمد
  نبدأ»: marked as a repetition, 0.9.
- "The price it has it has for a reason", "Turn it on on the left": marked as a repetition, 0.6.
- "Go on, go on" and other emphasis by repeating a phrase: marked as a repetition, 0.6.
- «الصمت، يعني الرضا», where «يعني» is the verb "means" after a comma: marked as a filler, 0.6.

## Lexicons

The word lists are data: `workers/ai-worker/src/editagent_ai_worker/infrastructure/lexicons/<language>.json`.
Loading fails if a file is malformed, if a context-dependent word has no context rule, or if the version is not
the declared one. To change a list:

1. Raise `version` in the file and in `LEXICON_VERSIONS` (`disfluency_lexicons.py`).
2. Name the same version in `ANALYZER_RUNTIMES.transcript.disfluencies`
   (`packages/analysis-core/src/identity.ts`).
3. Update the content hash in `tests/test_disfluency.py` and the scores in `tests/test_disfluency_labels.py`.

A rule change raises `DETECTOR_VERSION` in the same way. Tests fail when these places disagree.

## Existing documents and reuse

- Versions 1.0.0, 1.1.0 and 1.2.0 stay readable and keep their stored hash. No document is rewritten.
- The next analyzer write to an old document upgrades its envelope to 1.3.0, as 1.2.0 did. It adds no marks to
  an old transcript. That write changes the document hash, as every write of the transcript or the sound does.
- The rules are part of the transcript identity (US-423). After this release, the first repeated upload of an
  analyzed asset runs its transcript again, once, and speech and audio are reused. Later uploads are full hits
  that change nothing.
- **Rollout:** apply migration `0037` first, then deploy every reader (API, web, agent and media workers)
  before a worker writes 1.3.0. Older readers reject the new version.

## Quality

Precision and recall on three labelled clips, with the labelling rule, are in
[tests/fixtures/disfluency](../../tests/fixtures/disfluency/README.md). The labels are the implementer's and
await human review. **No restart was measured:** the detector marked none in these clips and found none of the
restarts labelled there, so the restart rules have no precision evidence. The detector sees only what the
recognizer writes, and the pinned `small` model wrote no "um" or "uh" in any of these clips.
