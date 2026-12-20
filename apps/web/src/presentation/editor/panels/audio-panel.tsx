"use client";

import { useEditorCopy } from "../copy";

import { useEffect, useState } from "react";
import { usePanelDraft } from "../panel-draft";
import {
  DEFAULT_DEMO_MIX,
  DEMO_MUSIC,
  type DemoMix,
  type DemoMusic,
} from "../../../contracts/demo-panels-port";
import { Button } from "../../ui/button";
import type { SaveDemoEdit } from "./captions-panel";
import { StyleRange } from "./caption-style";
import {
  DemoBadge,
  LiveToolUnavailable,
  panelCard,
  panelNote,
  PanelInspector,
  PanelNotice,
} from "./panel-ui";
import { SAMPLE_MUSIC, sampleMusicUrl } from "./sample-music";
import { SAMPLE_VOICE_URL } from "./sample-voice";

function SamplePlayer({ music }: { music: DemoMusic }) {
  const copyText = useEditorCopy();
  const [sample, setSample] = useState<string | null>(null);
  useEffect(() => {
    const url = sampleMusicUrl(music);
    setSample(url);
    return () => URL.revokeObjectURL(url);
  }, [music]);
  return sample ? (
    <audio
      aria-label={`${copyText("Preview")} ${SAMPLE_MUSIC[music].name}`}
      className="w-full"
      src={sample}
      controls
      preload="metadata"
    >
      {copyText("Prepared sample music:") + " "}
      <bdi lang="en" dir="auto">
        {SAMPLE_MUSIC[music].name}.
      </bdi>
    </audio>
  ) : null;
}

function MixControls({
  current,
  disabled,
  onSave,
}: {
  current: DemoMix;
  disabled: boolean;
  onSave: SaveDemoEdit;
}) {
  const copyText = useEditorCopy();
  const [dialogueGain, setDialogueGain] = useState(current.dialogueGain);
  const [musicGain, setMusicGain] = useState(current.musicGain);
  const [ducking, setDucking] = useState(current.ducking);
  const [noiseReduction, setNoiseReduction] = useState(current.noiseReduction);
  usePanelDraft(
    dialogueGain !== current.dialogueGain ||
      musicGain !== current.musicGain ||
      ducking !== current.ducking ||
      noiseReduction !== current.noiseReduction,
  );
  // The demonstration uses authored sample peaks and a simple peak-sum estimate.
  const musicPeak = current.music ? 10 ** ((-9 + musicGain - (ducking ? 6 : 0)) / 20) : 0;
  const voicePeak = 10 ** ((-2 + dialogueGain - (noiseReduction ? 1 : 0)) / 20);
  const peak = Math.max(-60, 20 * Math.log10(voicePeak + musicPeak));
  const value = `${peak.toFixed(1)} dBTP`;
  return (
    <fieldset disabled={disabled} className={panelCard}>
      <legend className="px-ui-4 text-sm font-semibold">{copyText("Mix controls")}</legend>
      <StyleRange
        label={copyText("Dialogue gain")}
        unit="dB"
        min={-24}
        max={6}
        value={dialogueGain}
        onChange={setDialogueGain}
      />
      <StyleRange
        label={copyText("Music gain")}
        unit="dB"
        min={-48}
        max={0}
        value={musicGain}
        onChange={setMusicGain}
      />
      <label className="ui-label flex min-h-ui-28 items-center gap-ui-8">
        <input
          className="size-ui-24 accent-(--color-action-default)"
          type="checkbox"
          checked={ducking}
          onChange={(event) => setDucking(event.target.checked)}
        />{" "}
        {copyText("Duck music under dialogue") + " "}
      </label>
      <label className="ui-label flex min-h-ui-28 items-center gap-ui-8">
        <input
          className="size-ui-24 accent-(--color-action-default)"
          type="checkbox"
          checked={noiseReduction}
          onChange={(event) => setNoiseReduction(event.target.checked)}
        />{" "}
        {copyText("Noise reduction") + " "}
      </label>
      <div className="grid gap-ui-4">
        <p className={panelNote} dir="auto">
          {copyText("True-peak guidance") + " "}
          <bdi dir="ltr">≤ −1.5 dBTP</bdi>
        </p>
        <meter
          dir="ltr"
          className="h-ui-16 w-full"
          aria-label={copyText("Simulated sample peak")}
          aria-valuetext={value}
          min={-60}
          max={12}
          low={-60}
          high={-1.5}
          optimum={-12}
          value={Math.min(12, peak)}
        >
          {value}
        </meter>
        <p className={panelNote} dir="auto">
          {copyText("Simulated sample peak") + " "}
          <bdi dir="ltr">{value}</bdi>
          {peak > -1.5 ? ` · ${copyText("Above guidance")}` : ""}
        </p>
      </div>
      <Button
        size="sm"
        variant="primary"
        onClick={() =>
          void onSave({ kind: "mix", values: { dialogueGain, musicGain, noiseReduction, ducking } })
        }
      >
        {copyText("Save demo mix")}
      </Button>
    </fieldset>
  );
}

