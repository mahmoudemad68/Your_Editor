"use client";

import { useEditorCopy } from "../copy";

import { useEffect, useState } from "react";
import type { AssetsPort, AssetSummary } from "../../../contracts/assets-port";
import { displayText } from "../../text/display-text";
import { Badge } from "../../ui/badge";
import { Tabs } from "../../ui/tabs";
import { DemoBadge, LiveToolUnavailable, panelCard, panelNote, PanelNotice } from "./panel-ui";

const BRAND = [
  { name: "Amber", value: "#ffbf47", role: "Accent and keyword" },
  { name: "Ink", value: "#15171c", role: "Background" },
  { name: "Warm white", value: "#fff8ed", role: "Main title" },
];

function AssetReview({ projectId, assets }: { projectId: string; assets: AssetsPort | null }) {
  const copyText = useEditorCopy();
  const [outcome, setOutcome] = useState<{
    items: readonly AssetSummary[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!assets?.availability.list.available) return;
    const controller = new AbortController();
    const kinds = ["font", "audio", "component", "graphic"] as const;
    void Promise.all(
      kinds.map((kind) => assets.list(projectId, kind, { signal: controller.signal })),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const items = results.flatMap((result) => (result.kind === "success" ? result.data : []));
      const failed = results.find(
        (result) => result.kind !== "success" && result.kind !== "cancelled",
      );
      setOutcome({ items, error: failed && "message" in failed ? failed.message : null });
    });
    return () => controller.abort();
  }, [assets, projectId]);

  return (
    <div className="grid gap-ui-8">
      <PanelNotice>
        {copyText("Licensing, upload, quarantine approval and generated components are planned.") +
          " "}
      </PanelNotice>
      {assets?.availability.list.available && !outcome ? (
        <p role="status" className={panelNote} dir="auto">
          {copyText("Loading sample asset review…")}
        </p>
      ) : null}
      {outcome?.error ? (
        <p role="alert" className="ui-caption text-status-danger-text">
          {outcome.error}
        </p>
      ) : null}
      {outcome?.items.length ? (
        <ul className="grid gap-ui-8">
          {outcome.items.map((item) => (
            <li key={item.assetId} className={panelCard}>
              <bdi dir="auto" className="ui-label overflow-anywhere">
                {displayText(item.name)}
              </bdi>
              <Badge tone={item.eligibility === "approved" ? "success" : "warning"}>
                {item.eligibility === "approved"
                  ? copyText("Sample approved")
                  : item.eligibility === "rejected"
                    ? copyText("Sample rejected")
                    : copyText("Sample pending review")}
              </Badge>
              <p className={panelNote} dir="auto">
                <bdi dir="auto">{displayText(item.licence)}</bdi>
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function AssetsPanel({
  demo,
  assets,
  projectId,
}: {
  demo: boolean;
  assets: AssetsPort | null;
  projectId: string;
}) {
  const copyText = useEditorCopy();
  if (!demo)
    return (
      <LiveToolUnavailable tool="Assets and brand kits">
        {copyText("Project fonts, logos, colours, asset approval and uploads are planned.") + " "}
      </LiveToolUnavailable>
    );
  return (
    <div className="grid min-w-0 content-start gap-ui-12">
      <DemoBadge />
      <p className={panelNote} dir="auto">
        {copyText("Cairo at First Light sample brand kit")}
      </p>
      <Tabs
        label={copyText("Sample brand kit")}
        options={[
          {
            value: "fonts",
            label: copyText("Fonts"),
            panel: (
              <div className="grid gap-ui-8">
                <div className={panelCard}>
                  <p className="ui-label" lang="en" dir="ltr">
                    Inter
                  </p>
                  <p lang="en" dir="ltr" className="font-sans">
                    Cairo at First Light
                  </p>
                  <p className={panelNote} dir="auto">
                    {copyText("Latin display and interface")}
                  </p>
                </div>
                <div className={panelCard}>
                  <p className="ui-label" lang="en" dir="ltr">
                    Noto Sans Arabic
                  </p>
                  <p lang="ar" dir="rtl">
                    القاهرة عند الفجر
                  </p>
                  <p className={panelNote} dir="auto">
                    {copyText("Arabic display and captions")}
                  </p>
                </div>
                <p className={panelNote} dir="auto">
                  {copyText("Custom font uploads and project font roles are planned.")}
                </p>
              </div>
            ),
          },
          {
            value: "logos",
            label: copyText("Logos"),
            panel: (
              <div className="grid gap-ui-8">
                {[copyText("Primary mark"), copyText("Reverse mark")].map((name, index) => (
                  <div key={name} className={panelCard}>
                    <p className="ui-label">{copyText(name)}</p>
                    <p
                      className={`rounded-6 p-ui-8 text-center font-semibold ${index === 0 ? "bg-[#15171c] text-[#fff8ed]" : "bg-[#fff8ed] text-[#15171c]"}`}
                      lang="en"
                      dir="auto"
                    >
                      Cairo at First Light
                    </p>
                    <p className={panelNote} dir="auto">
                      {copyText("Sample wordmark · project use")}
                    </p>
                  </div>
                ))}
                <p className={panelNote} dir="auto">
                  {copyText("Logo upload and management are planned.")}
                </p>
              </div>
            ),
          },
          {
            value: "colours",
            label: copyText("Colours"),
            panel: (
              <div className="grid gap-ui-8">
                {BRAND.map(({ name, value, role }) => (
                  <div className={panelCard} key={name}>
                    <div
                      aria-hidden="true"
                      className="h-ui-32 rounded-4 border border-border-strong"
                      style={{ backgroundColor: value }}
                    />
                    <p className="ui-label">
                      {copyText(name)}{" "}
                      <bdi dir="ltr" className="timecode">
                        {value}
                      </bdi>
                    </p>
                    <p className={panelNote} dir="auto">
                      {copyText(role)}
                    </p>
                  </div>
                ))}
                <p className={panelNote} dir="auto">
                  {copyText("Editing and applying project palettes is planned.")}
                </p>
              </div>
            ),
          },
          {
            value: "review",
            label: copyText("Review"),
            panel: <AssetReview assets={assets} projectId={projectId} />,
          },
        ]}
      />
    </div>
  );
}
