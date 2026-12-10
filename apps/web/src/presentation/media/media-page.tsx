"use client";

import { useEffect, useRef, useState } from "react";
import type { DemoMediaPort } from "../../contracts/media-workspace-port";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { MediaLibrary } from "../media-library";
import { MediaWorkspace } from "../media-upload";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Progress } from "../ui/progress";
import { ProjectSection, projectSectionBase } from "../workspace/project-section";
import { useWorkspace } from "../workspace/workspace-provider";
import { useArabicMedia } from "./media-language";

export function MediaPage({
  projectId,
  scenario,
}: {
  projectId: string;
  scenario?: DemoScenarioSummary;
}) {
  const { mode, media, jobs, jobEvents, projects, demoMedia } = useWorkspace();
  const [revision, reload] = useState(0);
  const demo = mode.kind === "demo";
  const base = projectSectionBase(projectId, demo);
  const arabic = useArabicMedia();
  const uploaded = () => reload((value) => value + 1);

  return (
    <ProjectSection
      projectId={projectId}
      currentPath={`${base}/media`}
      section="media"
      scenario={scenario}
    >
      {(project) => (
        <div className="grid gap-ui-20">
          <header className="flex flex-wrap items-start justify-between gap-ui-12">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">
                {arabic ? "مكتبة الوسائط" : "Media library"}
              </h1>
              <p className="ui-body mt-ui-8 text-text-secondary">
                {arabic
                  ? "تصفّح فيديوهات المشروع وتابع جاهزيتها."
                  : "Browse source videos and track their readiness."}
              </p>
            </div>
            <div>
              {demo ? (
                demoMedia && <DemoUpload api={demoMedia} projectId={projectId} onAdded={uploaded} />
              ) : (
                <MediaWorkspace
                  project={project}
                  api={projects}
                  jobApi={jobs}
                  jobStream={jobEvents}
                  onUploaded={uploaded}
                  dialog
                />
              )}
            </div>
          </header>
          <MediaLibrary
            projectId={project.id}
            api={media}
            stream={jobEvents}
            refreshToken={revision}
            jobApi={demo ? undefined : jobs}
            canRetry={!demo && project.role !== "viewer"}
            dedicated
            demo={demo}
          />
        </div>
      )}
    </ProjectSection>
  );
}

function DemoUpload({
  api,
  projectId,
  onAdded,
}: {
  api: DemoMediaPort;
  projectId: string;
  onAdded: () => void;
}) {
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
    try {
      const result = await api.addSample(projectId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result.kind === "success") {
        setMessage("Sample source added.");
        onAdded();
      } else if (result.kind !== "cancelled") setMessage(result.message);
    } catch {
      if (!controller.signal.aborted) setMessage("The sample could not be added.");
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
      onOpenChange={setOpen}
      variant="default"
      title="Add sample video"
      description="Add a prepared fixture to this demo project. The demo never reads files from your device."
      trigger={
        <Button size="lg" variant="primary">
          Add sample video
        </Button>
      }
    >
      {busy && <Progress label="Adding sample video" state="indeterminate" />}
      <p className="ui-body mb-ui-12 text-text-secondary" role="status">
        {message}
      </p>
      <div className="flex flex-wrap gap-ui-8">
        <Button size="md" variant="primary" loading={busy} onClick={() => void add()}>
          Add sample source
        </Button>
        {busy && (
          <Button size="md" onClick={() => request.current?.abort()}>
            Cancel
          </Button>
        )}
      </div>
    </Dialog>
  );
}
