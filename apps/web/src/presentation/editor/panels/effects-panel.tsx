"use client";

import { useEditorCopy } from "../copy";

import { useState } from "react";
import { usePanelDraft } from "../panel-draft";
import type { DemoEffect, DemoPanelState } from "../../../contracts/demo-panels-port";
import { Button } from "../../ui/button";
import { SearchField } from "../../ui/fields";
import type { TimelineClipData } from "../time";
import { StyleRange } from "./caption-style";
import type { SaveDemoEdit } from "./captions-panel";
import {
  DemoBadge,
  LiveToolUnavailable,
  panelCard,
  panelField,
  panelNote,
  PanelInspector,
} from "./panel-ui";

export const EFFECTS = [
  {
    initial: { kind: "dissolve", durationMs: 400 },
    name: "Cross dissolve",
    description: "Transition · blend at a sample edit point",
  },
  {
    initial: { kind: "warm", intensity: 50 },
    name: "Warm grade",
    description: "Filter · warmer midtones on the sample shot",
  },
  {
    initial: { kind: "title", text: "Cairo at First Light" },
    name: "Lower third",
    description: "Text and graphics · speaker identification",
  },
] as const satisfies { initial: DemoEffect; name: string; description: string }[];

type Kind = DemoEffect["kind"];

function EffectInspector({
  initial,
  saved,
  clip,
  disabled,
  onSave,
}: {
  initial: DemoEffect;
  saved: boolean;
  clip: TimelineClipData;
  disabled: boolean;
  onSave: SaveDemoEdit;
}) {
  const copyText = useEditorCopy();
  const [effect, setEffect] = useState(initial);
  usePanelDraft(JSON.stringify(effect) !== JSON.stringify(initial));
  const label = EFFECTS.find((entry) => entry.initial.kind === effect.kind)?.name;
  return (
    <fieldset disabled={disabled} className={panelCard}>
      <legend className="px-ui-4 text-sm font-semibold">{copyText("Effect inspector")}</legend>
      <p className="ui-label">
        {label && copyText(label)}
        {saved ? ` ${copyText("· Applied in demo")}` : ""}
      </p>
      {effect.kind === "dissolve" ? (
        <>
          <StyleRange
            label={copyText("Transition duration")}
            unit="ms"
            min={100}
            max={2000}
            step={100}
            value={effect.durationMs}
            onChange={(durationMs) => setEffect({ ...effect, durationMs })}
          />
          <p className={panelNote} dir="auto">
            {copyText("The illustrative transition fades in at the selected clip’s leading edge.")}
          </p>
        </>
      ) : effect.kind === "warm" ? (
        <StyleRange
          label={copyText("Filter intensity")}
          unit="%"
          min={0}
          max={100}
          value={effect.intensity}
          onChange={(intensity) => setEffect({ ...effect, intensity })}
        />
      ) : (
        <label className="ui-label grid gap-ui-4">
          {copyText("Lower-third text") + " "}
          <input
            dir="auto"
            className={panelField}
            value={effect.text}
            maxLength={120}
            onChange={(event) => setEffect({ ...effect, text: event.target.value })}
          />
        </label>
      )}
      <Button
        size="sm"
        variant="primary"
        disabled={effect.kind === "title" && !effect.text.trim()}
        onClick={() => void onSave({ kind: "effect", clipId: clip.id, effect })}
      >
        {saved ? copyText("Update demo effect") : copyText("Apply demo effect")}
      </Button>
      {saved ? (
        <Button
          size="sm"
          onClick={() =>
            void onSave({
              kind: "effect",
              clipId: clip.id,
              effect: { kind: effect.kind, remove: true },
            })
          }
        >
          {copyText("Remove demo effect")}
        </Button>
      ) : null}
    </fieldset>
  );
}

export function EffectsPanel({
  demo,
  clip,
  effects,
  blocked,
  onSave,
  inspectorTarget,
}: {
  demo: boolean;
  clip: TimelineClipData | undefined;
  effects: DemoPanelState["effects"];
  blocked: string | null;
  onSave: SaveDemoEdit;
  inspectorTarget: HTMLElement | null;
}) {
  const copyText = useEditorCopy();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Kind>("dissolve");
  if (!demo)
    return (
      <LiveToolUnavailable tool="Effects">
        {copyText("Transitions, filters and text graphics have no live editing API.") + " "}
      </LiveToolUnavailable>
    );
  const applied = clip ? effects?.[clip.id] : undefined;
  const current = EFFECTS.find(({ initial }) => initial.kind === selected) ?? EFFECTS[0];
  const saved = applied?.[selected];
  const list = EFFECTS.filter(({ name, description }) =>
    `${name} ${description} ${copyText(name)} ${copyText(description)}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="grid min-w-0 content-start gap-ui-12">
      <DemoBadge />
      <p className={panelNote} dir="auto">
        {copyText("Browse transitions, filters and graphics for the sample timeline.")}
      </p>
      <SearchField
        label={copyText("Search effects")}
        placeholder={copyText("Search effects")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {list.length ? (
        <ul aria-label={copyText("Sample effects")} className="grid gap-ui-8">
          {list.map(({ initial, name, description }) => (
            <li key={initial.kind}>
              <button
                type="button"
                aria-pressed={selected === initial.kind}
                onClick={() => setSelected(initial.kind)}
                className="grid min-h-ui-44 w-full gap-ui-4 rounded-8 border border-border-strong bg-surface-raised p-ui-8 text-start hover:bg-action-neutral-hover aria-pressed:border-status-info-text aria-pressed:bg-status-info-surface"
              >
                <span className="ui-label">{copyText(name)}</span>
                <span className={panelNote} dir="auto">
                  {copyText(description)}
                </span>
                {applied?.[initial.kind] ? (
                  <span className="ui-caption text-text-primary">
                    {copyText("Applied in demo")}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className={panelNote} dir="auto">
          {copyText("No sample effects match this search.")}
        </p>
      )}
      <PanelInspector target={inspectorTarget}>
        {blocked ? <p className="ui-caption text-status-warning-text">{blocked}</p> : null}
        {clip ? (
          <EffectInspector
            key={`${clip.id}:${JSON.stringify(saved ?? current.initial)}`}
            clip={clip}
            initial={saved ?? current.initial}
            saved={Boolean(saved)}
            disabled={Boolean(blocked)}
            onSave={onSave}
          />
        ) : (
          <p className={panelNote} dir="auto">
            {copyText("Select a sample clip to apply an effect.")}
          </p>
        )}
        <p className={panelNote} dir="auto">
          {copyText("Use the editor’s Undo and Redo to review changes to the sample timeline.")}
        </p>
      </PanelInspector>
    </div>
  );
}
