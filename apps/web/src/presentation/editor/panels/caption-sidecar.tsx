"use client";

import { usePreferences } from "../../preferences-provider";
import { localizeEditorError } from "../capability-copy";
import { useEditorCopy } from "../copy";

import { useEffect, useRef, useState } from "react";
import type { ApiResult } from "../../../project-contract";
import type { DemoPanelTimeline } from "../../../contracts/demo-panels-port";
import { Button } from "../../ui/button";
import { serializeSidecar, type SidecarFormat } from "./caption-model";
import { panelCard, panelField, panelNote } from "./panel-ui";

type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "ready"; format: SidecarFormat; content: string };

export function CaptionSidecar({
  ready,
  prepare,
}: {
  ready: boolean;
  prepare: (signal: AbortSignal) => Promise<ApiResult<DemoPanelTimeline>>;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const [format, setFormat] = useState<SidecarFormat>("srt");
  const [state, setState] = useState<State>({ kind: "idle" });
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function start() {
    if (!ready || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "pending" });
    try {
      const result = await prepare(controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) throw new Error(result.message);
      setState({ kind: "ready", format, content: serializeSidecar(result.data, format) });
    } catch (failure) {
      if (!controller.signal.aborted)
        setState({
          kind: "error",
          message: localizeEditorError(
            failure instanceof Error ? failure.message : "The sample could not be prepared.",
            language,
          ),
        });
    } finally {
      request.current = null;
    }
  }

  return (
    <section aria-label={copyText("Demo caption file")} className={panelCard}>
      <h3 className="ui-label">{copyText("Caption sidecar · Demo")}</h3>
      <p className={panelNote} dir="auto">
        {copyText("Export retained captions from the current sample timeline.")}
      </p>
      <label className="ui-label grid gap-ui-4">
        {copyText("Caption file format") + " "}
        <select
          disabled={state.kind === "pending"}
          value={format}
          className={panelField}
          onChange={(event) => {
            setState({ kind: "idle" });
            setFormat(event.target.value as SidecarFormat);
          }}
        >
          <option value="srt">SubRip (SRT)</option>
          <option value="vtt">WebVTT</option>
        </select>
      </label>
      <Button size="sm" disabled={!ready || state.kind === "pending"} onClick={() => void start()}>
        {state.kind === "error"
          ? copyText("Retry demo caption file")
          : copyText("Prepare demo caption file")}
      </Button>
      <p role="status" className={panelNote} dir="auto">
        {state.kind === "pending"
          ? copyText("Preparing sample caption file…")
          : state.kind === "ready"
            ? copyText("Sample caption file ready.")
            : !ready
              ? copyText("No sample captions to export.")
              : ""}
      </p>
      {state.kind === "error" ? (
        <p role="alert" className="ui-caption text-status-danger-text">
          {state.message}
        </p>
      ) : null}
      {state.kind === "ready" ? (
        <Button asChild size="sm">
          <a
            href={`data:${state.format === "vtt" ? "text/vtt" : "application/x-subrip"};charset=utf-8,${encodeURIComponent(state.content)}`}
            download={`demo-captions.${state.format}`}
          >
            {copyText("Download demo") + " "}
            {state.format === "srt" ? "SRT" : "WebVTT"}
          </a>
        </Button>
      ) : null}
    </section>
  );
}
