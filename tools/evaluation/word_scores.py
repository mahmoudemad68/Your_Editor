"""Registry caption_wer and caption_sync_error for one scope (docs/evaluation/METRICS.md).

Reads the output of scopedMetricInputs as JSON on stdin. Normalization and the error counts come
from the worker's own word_metrics; this file adds the matched pairs that the timing score needs.
"""

import json
import sys
from pathlib import Path

sys.path.insert(
    0, str(Path(__file__).resolve().parents[2] / "workers" / "ai-worker" / "src")
)

from editagent_ai_worker.domain.analysis.word_metrics import (
    normalize,
    word_error,
)

MAX_INPUT = 8 * 1024 * 1024
MAX_CELLS = 4_000_000


def tokens(words):
    """One entry per normalized token. A word that splits lends its times to each token."""
    return [
        (token, int(word["startUs"]), int(word["endUs"]))
        for word in words
        for token in normalize(word["text"])
    ]


def matches(gold, predicted):
    """Matched index pairs of the alignment word_error counts: the same costs and tie order."""
    if len(gold) * len(predicted) > MAX_CELLS:
        raise ValueError("Word alignment exceeds the evaluation bound")
    costs = [list(range(len(predicted) + 1))]
    for index, (word, _, _) in enumerate(gold, 1):
        previous, row = costs[-1], [index]
        for j, (other, _, _) in enumerate(predicted, 1):
            row.append(
                min(previous[j - 1] + (word != other), previous[j] + 1, row[-1] + 1)
            )
        costs.append(row)
    pairs, i, j, errors = [], len(gold), len(predicted), [0, 0, 0]
    while i or j:
        same = i and j and gold[i - 1][0] == predicted[j - 1][0]
        if i and j and costs[i][j] == costs[i - 1][j - 1] + (not same):
            i, j = i - 1, j - 1
            if same:
                pairs.append((i, j))
            else:
                errors[0] += 1
        elif i and costs[i][j] == costs[i - 1][j] + 1:
            i -= 1
            errors[1] += 1
        else:
            j -= 1
            errors[2] += 1
    return pairs[::-1], errors


def score(inputs):
    gold, predicted = tokens(inputs["gold"]), tokens(inputs["predictions"])
    counts = word_error(
        " ".join(w["text"] for w in inputs["gold"]),
        " ".join(w["text"] for w in inputs["predictions"]),
    )
    pairs, errors = matches(gold, predicted)
    if errors != [
        counts["substitutions"],
        counts["deletions"],
        counts["insertions"],
    ] or counts["referenceWords"] != len(gold):
        raise ValueError("Timing alignment differs from the WER alignment")
    return {
        **counts,
        "matchedWords": len(pairs),
        "startErrorsUs": [abs(gold[i][1] - predicted[j][1]) for i, j in pairs],
        "endErrorsUs": [abs(gold[i][2] - predicted[j][2]) for i, j in pairs],
    }


def main():
    data = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(data) > MAX_INPUT:
        raise ValueError("Evaluation input exceeds bound")
    print(json.dumps(score(json.loads(data)), sort_keys=True))


if __name__ == "__main__":
    main()
