"use client";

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
        Licensing, upload, quarantine approval and generated components are planned.
      </PanelNotice>
      {assets?.availability.list.available && !outcome ? (
        <p role="status" className={panelNote} dir="auto">
          Loading sample asset review…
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
                  ? "Sample approved"
                  : item.eligibility === "rejected"
                    ? "Sample rejected"
                    : "Sample pending review"}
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
  if (!demo)
    return (
      <LiveToolUnavailable tool="Assets and brand kits">
        Project fonts, logos, colours, asset approval and uploads are planned.
      </LiveToolUnavailable>
    );
  return (
    <div className="grid min-w-0 content-start gap-ui-12">
      <DemoBadge />
      <p className={panelNote} dir="auto">
        Cairo at First Light sample brand kit
      </p>
      <Tabs
        label="Sample brand kit"
        options={[
          {
            value: "fonts",
            label: "Fonts",
            panel: (
              <div className="grid gap-ui-8">
                <div className={panelCard}>
                  <p className="ui-label">Inter</p>
                  <p lang="en" dir="ltr" className="font-sans">
                    Cairo at First Light
                  </p>
                  <p className={panelNote} dir="auto">
                    Latin display and interface
                  </p>
                </div>
                <div className={panelCard}>
                  <p className="ui-label">Noto Sans Arabic</p>
                  <p lang="ar" dir="rtl">
                    القاهرة عند الفجر
                  </p>
                  <p className={panelNote} dir="auto">
                    Arabic display and captions
                  </p>
                </div>
                <p className={panelNote} dir="auto">
                  Custom font uploads and project font roles are planned.
                </p>
              </div>
            ),
          },
          {
            value: "logos",
            label: "Logos",
            panel: (
              <div className="grid gap-ui-8">
                {["Primary mark", "Reverse mark"].map((name, index) => (
                  <div key={name} className={panelCard}>
                    <p className="ui-label">{name}</p>
                    <p
                      className={`rounded-6 p-ui-8 text-center font-semibold ${index === 0 ? "bg-[#15171c] text-[#fff8ed]" : "bg-[#fff8ed] text-[#15171c]"}`}
                    >
                      Cairo at First Light
                    </p>
                    <p className={panelNote} dir="auto">
                      Sample wordmark · project use
                    </p>
                  </div>
                ))}
                <p className={panelNote} dir="auto">
                  Logo upload and management are planned.
                </p>
              </div>
            ),
          },
          {
            value: "colours",
            label: "Colours",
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
                      {name}{" "}
                      <bdi dir="ltr" className="timecode">
                        {value}
                      </bdi>
                    </p>
                    <p className={panelNote} dir="auto">
                      {role}
                    </p>
                  </div>
                ))}
                <p className={panelNote} dir="auto">
                  Editing and applying project palettes is planned.
                </p>
              </div>
            ),
          },
          {
            value: "review",
            label: "Review",
            panel: <AssetReview assets={assets} projectId={projectId} />,
          },
        ]}
      />
    </div>
  );
}