export function AudioPanel({
  demo,
  mix = DEFAULT_DEMO_MIX,
  blocked,
  onSave,
  inspectorTarget,
}: {
  demo: boolean;
  mix: DemoMix | undefined;
  blocked: string | null;
  onSave: SaveDemoEdit;
  inspectorTarget: HTMLElement | null;
}) {
  const copyText = useEditorCopy();
  const [preview, setPreview] = useState<DemoMusic | null>(null);
  const [recording, setRecording] = useState(false);
  if (!demo)
    return (
      <LiveToolUnavailable tool="Audio">
        {copyText("Music, voiceover and advanced mix controls have no live editing API.") + " "}
      </LiveToolUnavailable>
    );
  const disabled = Boolean(blocked);
  return (
    <div className="grid min-w-0 content-start gap-ui-12">
      <DemoBadge />
      {blocked ? <p className="ui-caption text-status-warning-text">{blocked}</p> : null}
      <section aria-label={copyText("Music library")} className="grid gap-ui-8">
        <h3 className="text-sm font-semibold">{copyText("Music library")}</h3>
        <ul className="grid gap-ui-8">
          {DEMO_MUSIC.map((id) => (
            <li key={id} className={panelCard}>
              <p className="ui-label">
                <bdi lang="en" dir="auto">
                  {SAMPLE_MUSIC[id].name}
                </bdi>
              </p>
              <p className={panelNote} dir="auto">
                <bdi lang="en" dir="auto">
                  {copyText(SAMPLE_MUSIC[id].description)}
                </bdi>
                {" " + copyText("· 4-second demo excerpt") + " "}
              </p>
              <div className="flex flex-wrap gap-ui-8">
                <Button
                  size="sm"
                  aria-expanded={preview === id}
                  onClick={() => setPreview((current) => (current === id ? null : id))}
                >
                  {preview === id ? copyText("Close preview") : copyText("Preview sample")}
                </Button>
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() =>
                    void onSave({ kind: "mix", values: { music: mix.music === id ? null : id } })
                  }
                >
                  {mix.music === id
                    ? copyText("Remove sample music")
                    : copyText("Add sample music")}
                </Button>
              </div>
              {preview === id ? <SamplePlayer music={id} /> : null}
            </li>
          ))}
        </ul>
      </section>
      <PanelInspector target={inspectorTarget}>
        <MixControls key={JSON.stringify(mix)} current={mix} disabled={disabled} onSave={onSave} />
        <section aria-label={copyText("Demo voiceover")} className={panelCard}>
          <h3 className="text-sm font-semibold">{copyText("Voiceover")}</h3>
          <PanelNotice>
            {copyText("Demo recording uses prepared audio. Microphone access is never requested.") +
              " "}
          </PanelNotice>
          {mix.voiceover ? (
            <>
              <audio
                className="w-full"
                aria-label={copyText("Prepared demo voiceover")}
                controls
                src={SAMPLE_VOICE_URL}
                preload="metadata"
              >
                <span lang="en" dir="ltr">
                  This is a sample voiceover.
                </span>
              </audio>
              <p className={panelNote} dir="auto">
                <bdi lang="en" dir="ltr">
                  {copyText("Transcript:")} <bdi lang="en">“This is a sample voiceover.”</bdi>
                </bdi>
              </p>
              <Button
                size="sm"
                disabled={disabled}
                onClick={() => void onSave({ kind: "mix", values: { voiceover: false } })}
              >
                {copyText("Remove demo voiceover")}
              </Button>
            </>
          ) : (
            <>
              <p role="status" className={panelNote} dir="auto">
                {recording ? copyText("Simulated recording in progress.") : ""}
              </p>
              {recording ? (
                <div className="flex flex-wrap gap-ui-8">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={disabled}
                    onClick={async () => {
                      if (await onSave({ kind: "mix", values: { voiceover: true } }))
                        setRecording(false);
                    }}
                  >
                    {copyText("Finish demo recording")}
                  </Button>
                  <Button size="sm" onClick={() => setRecording(false)}>
                    {copyText("Cancel recording")}
                  </Button>
                </div>
              ) : (
                <Button size="sm" disabled={disabled} onClick={() => setRecording(true)}>
                  {copyText("Start demo recording")}
                </Button>
              )}
            </>
          )}
        </section>
      </PanelInspector>
    </div>
  );
}
