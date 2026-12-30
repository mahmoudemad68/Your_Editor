"use client";

import { useId, useRef, useState } from "react";
import type { AgentRunTarget } from "../../agent-run-contract";
import {
  PLATFORM_PRESETS,
  maximumSeconds,
  platformName,
  platformPreset,
} from "../../contracts/platform-presets";
import { useMessages } from "../i18n";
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

/** Both fields are optional, but one needs the other: the API takes a pair or nothing. */
function problems(
  platform: string,
  text: string,
): { platform: "missing" | null; seconds: Problem | null } {
  const written = text.trim() !== "",
    seconds = readSeconds(text),
    maximum = maximumSeconds(platform);
  return {
    platform: written && !platform ? "missing" : null,
    seconds: !written
      ? platform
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

/** The state of the two fields. `read` runs when the form is sent: it shows every problem, moves the
 * focus to the first one and then returns null. Without values it returns no target. */
export function useTargetFields(initial: TargetDraft = EMPTY) {
  const [draft, setDraft] = useState(initial);
  // A problem shows when the form is sent and goes when its field changes. It is not shown when a field
  // is left: the text would move the button away from under the click that left the field.
  const [shown, setShown] = useState({ platform: false, seconds: false });
  const platformField = useRef<HTMLSelectElement>(null);
  const secondsField = useRef<HTMLInputElement>(null);
  const found = problems(draft.platform, draft.seconds);
  return {
    draft,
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
      const seconds = readSeconds(draft.seconds);
      return draft.platform && seconds !== null
        ? { target: { platform: draft.platform, durationUs: `${seconds}000000` } }
        : {};
    },
  };
}
export type TargetFieldsState = ReturnType<typeof useTargetFields>;

/** The platform and the length of the finished video, as fields of a run request. */
export function TargetFields({ state }: { state: TargetFieldsState }) {
  const { language, liveRuns } = useMessages();
  const copy = liveRuns.target;
  const helpId = useId();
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
          value={draft.platform}
          error={found.platform ? alert(copy.platformMissing) : undefined}
          onChange={(event) => state.setPlatform(event.target.value)}
        >
          <option value="">{copy.fromText}</option>
          {PLATFORM_PRESETS.map(({ id }) => (
            <option key={id} value={id}>
              {platformName(id, language)}
            </option>
          ))}
        </Select>
        <TextField
          ref={state.secondsField}
          label={copy.seconds}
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
      </div>
      <p id={helpId} className="ui-caption text-text-secondary">
        {copy.help}
      </p>
    </fieldset>
  );
}
