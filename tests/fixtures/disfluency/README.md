# Disfluency label fixtures (US-203)

Labelled transcripts that measure the filler, repetition and restart detector of the AI worker.

**Status: labelled by the implementer from the transcript text, pending human review.** Nobody has listened to the
audio for these labels. They are not evaluation gold, and they do not change any artifact, manifest or
identity under `docs/evaluation`.

## Labelling rule

The unit is one word of the transcript, as the recognizer wrote it. Speech that the recognizer left out
cannot be labelled. A word is labelled when the sentence says the same thing without it, for one of these
reasons:

- `filler`: a hesitation sound (um, uh, er, mm), or a discourse word that carries no content where it
  stands ("you know", "I mean", "like", an opening "so" or "okay", «يعني»). A word that compares, limits,
  answers, joins a cause to a result or is the verb of its clause is not a filler.
- `repetition`: a word or phrase said again at once with no added meaning. Every copy except the last is
  labelled. Emphasis ("very very"), counting, spelling and grammatical doubling ("that that") are not
  repetitions.
- `restart`: the abandoned beginning of a clause that the speaker drops and begins again in other words,
  including a cut-off word. Only the abandoned words are labelled.

A doubtful case is left unlabelled and listed under `notes`, so it counts against the detector if marked.

## Scoring

A detected span is correct when all its words are labelled, whatever the type. A label is found when all
its words are covered by detected spans. Precision is correct spans divided by detected spans. Recall is
found labels divided by labels. All detected spans count, at every confidence.

## Clips and results

| Clip                | Speech                         | Words | Labels | Detected | Correct | Precision | Recall |
| ------------------- | ------------------------------ | ----: | -----: | -------: | ------: | --------: | -----: |
| `commons-195436491` | English podcast, unscripted    |  2018 |     59 |       15 |      13 |      0.87 |   0.22 |
| `commons-148215183` | English tutorial, read aloud   |  1168 |      6 |        1 |       1 |      1.00 |   0.17 |
| `commons-82236797`  | Arabic interview, noisy output |    98 |      3 |        1 |       1 |      1.00 |   0.33 |

These are the scores of detector `us203-v2` with lexicons 1.1.0.

**No restart was measured.** The clips have 20 restart labels. The detector found none of them, and none of its
marks in these clips is a restart. There is therefore no evidence, good or bad, for the precision of the
restart rules. Only synthetic sentences test them.

Only the podcast has enough speech errors to say anything, and 15 detections are still a small sample: one more
wrong mark would put it at 0.81. One of the correct ones depends on a debatable label ("Thank you, thank you
very much" is labelled a repetition). Without it the podcast scores 12 of 15, 0.80.

No clip is a blind test. The implementer reports that the podcast was labelled before the detector first ran on
it, but the history cannot confirm that: the detector was committed before the labels. The first rules were
developed on minutes 10 to 15 of the same recording. The present rules (`us203-v2`) were changed after the
podcast had been scored, because of ordinary sentences that a reviewer wrote, not because of the clip. That
change scored 14 of 16 before and 13 of 15 after: it lost one correct mark ("this this is"). On the tutorial, the first version of the rules also marked "next to
publish to publish the edit" (precision 0.50), and that error helped to shape the present rule.

Recall is low on purpose. Most missed labels are "so" and "like" without a comma, and restarts without a
written break. The words alone do not tell those apart from ordinary speech.

The two English transcripts come from the pinned `small` model. The tutorial went through the production
adapter. The production adapter refuses the podcast (`ASR language evidence requires trustworthy
redetection`), so the same model was called directly; the parameters are in the transcript file. The
recognizer wrote no "um" or "uh" in any clip.

Both English transcripts are adaptations of CC BY-SA 4.0 recordings and keep that license. The attribution is
in each file.
