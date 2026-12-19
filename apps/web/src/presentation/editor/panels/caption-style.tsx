"use client";

import { useEditorCopy } from "../copy";

import { useId, type ReactNode } from "react";
import type { CaptionStyle, EditorTimeline } from "../../../editor-contract";
import { panelField, panelNote } from "./panel-ui";

export const isHexColor = (value: string) => /^#[0-9a-f]{6}$/.test(value);

export function initialCaptionStyle(stored: EditorTimeline | null): CaptionStyle {
  const { width, height } = stored?.timeline.composition ?? { width: 1080, height: 1920 };
  return {
    color: "#ffffff",
    background: "#000000",
    highlight: "#ffff00",
    outline: "#000000",
    outlinePx: 0,
    shadowPx: 1,
    font: "DejaVu Sans",
    fontSize: Math.max(14, Math.min(48, Math.floor(width * 0.04))),
    direction: "auto",
    preset: height > width ? "vertical" : height === width ? "square" : "landscape",
    marginPermille: 0,
  };
}

export const validCaptionColors = (style: CaptionStyle) =>
  [style.color, style.background, style.highlight].every(isHexColor);

function ColorField({
  name,
  hexLabel,
  value,
  onChange,
}: {
  name: string;
  hexLabel: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const copyText = useEditorCopy();
  const help = useId();
  const nameLabel = copyText(name);
  const hexName = copyText(hexLabel);
  const invalid = !isHexColor(value);
  return (
    <div className="grid gap-ui-4">
      <span className="ui-label">{nameLabel}</span>
      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-ui-8">
        <input
          type="color"
          aria-label={nameLabel}
          value={invalid ? "#000000" : value}
          onChange={(event) => onChange(event.target.value)}
          className="h-ui-36 w-ui-44 rounded-6 border border-border-strong bg-surface-sunken p-ui-4"
        />
        <input
          type="text"
          aria-label={hexName}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? help : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={7}
          dir="ltr"
          className={`${panelField} timecode`}
          value={value}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
        />
      </div>
      {invalid ? (
        <p id={help} role="alert" className="ui-caption text-status-danger-text">
          {copyText("Enter a hex colour like #ffffff.")}
        </p>
      ) : null}
    </div>
  );
}

const PRESETS = {
  readable: {
    label: "Readable",
    background: "#000000",
    highlight: "#ffffff",
    outlinePx: 1,
    marginPermille: 0,
  },
  highlight: {
    label: "Word highlight",
    background: "#000000",
    highlight: "#ffbf47",
    outlinePx: 0,
    marginPermille: 0,
  },
  quiet: {
    label: "Quiet title",
    background: "#252426",
    highlight: "#ffffff",
    outlinePx: 0,
    marginPermille: 60,
  },
} as const;

export function CaptionStyleFields({
  style,
  onChange,
  disabled,
  children,
}: {
  style: CaptionStyle;
  onChange: (value: CaptionStyle) => void;
  disabled: boolean;
  children?: ReactNode;
}) {
  const copyText = useEditorCopy();
  const update = (patch: Partial<CaptionStyle>) => onChange({ ...style, ...patch });
  const selected =
    Object.entries(PRESETS).find(
      ([, preset]) =>
        style.color === "#ffffff" &&
        style.background === preset.background &&
        style.highlight === preset.highlight &&
        style.outlinePx === preset.outlinePx &&
        style.marginPermille === preset.marginPermille,
    )?.[0] ?? "";
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-ui-12">
      <legend className="mb-ui-8 text-sm font-semibold">{copyText("Caption style")}</legend>
      <label className="ui-label grid gap-ui-4">
        {copyText("Style preset") + " "}
        <select
          className={panelField}
          value={selected}
          onChange={(event) => {
            const preset = PRESETS[event.target.value as keyof typeof PRESETS];
            if (!preset) return;
            const { background, highlight, outlinePx, marginPermille } = preset;
            update({ color: "#ffffff", background, highlight, outlinePx, marginPermille });
          }}
        >
          <option value="">{copyText("Choose a preset")}</option>
          {Object.entries(PRESETS).map(([value, { label }]) => (
            <option key={value} value={value}>
              {copyText(label)}
            </option>
          ))}
        </select>
      </label>
      <label className="ui-label grid gap-ui-4">
        {copyText("Font") + " "}
        <select
          aria-describedby="caption-font-note"
          className={panelField}
          value={style.font}
          onChange={() => update({ font: "DejaVu Sans" })}
        >
          <option lang="en">DejaVu Sans</option>
        </select>
        <span id="caption-font-note" className={panelNote} dir="auto">
          {copyText("Supported render font. Arabic shaping uses the workspace font in the guide.")}
        </span>
      </label>
      <StyleRange
        label={copyText("Font size")}
        unit="px"
        value={style.fontSize}
        min={8}
        max={96}
        onChange={(fontSize) => update({ fontSize })}
      />
      <ColorField
        name="Caption text color"
        hexLabel="Text hex value"
        value={style.color}
        onChange={(color) => update({ color })}
      />
      <ColorField
        name="Caption background color"
        hexLabel="Background hex value"
        value={style.background}
        onChange={(background) => update({ background })}
      />
      <ColorField
        name="Caption highlight color"
        hexLabel="Highlight hex value"
        value={style.highlight}
        onChange={(highlight) => update({ highlight })}
      />
      <label className="ui-label grid gap-ui-4">
        {copyText("Render safe zone") + " "}
        <select
          aria-label={copyText("Caption safe zone")}
          value={style.preset}
          className={panelField}
          onChange={(event) => update({ preset: event.target.value as CaptionStyle["preset"] })}
        >
          <option value="vertical">{copyText("9:16 Reel / Short / TikTok")}</option>
          <option value="square">1:1</option>
          <option value="landscape">16:9</option>
        </select>
      </label>
      <StyleRange
        label={copyText("Bottom-center inset")}
        unit="‰"
        value={style.marginPermille}
        min={0}
        max={100}
        onChange={(marginPermille) => update({ marginPermille })}
      />
      <label className="ui-label grid gap-ui-4">
        {copyText("Direction") + " "}
        <select
          aria-label={copyText("Caption direction")}
          value={style.direction}
          className={panelField}
          onChange={(event) =>
            update({ direction: event.target.value as CaptionStyle["direction"] })
          }
        >
          <option value="auto">{copyText("Automatic Bidi")}</option>
          <option value="rtl">{copyText("Right to left")}</option>
          <option value="ltr">{copyText("Left to right")}</option>
        </select>
      </label>
      {children}
    </fieldset>
  );
}

export function StyleRange({
  label,
  unit,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="ui-label grid min-w-0 gap-ui-4">
      <span className="flex justify-between gap-ui-8">
        {label}{" "}
        <span dir="ltr" aria-hidden="true" className="timecode">
          {value} {unit}
        </span>
      </span>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={`${value} ${unit}`}
        dir="ltr"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.target.valueAsNumber)}
        className="min-h-ui-28 w-full accent-(--color-action-default)"
      />
    </label>
  );
}
