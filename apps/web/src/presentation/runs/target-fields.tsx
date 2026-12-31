"use client";

import { useId, useRef, useState } from "react";
import type { RunMusicMood } from "@editagent/schemas";
import type { AgentRunTarget } from "../../agent-run-contract";
import {
  PLATFORM_PRESETS,
  maximumSeconds,
  platformName,
  platformPreset,
} from "../../contracts/platform-presets";
import { useMessages } from "../i18n";
import { Checkbox } from "../ui/choices";
import { Select, TextField } from "../ui/fields";

type Problem = "missing" | "invalid" | "aboveCap";

/** Whole seconds in Latin, Arabic or Persian digits. Null when the text is anything else. */
export function readSeconds(text: string): number | null {
  const digits = text
    .trim()
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0));
  return /^[0-9]{1,4}$/.test(digits) && Number(digits) > 0 ? Number(digits) : null;
}

/** The choice of somebody who does not want a short-form video. It is never made by default, so nobody
 * sends a request without the two fields by accident. No preset has this ID. */
const NOT_SHORT_FORM = "none";

/** A short-form video needs both fields: no text of a request is read for either. */
function problems(
  platform: string,
  text: string,
  always: boolean,
): { platform: "missing" | null; seconds: Problem | null } {
  const seconds = readSeconds(text),
    maximum = maximumSeconds(platform);
  if (platform === NOT_SHORT_FORM) return { platform: null, seconds: null };
  return {
    platform: platform ? null : "missing",
    // Without a platform it is not certain that the video needs a length.
    seconds: !text.trim()
      ? platform || always
        ? "missing"
        : null
      : seconds === null
        ? "invalid"
        : maximum !== undefined && seconds > maximum
          ? "aboveCap"
          : null,
  };
}

/** What a form starts with, such as the values of the request that was refused. */
export interface TargetDraft {
  readonly platform: string;
  readonly seconds: string;
}
const EMPTY: TargetDraft = { platform: "", seconds: "" };
/** `always` is a request that has to be for a short-form video. `library` offers what the run behind
 * the form can add from the licensed library: background music and B-roll. */
interface TargetOptions {
  readonly always?: boolean;
  readonly library?: boolean;
}

/** The state of the fields. `read` runs when the form is sent: it shows every problem, moves the
 * focus to the first one and then returns null. It returns no target only after the explicit choice of
 * a video that is not short-form, which a request that is `always` short-form does not offer. */
export function useTargetFields(
  initial: TargetDraft = EMPTY,
  { always = false, library = false }: TargetOptions = {},
) {
  const [draft, setDraft] = useState(initial);
  // Off until somebody chooses a mood.
  const [mood, setMood] = useState<RunMusicMood | "">("");
  const [broll, setBroll] = useState(false);
  // A problem shows when the form is sent and goes when its field changes. It is not shown when a field
  // is left: the text would move the button away from under the click that left the field.
  const [shown, setShown] = useState({ platform: false, seconds: false });
  const platformField = useRef<HTMLSelectElement>(null);
  const secondsField = useRef<HTMLInputElement>(null);
  const found = problems(draft.platform, draft.seconds, always);
  return {
    draft,
    always,
    library,
    mood,
    setMood,
    broll,
    setBroll,
    platformField,
    secondsField,
    problems: {
      platform: shown.platform ? found.platform : null,
      seconds: shown.seconds ? found.seconds : null,
    },
    setPlatform(platform: string) {
      setDraft((value) => ({ ...value, platform }));
      setShown((value) => ({ ...value, platform: false }));
    },
    setSeconds(seconds: string) {
      setDraft((value) => ({ ...value, seconds }));
      setShown({ platform: false, seconds: false });
    },
    read(): { readonly target?: AgentRunTarget } | null {
      setShown({ platform: true, seconds: true });
      if (found.platform || found.seconds) {
        (found.platform ? platformField : secondsField).current?.focus();
        return null;
      }
      return draft.platform === NOT_SHORT_FORM
        ? {}
        : {
            target: {
              platform: draft.platform,
              durationUs: `${readSeconds(draft.seconds)}000000`,
              ...(mood ? { musicMood: mood } : {}),
              ...(broll ? { broll: true } : {}),
            },
          };
    },
  };
}
export type TargetFieldsState = ReturnType<typeof useTargetFields>;

/** The platform, the length, the music and the B-roll of the finished video, as fields of a run
 * request. The form around them needs `noValidate`: the messages are the ones here, in the language of the page. */
export function TargetFields({ state }: { state: TargetFieldsState }) {
  const { language, liveRuns } = useMessages();
  const copy = liveRuns.target;
  const helpId = useId();
  const brollHelpId = useId();
  const { draft, problems: found } = state;
  const preset = platformPreset(draft.platform);
  const name = platformName(draft.platform, language);
  const maximum = maximumSeconds(draft.platform);
  // Focus can be somewhere else when a problem appears, so it is announced.
  const alert = (text: string) => <span role="alert">{text}</span>;
  return (
    <fieldset className="grid min-w-0 gap-ui-8" aria-describedby={helpId}>
      <legend className="ui-label mb-ui-4">{copy.legend}</legend>
      {/* The panel of the editor is narrow on a wide screen, so the fields follow their own space. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] items-start gap-ui-12">
        <Select
          ref={state.platformField}
          label={copy.platform}
          required
          value={draft.platform}
          error={
            found.platform
              ? alert(state.always ? copy.platformRequired : copy.platformMissing)
              : undefined
          }
          onChange={(event) => state.setPlatform(event.target.value)}
        >
          <option value="" disabled>
            {copy.choose}
          </option>
          {PLATFORM_PRESETS.map(({ id }) => (
            <option key={id} value={id}>
              {platformName(id, language)}
            </option>
          ))}
          {state.always ? null : <option value={NOT_SHORT_FORM}>{copy.notShortForm}</option>}
        </Select>
        {draft.platform === NOT_SHORT_FORM ? null : (
          <TextField
            ref={state.secondsField}
            label={copy.seconds}
            required
            helper={
              preset && maximum !== undefined ? copy.limit(name, maximum) : copy.limitOfPlatform
            }
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={draft.seconds}
            error={
              found.seconds === null
                ? undefined
                : alert(
                    found.seconds === "aboveCap" && maximum !== undefined
                      ? copy.aboveLimit(name, maximum)
                      : found.seconds === "missing"
                        ? copy.secondsMissing
                        : copy.secondsInvalid,
                  )
            }
            onChange={(event) => state.setSeconds(event.target.value)}
          />
        )}
        {state.library && draft.platform !== NOT_SHORT_FORM ? (
          <Select
            label={copy.music}
            helper={copy.musicHelp}
            value={state.mood}
            onChange={(event) => state.setMood(event.target.value as RunMusicMood | "")}
          >
            <option value="">{copy.noMusic}</option>
            {Object.entries(copy.moods).map(([mood, name]) => (
              <option key={mood} value={mood}>
                {name}
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {state.library && draft.platform !== NOT_SHORT_FORM ? (
        <div className="grid gap-ui-4">
          <Checkbox
            label={copy.broll}
            aria-describedby={brollHelpId}
            checked={state.broll}
            onChange={(event) => state.setBroll(event.target.checked)}
          />
          <p id={brollHelpId} className="ui-caption text-text-secondary">
            {copy.brollHelp}
          </p>
        </div>
      ) : null}
      <p id={helpId} className="ui-caption text-text-secondary">
        {copy.help}
      </p>
    </fieldset>
  );
}
