"use client";

import { X } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import type { EditorTimeline } from "../../editor-contract";
import { Banner } from "../ui/banner";
import { Button, IconButton } from "../ui/button";
import { Select } from "../ui/fields";
import { ExportProjectName } from "./export-project-name";
import { exportCopy, type ExportLocale } from "./export-copy";
import {
  demoResolution,
  sourceAspect,
  type DemoExportSettings,
  type ExportBlocker,
  type ExportMode,
} from "./export-model";

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: ExportMode;
  locale?: ExportLocale;
  projectName: string;
  timeline: EditorTimeline | null;
  blockers: readonly ExportBlocker[];
  settings: DemoExportSettings;
  onSettingsChange: (settings: DemoExportSettings) => void;
  onSubmit: () => void;
  pending?: boolean;
  issue?: { title: string; description?: string };
}

export function ExportDialog({
  open,
  onOpenChange,
  mode,
  locale = "en",
  projectName,
  timeline,
  blockers,
  settings,
  onSettingsChange,
  onSubmit,
  pending = false,
  issue,
}: ExportDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFocus = useRef<HTMLButtonElement>(null);
  const copy = exportCopy(locale);
  const demo = mode === "demo";
  const composition = timeline?.timeline.composition;
  const ready = blockers.length === 0 && Boolean(timeline);
  const canSubmit = ready && !pending;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const origin = element.ownerDocument.activeElement;
    element.showModal();
    initialFocus.current?.focus();
    return () => {
      element.close();
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={dialog}
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange(false);
      }}
      className="ui-dialog w-[min(780px,calc(100%-2rem))] max-w-none overscroll-contain rounded-12 border border-line bg-surface-raised p-ui-16 text-text-primary shadow-ui-overlay backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-surface-overlay sm:p-ui-28"
    >
      <div className="flex items-start justify-between gap-ui-12">
        <h2 id={`${id}-title`} className="text-2xl font-semibold">
          {copy.exportVideo}
        </h2>
        <IconButton
          aria-label={copy.close}
          icon={<X size={16} />}
          onClick={() => onOpenChange(false)}
        />
      </div>
      <p id={`${id}-description`} className="ui-body mt-ui-4 text-text-secondary">
        {demo ? copy.demoDescription : copy.liveDescription}{" "}
        <ExportProjectName name={projectName} locale={locale} demo={demo} />.
      </p>
      <form
        className="mt-ui-16 grid gap-ui-16"
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) onSubmit();
        }}
      >
        <div className="grid min-w-0 gap-ui-16 sm:grid-cols-2">
          {demo ? (
            <>
              <Select
                label={copy.preset}
                value={settings.preset}
                disabled={pending}
                onChange={(event) => {
                  const preview = event.currentTarget.value === "preview";
                  onSettingsChange({
                    ...settings,
                    preset: preview ? "preview" : "reels",
                    aspect: "9:16",
                    quality: preview ? "standard" : "high",
                  });
                }}
              >
                <option value="reels">{copy.reels}</option>
                <option value="preview">{copy.previewPreset}</option>
              </Select>
              <FixedSetting label={copy.resolution} value={demoResolution(settings)} />
              <Select
                label={copy.aspect}
                value={settings.aspect}
                disabled={pending}
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    aspect: event.currentTarget.value as DemoExportSettings["aspect"],
                  })
                }
              >
                <option value="9:16">9:16</option>
                <option value="1:1">1:1</option>
                <option value="16:9">16:9</option>
              </Select>
              <FixedSetting label={copy.format} value={copy.sampleCodec} />
              <Select
                label={copy.quality}
                value={settings.quality}
                disabled={pending}
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    quality: event.currentTarget.value === "standard" ? "standard" : "high",
                  })
                }
              >
                <option value="high">{copy.high}</option>
                <option value="standard">{copy.standard}</option>
              </Select>
              <Select
                label={copy.captions}
                value={settings.captions}
                disabled={pending}
                onChange={(event) =>
                  onSettingsChange({
                    ...settings,
                    captions: event.currentTarget.value as DemoExportSettings["captions"],
                  })
                }
              >
                <option value="burn">{copy.sampleBurn}</option>
                <option value="burn-srt">{copy.burnSrt}</option>
                <option value="burn-vtt">{copy.burnVtt}</option>
                <option value="srt">{copy.srtOnly}</option>
                <option value="vtt">{copy.vttOnly}</option>
              </Select>
            </>
          ) : (
            <>
              <FixedSetting label={copy.preset} value={copy.source} />
              <FixedSetting
                label={copy.resolution}
                value={composition ? `${composition.width} × ${composition.height}` : "—"}
              />
              <FixedSetting
                label={copy.aspect}
                value={(composition && sourceAspect(composition)) || "—"}
              />
              <FixedSetting label={copy.format} value={copy.codec} />
              <FixedSetting label={copy.quality} value={copy.defaultQuality} />
              <FixedSetting
                label={copy.captions}
                value={timeline?.timeline.captionsV1?.length ? copy.burnIn : copy.noCaptions}
              />
            </>
          )}
        </div>
        <Banner
          variant={demo ? "demo" : "info"}
          title={demo ? copy.simulated : copy.saved}
          description={demo ? copy.sampleOptions : copy.liveOptions}
        />
        <div aria-live="polite" className="empty:hidden">
          {!ready && (
            <Banner variant="error" title={copy.blocked}>
              <ul className="ui-body">
                {(blockers.length ? blockers : (["missingTimeline"] as const)).map((blocker) => (
                  <li key={blocker}>{copy[blocker]}</li>
                ))}
              </ul>
            </Banner>
          )}
        </div>
        {issue && (
          <Banner
            variant="error"
            role="alert"
            title={issue.title}
            description={issue.description}
          />
        )}
        <div className="flex flex-wrap gap-ui-8">
          <Button
            ref={canSubmit ? initialFocus : null}
            size="md"
            variant="primary"
            type="submit"
            disabled={!canSubmit}
          >
            {pending ? copy.starts : demo ? copy.startSample : copy.start}
          </Button>
          <Button
            ref={canSubmit ? null : initialFocus}
            size="md"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            {pending ? copy.close : copy.cancel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function FixedSetting({ label, value }: { label: string; value: string }) {
  return (
    <dl className="grid min-w-0 gap-ui-4">
      <dt className="ui-label">{label}</dt>
      <dd className="ui-body flex min-h-ui-36 items-center rounded-6 border border-line bg-surface-sunken px-ui-12 text-text-secondary">
        <bdi>{value}</bdi>
      </dd>
    </dl>
  );
}
