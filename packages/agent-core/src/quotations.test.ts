/** QA-PRELLM-R3-3: which parts of a request are a quotation. Hiding too much would drop what the
 * creator wants, so every doubtful mark leaves the text visible. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutQuotations } from "./quotations.js";

const rest = (text: string) =>
  withoutQuotations(text, (quoted) => `[${quoted}]`)
    .replace(/ +/g, " ")
    .trim();

test("each kind of balanced quotation is replaced", () => {
  for (const [text, expected] of [
    ['a "b c" d', "a [b c] d"],
    ["a “b c” d", "a [b c] d"],
    ["a „b c“ d", "a [b c] d"],
    ["a «b c» d", "a [b c] d"],
    ["a ‹b c› d", "a [b c] d"],
    ["a 'b c' d", "a [b c] d"],
    ["a ‘b c’ d", "a [b c] d"],
    ['"b" and "c".', "[b] and [c] ."],
    ["a “b ‘c’ d” e", "a [b ‘c’ d] e"],
    ["a 'don't b' c", "a [don't b] c"],
    ["a ‘don’t b’ c", "a [don’t b] c"],
    ['a "b \\"c\\" d" e', 'a [b \\"c\\" d] e'],
    ["عن «ب ج» د", "عن [ب ج] د"],
    ['و"ب ج" د', "و [ب ج] د"],
  ] as const)
    assert.equal(rest(text), expected, text);
});

test("a mark that is no quotation, or has no other half, hides nothing", () => {
  for (const text of [
    "don't make it Bob's",
    "the '90s and the '80s",
    "rock 'n' roll",
    'a 5" screen and a 6" one',
    'a "b c',
    "a “b c",
    "a «b c",
    "a 'b c",
    "b c” d",
    'a \\"b c\\" d',
    "my customers' shop. It must be long. It's great",
    "",
  ])
    assert.equal(rest(text), text, text);
  // The half that is alone is skipped, and a complete quotation after it is still found.
  assert.equal(rest("a “b 'c' d"), "a “b [c] d");
});
