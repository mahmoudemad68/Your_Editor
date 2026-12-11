"use client";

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
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const help = useId();
  const invalid = !isHexColor(value);
  return (
    <div className="grid gap-ui-4">
      <span className="ui-label">{name}</span>
      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-ui-8">
        <input
          type="color"
          aria-label={name}
          value={invalid ? "#000000" : value}
          onChange={(event) => onChange(event.target.value)}
          className="h-ui-36 w-ui-44 rounded-6 border border-border-strong bg-surface-sunken p-ui-4"
        />
        <input
          type="text"
          aria-label={`${name} hex`}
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
          Enter a hex colour like #ffffff.
        </p>
      ) : null}
    </div>
  );
}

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
  const update = (patch: Partial<CaptionStyle>) => onChange({ ...style, ...patch });
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-ui-12">
      <legend className="mb-ui-8 text-sm font-semibold">Caption style</legend>
      <label className="ui-label grid gap-ui-4">
        Style preset
        <select
          className={panelField}
          value=""
          onChange={(event) => {
            const preset = event.target.value;
            if (!preset) return;
            update({
              color: "#ffffff",
              background: preset === "quiet" ? "#252426" : "#000000",
              highlight: preset === "highlight" ? "#ffbf47" : "#ffffff",
              outlinePx: preset === "readable" ? 1 : 0,
              marginPermille: preset === "quiet" ? 60 : 0,
            });
          }}
        >
          <option value="">Choose a preset</option>
          <option value="readable">Readable</option>
          <option value="highlight">Word highlight</option>
          <option value="quiet">Quiet title</option>
        </select>
      </label>
      <label className="ui-label grid gap-ui-4">
        Font
        <select
          aria-describedby="caption-font-note"
          className={panelField}
          value={style.font}
          onChange={() => update({ font: "DejaVu Sans" })}
        >
          <option>DejaVu Sans</option>
        </select>
        <span id="caption-font-note" className={panelNote}>
          Supported render font. Arabic shaping uses the workspace font in the guide.
        </span>
      </label>
      <StyleRange
        label="Font size"
        unit="px"
        value={style.fontSize}
        min={8}
        max={96}
        onChange={(fontSize) => update({ fontSize })}
      />
      <ColorField
        name="Caption text color"
        value={style.color}
        onChange={(color) => update({ color })}
      />
      <ColorField
        name="Caption background color"
        value={style.background}
        onChange={(background) => update({ background })}
      />
      <ColorField
        name="Caption highlight color"
        value={style.highlight}
        onChange={(highlight) => update({ highlight })}
      />
      <label className="ui-label grid gap-ui-4">
        Render safe zone
        <select
          aria-label="Caption safe zone"
          value={style.preset}
          className={panelField}
          onChange={(event) => update({ preset: event.target.value as CaptionStyle["preset"] })}
        >
          <option value="vertical">9:16 Reel / Short / TikTok</option>
          <option value="square">1:1</option>
          <option value="landscape">16:9</option>
        </select>
      </label>
      <StyleRange
        label="Bottom-center inset"
        unit="‰"
        value={style.marginPermille}
        min={0}
        max={100}
        onChange={(marginPermille) => update({ marginPermille })}
      />
      <label className="ui-label grid gap-ui-4">
        Direction
        <select
          aria-label="Caption direction"
          value={style.direction}
          className={panelField}
          onChange={(event) =>
            update({ direction: event.target.value as CaptionStyle["direction"] })
          }
        >
          <option value="auto">Automatic Bidi</option>
          <option value="rtl">Right to left</option>
          <option value="ltr">Left to right</option>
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
