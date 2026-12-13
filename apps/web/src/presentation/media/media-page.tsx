"use client";

import { useEffect, useRef, useState } from "react";
import type { DemoMediaPort } from "../../contracts/media-workspace-port";
import type { ProjectRecord } from "../../project-contract";
import type { HashOptions } from "../sha256-file";
import { displayText } from "../text/display-text";
import { MediaLibrary } from "../media-library";
import { MediaWorkspace } from "../media-upload";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Progress } from "../ui/progress";
import { useWorkspace } from "../workspace/workspace-provider";
import { takeMediaRemovalNotice } from "./media-removal-notice";
import {
  demoAddSampleVideoLabel,
  demoRemovedSampleMessage,
  useArabicMedia,
} from "./media-language";

export function MediaPanel({
  project,
  hashFile,
  inlineUpload = false,
}: {
  project: ProjectRecord;
  hashFile?: (file: Blob, options?: HashOptions) => Promise<string>;
  inlineUpload?: boolean;
}) {
  const { mode, media, jobs, jobEvents, projects, demoMedia } = useWorkspace();
  const demo = mode.kind === "demo";
  const [revision, reload] = useState(0);
  const [removed, setRemoved] = useState(false);
  useEffect(() => demoMedia?.subscribe(() => reload((value) => value + 1)), [demoMedia]);
  useEffect(() => {
    if (demo && takeMediaRemovalNotice(project.id)) setRemoved(true);
  }, [demo, project.id]);
  const arabic = useArabicMedia();
  const uploaded = () => reload((value) => value + 1);
  const upload = demo ? (
    demoMedia && <DemoUpload api={demoMedia} projectId={project.id} onRefresh={uploaded} />
  ) : (
    <MediaWorkspace
      project={project}
      api={projects}
      jobApi={jobs}
      jobStream={jobEvents}
      onUploaded={uploaded}
      {...(hashFile ? { hashFile } : {})}
      dialog={!inlineUpload}
    />
  );
  return (
    <div className="grid gap-ui-20">
      <header className="flex flex-wrap items-start justify-between gap-ui-12">
        <div>
          <h2 className="text-latin-heading-2 font-semibold tracking-tight">
            {arabic ? "مكتبة الوسائط" : "Media library"}
          </h2>
          <p className="ui-body mt-ui-8 text-text-secondary">
            {arabic
              ? "تصفّح فيديوهات المشروع وتابع جاهزيتها."
              : "Browse source videos and track their readiness."}
          </p>
        </div>
        {inlineUpload ? (
          <Button size="md" asChild>
            <a href={`/projects/${encodeURIComponent(project.id)}/media`}>
              {arabic ? "فتح مكتبة الوسائط" : "Open media library"}
            </a>
          </Button>
        ) : (
          <div>{upload}</div>
        )}
      </header>
      {inlineUpload && upload}
      {demo && (
        <p role="status" className={removed ? "ui-body text-text-secondary" : "sr-only"}>
          {removed ? demoRemovedSampleMessage(arabic) : ""}
        </p>
      )}
      <MediaLibrary
        projectId={project.id}
        api={media}
        stream={jobEvents}
        refreshToken={revision}
        jobApi={demo ? undefined : jobs}
        canRetry={!demo && project.role !== "viewer"}
        dedicated
        legacyActions={inlineUpload}
        demo={demo}
      />
    </div>
  );
}

export function DemoUpload({
  api,
  projectId,
  onRefresh,
}: {
  api: DemoMediaPort;
  projectId: string;
  onRefresh: () => void;
}) {
  const arabic = useArabicMedia();
  const title = demoAddSampleVideoLabel(arabic);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function add() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage("");
    const failure = arabic ? "تعذّرت إضافة المصدر التجريبي." : "The sample could not be added.";
    try {
      const result = await api.addSample(projectId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result.kind === "success") {
        if (result.data.status === "added") {
          setMessage(arabic ? "تمت إضافة المصدر التجريبي." : "Sample source added.");
        } else {
          setMessage(
            arabic
              ? "الفيديو التجريبي موجود بالفعل في المكتبة."
              : "The sample is already in the library.",
          );
        }
        onRefresh();
      } else if (result.kind !== "cancelled") setMessage(failure);
    } catch {
      if (!controller.signal.aborted) setMessage(failure);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setMessage("");
        else request.current?.abort();
        setOpen(next);
      }}
      variant="default"
      closeLabel={arabic ? "إغلاق" : "Close"}
      title={title}
      description={
        arabic
          ? "أضف فيديو جاهزًا إلى مكتبة الوسائط النموذجية في هذا السيناريو. لا يقرأ العرض التجريبي ملفات من جهازك."
          : "Add a prepared video to this scenario’s sample media library. The demo never reads files from your device."
      }
      trigger={
        <Button size="lg" variant="primary">
          {title}
        </Button>
      }
    >
      {busy && (
        <Progress
          label={arabic ? "جارٍ إضافة الفيديو التجريبي" : "Adding sample video"}
          state="indeterminate"
        />
      )}
      <p className="ui-body mb-ui-12 text-text-secondary" role="status">
        <bdi dir="auto">{displayText(message)}</bdi>
      </p>
      <div className="flex flex-wrap gap-ui-8">
        <Button
          size="md"
          variant="primary"
          aria-disabled={busy || undefined}
          onClick={() => void add()}
        >
          {arabic ? "إضافة المصدر التجريبي" : "Add sample source"}
        </Button>
        {busy && (
          <Button size="md" onClick={() => request.current?.abort()}>
            {arabic ? "إلغاء" : "Cancel"}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
