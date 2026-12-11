import {
  DEFAULT_DEMO_MIX,
  DEMO_MUSIC,
  type DemoPanelEdit,
  type DemoPanelState,
  type DemoPanelTimeline,
} from "../../contracts/demo-panels-port";
import type { CaptionStyle } from "../../editor-contract";
import { isMicrosecondString } from "../../contracts/capability-outcome";

const bounded = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;

function validStyle(style: CaptionStyle) {
  return (
    style.font === "DejaVu Sans" &&
    [style.color, style.background, style.highlight, style.outline].every((color) =>
      /^#[a-f0-9]{6}$/.test(color),
    ) &&
    bounded(style.fontSize, 8, 96) &&
    bounded(style.marginPermille, 0, 100) &&
    bounded(style.outlinePx, 0, 2) &&
    bounded(style.shadowPx, 0, 4) &&
    ["ltr", "rtl", "auto"].includes(style.direction) &&
    ["vertical", "square", "landscape"].includes(style.preset)
  );
}

export function updateDemoPanels(
  snapshot: DemoPanelTimeline,
  edit: DemoPanelEdit,
): DemoPanelState | null {
  const panels = snapshot.demoPanels ?? {};
  if (edit.kind === "mix") {
    const mix = { ...DEFAULT_DEMO_MIX, ...panels.mix, ...edit.values };
    if (
      (mix.music !== null && !DEMO_MUSIC.includes(mix.music)) ||
      !bounded(mix.dialogueGain, -24, 6) ||
      !bounded(mix.musicGain, -48, 0) ||
      [mix.voiceover, mix.ducking, mix.noiseReduction].some((value) => typeof value !== "boolean")
    )
      return null;
    return { ...panels, mix };
  }
  const clips = snapshot.timeline.tracks.flatMap((track) => track.clips);
  if (edit.kind === "effect") {
    const clip = clips.find((item) => item.id === edit.clipId);
    if (!clip) return null;
    const effect = edit.effect;
    const applied = { ...panels.effects?.[clip.id] };
    if ("remove" in effect) delete applied[effect.kind];
    else {
      switch (effect.kind) {
        case "dissolve":
          if (
            !bounded(effect.durationMs, 100, 2000) ||
            BigInt(effect.durationMs) * 1000n > BigInt(clip.outPoint) - BigInt(clip.inPoint)
          )
            return null;
          break;
        case "warm":
          if (!bounded(effect.intensity, 0, 100)) return null;
          break;
        case "title":
          if (!effect.text.trim() || effect.text.length > 120) return null;
          break;
      }
      applied[effect.kind] = effect;
    }
    return { ...panels, effects: { ...panels.effects, [clip.id]: applied } };
  }
  const track = snapshot.timeline.captionsV1?.find((item) => item.id === edit.trackId);
  if (!track) return null;
  if (edit.kind === "caption-style") {
    return validStyle(edit.style)
      ? { ...panels, captionStyles: { ...panels.captionStyles, [track.id]: edit.style } }
      : null;
  }
  const { startUs, endUs, text } = edit.correction;
  if (
    !track.blocks[edit.index] ||
    !text.trim() ||
    text.length > 300 ||
    !isMicrosecondString(startUs) ||
    !isMicrosecondString(endUs) ||
    BigInt(startUs) >= BigInt(endUs) ||
    !clips.some(
      (clip) =>
        clip.sourceId === track.assetId &&
        BigInt(startUs) >= BigInt(clip.inPoint) &&
        BigInt(endUs) <= BigInt(clip.outPoint),
    )
  )
    return null;
  const corrections = { ...panels.corrections?.[track.id], [edit.index]: edit.correction };
  return { ...panels, corrections: { ...panels.corrections, [track.id]: corrections } };
}
