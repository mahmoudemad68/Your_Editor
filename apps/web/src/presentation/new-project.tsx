"use client";

import { CircleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { PLATFORM_PRESETS, platformName, platformPreset } from "../contracts/platform-presets";
import type { ProjectRecord } from "../project-contract";
import { autoDir, localizeWorkspaceMessage, projectName, useMessages } from "./i18n";
import {
  ASPECT_RATIOS,
  DURATIONS,
  EMPTY_DRAFT,
  LAST_SETUP_STEP,
  PROMPT_LIMIT,
  browserDraftStorage,
  readDraft,
  writeDraft,
  type NewProjectDraft,
} from "./new-project-draft";
import { NewProjectFootage } from "./new-project-footage";
import { sessionClient, type SessionClient } from "./session-client";
import type { HashOptions } from "./sha256-file";
import { contentLanguage } from "./text/content-language";
import { displayText } from "./text/display-text";
import { Banner } from "./ui/banner";
import { Button } from "./ui/button";
import { Select, TextField, Textarea } from "./ui/fields";
import { Progress } from "./ui/progress";
import { Skeleton } from "./ui/surfaces";
import { useWorkspace } from "./workspace/workspace-provider";

/**
 * New project wizard: name, format, prompt, review, then footage and start. The API stores only
 * the name, so the rest of the draft stays in this browser, per account, until a run starts.
 */
export function NewProjectWizard({
  hashFile,
  navigate = (path) => window.location.assign(path),
  session = sessionClient,
}: {
  hashFile?: (file: Blob, options?: HashOptions) => Promise<string>;
  navigate?: (path: string) => void;
  session?: Pick<SessionClient, "subscribe" | "getSnapshot" | "getServerSnapshot">;
}) {
  const { projects } = useWorkspace();
  const t = useMessages();
  const copy = t.newProject;
  const identity = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getServerSnapshot,
  );
  const userId = identity.status === "authenticated" ? identity.user.id : null;
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [owner, setOwner] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [created, setCreated] = useState<ProjectRecord | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);

  useEffect(() => {
    if (userId === null || owner === userId) return;
    const saved = readDraft(browserDraftStorage(), userId);
    setDraft(saved ?? EMPTY_DRAFT);
    setRestored(saved !== null);
    setCreated(null);
    setOwner(userId);
  }, [owner, userId]);
  useEffect(() => {
    if (owner !== null) writeDraft(browserDraftStorage(), owner, draft);
  }, [draft, owner]);

  const footage = draft.projectId !== null;
  const step = footage ? LAST_SETUP_STEP + 1 : draft.step;
  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    heading.current?.focus();
  }, [step]);

  const update = (change: Partial<NewProjectDraft>) =>
    setDraft((current) => ({ ...current, ...change }));
  function go(next: number) {
    focusStep.current = true;
    update({ step: next });
  }
  function discard() {
    focusStep.current = step !== 0;
    setDraft(EMPTY_DRAFT);
    setRestored(false);
    setCreated(null);
    setNameError(null);
    setPromptError(null);
    setCreateError(null);
  }

  /** The first incomplete step, with its message shown, or null when the draft can be created. */
  function firstProblem(until: number): number | null {
    if (draft.name.trim().length === 0) {
      setNameError(t.dashboard.nameRequired);
      return 0;
    }
    const length = draft.prompt.trim().length;
    if (until >= 2 && (length === 0 || length > PROMPT_LIMIT)) {
      setPromptError(length === 0 ? copy.promptRequired : copy.promptTooLong);
      return 2;
    }
    return null;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (firstProblem(step) === null) return go(step + 1);
    document.getElementById(step === 0 ? "new-project-name" : "new-project-prompt")?.focus();
  }

  async function create() {
    if (pending) return;
    // A restored draft can open on the review step with an earlier step incomplete.
    const problem = firstProblem(LAST_SETUP_STEP);
    if (problem !== null) return go(problem);
    setPending(true);
    setCreateError(null);
    const result = await projects.createProject(draft.name.trim());
    setPending(false);
    if (!result.ok) {
      setCreateError(
        result.status === 401
          ? t.dashboard.signInRequired
          : localizeWorkspaceMessage(result.message, t.language),
      );
      return;
    }
    focusStep.current = true;
    setRestored(false);
    setCreated(result.data);
    update({ projectId: result.data.id });
  }

  const started = useCallback(
    (runId: string) => {
      const { projectId } = draft;
      if (owner !== null) writeDraft(browserDraftStorage(), owner, null);
      navigate(`/projects/${encodeURIComponent(projectId!)}/runs/${encodeURIComponent(runId)}`);
    },
    [draft, navigate, owner],
  );

  const titles = copy.steps;
  const { brief } = draft;

  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <div className="mx-auto grid max-w-3xl gap-ui-24">
        <div>
          <p className="text-sm text-text-secondary">{copy.stepOf(step + 1, titles.length)}</p>
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{copy.title}</h1>
        </div>
        <Progress
          kind="stepper"
          label={copy.title}
          stages={titles}
          currentStage={step}
          statusLabels={t.common.stepStatus}
        />
        {restored && (
          <Banner role="status" title={copy.draftRestored}>
            {/* A project that is still being created would attach itself to the emptied draft. */}
            <Button size="sm" className="mt-ui-8" disabled={pending} onClick={discard}>
              {footage ? copy.startAnother : copy.discardDraft}
            </Button>
          </Banner>
        )}
        <section
          aria-labelledby="wizard-step"
          className="grid min-w-0 gap-ui-16 rounded-12 border border-border-default bg-surface p-ui-20"
        >
          <h2
            id="wizard-step"
            ref={heading}
            tabIndex={-1}
            className="text-latin-heading-2 font-semibold outline-none"
          >
            {titles[step]}
          </h2>
          {step === 0 && (
            <form noValidate onSubmit={submit} className="grid gap-ui-12">
              <p className="text-text-secondary">{copy.nameIntro}</p>
              <TextField
                id="new-project-name"
                label={t.dashboard.nameLabel}
                helper={copy.nameHelp}
                error={nameError ?? undefined}
                value={draft.name}
                dir={autoDir(draft.name)}
                onChange={(event) => {
                  setNameError(null);
                  update({ name: event.target.value });
                }}
                autoComplete="off"
                required
                enterKeyHint="next"
              />
              <WizardActions onBack={null} nextLabel={t.common.next} submit />
            </form>
          )}
          {step === 1 && (
            <form noValidate onSubmit={submit} className="grid gap-ui-16">
              <p className="text-text-secondary">{copy.setupIntro}</p>
              <div className="grid gap-ui-12 md:grid-cols-2">
                <Select
                  label={copy.platform}
                  value={brief.platform}
                  onChange={(event) => {
                    const preset = platformPreset(event.target.value);
                    if (preset)
                      update({
                        brief: { ...brief, platform: preset.id, aspectRatio: preset.aspect },
                      });
                  }}
                >
                  {PLATFORM_PRESETS.map(({ id }) => (
                    <option key={id} value={id}>
                      {platformName(id, t.language)}
                    </option>
                  ))}
                </Select>
                <Select
                  label={copy.aspectRatio}
                  helper={copy.aspectHelp}
                  value={brief.aspectRatio}
                  onChange={(event) => {
                    const aspectRatio = ASPECT_RATIOS.find((item) => item === event.target.value);
                    if (aspectRatio) update({ brief: { ...brief, aspectRatio } });
                  }}
                >
                  {ASPECT_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {copy.aspectRatios[ratio]}
                    </option>
                  ))}
                </Select>
                <Select
                  label={copy.duration}
                  value={String(brief.durationSeconds)}
                  onChange={(event) =>
                    update({ brief: { ...brief, durationSeconds: Number(event.target.value) } })
                  }
                >
                  {DURATIONS.map((seconds) => (
                    <option key={seconds} value={String(seconds)}>
                      {copy.durationValue(seconds)}
                    </option>
                  ))}
                </Select>
              </div>
              <WizardActions onBack={() => go(0)} nextLabel={t.common.next} submit />
            </form>
          )}
          {step === 2 && (
            <form noValidate onSubmit={submit} className="grid gap-ui-12">
              <p className="text-text-secondary">{copy.promptIntro}</p>
              <Textarea
                id="new-project-prompt"
                label={copy.promptLabel}
                helper={copy.promptHelp}
                error={promptError ?? undefined}
                placeholder={copy.promptPlaceholder}
                value={draft.prompt}
                dir={autoDir(draft.prompt)}
                rows={5}
                required
                className="field-sizing-content max-h-80"
                onChange={(event) => {
                  setPromptError(null);
                  update({ prompt: event.target.value });
                }}
              />
              <WizardActions onBack={() => go(1)} nextLabel={t.common.next} submit />
            </form>
          )}
          {step === LAST_SETUP_STEP && (
            <div className="grid gap-ui-16">
              <p className="text-text-secondary">{copy.reviewIntro}</p>
              <dl className="grid gap-ui-8 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <ReviewRow label={copy.nameRow}>
                  <bdi dir="auto" lang={contentLanguage(draft.name)}>
                    {displayText(draft.name.trim())}
                  </bdi>
                </ReviewRow>
                <ReviewRow label={copy.formatRow}>
                  {[
                    platformName(brief.platform, t.language),
                    copy.aspectRatios[brief.aspectRatio],
                    copy.durationValue(brief.durationSeconds),
                  ].join(" · ")}
                </ReviewRow>
                <ReviewRow label={copy.promptRow}>
                  <p
                    dir="auto"
                    lang={contentLanguage(draft.prompt)}
                    className="whitespace-pre-wrap font-normal"
                  >
                    {draft.prompt.trim()}
                  </p>
                </ReviewRow>
              </dl>
              <p className="ui-caption text-text-secondary">{copy.deviceOnly}</p>
              {createError ? (
                <div
                  role="alert"
                  className="flex items-start gap-ui-8 rounded-8 border border-current bg-status-danger-surface p-ui-12 text-sm text-status-danger-text"
                >
                  <CircleAlert
                    aria-hidden="true"
                    size={18}
                    strokeWidth={1.5}
                    className="mt-0.5 shrink-0"
                  />
                  <span className="overflow-anywhere min-w-0">
                    <strong className="block">{copy.createError}</strong>
                    {createError}
                  </span>
                </div>
              ) : null}
              <WizardActions
                onBack={() => go(2)}
                nextLabel={pending ? copy.creating : copy.create}
                onNext={() => void create()}
                loading={pending}
              />
            </div>
          )}
          {draft.projectId !== null && (
            <CreatedProject
              key={draft.projectId}
              projectId={draft.projectId}
              created={created}
              onDiscard={discard}
            >
              {(project) => (
                <NewProjectFootage
                  project={project}
                  draft={draft}
                  onStarted={started}
                  {...(hashFile ? { hashFile } : {})}
                />
              )}
            </CreatedProject>
          )}
        </section>
      </div>
    </main>
  );
}

function ReviewRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-secondary">{label}</dt>
      <dd className="overflow-anywhere min-w-0 font-semibold">{children}</dd>
    </>
  );
}

/** Supplies the created project, or loads it again when the wizard continues a saved draft. */
function CreatedProject({
  projectId,
  created,
  onDiscard,
  children,
}: {
  projectId: string;
  created: ProjectRecord | null;
  onDiscard: () => void;
  children: (project: ProjectRecord) => ReactNode;
}) {
  const { projects } = useWorkspace();
  const t = useMessages();
  const copy = t.newProject;
  const [project, setProject] = useState(created?.id === projectId ? created : null);
  const [problem, setProblem] = useState<"missing" | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loaded = project !== null;
  useEffect(() => {
    if (loaded) return;
    let current = true;
    setProblem(null);
    void projects.listProjects().then((result) => {
      if (!current) return;
      const found = result.ok ? result.data.find((item) => item.id === projectId) : undefined;
      if (found) setProject(found);
      else setProblem(result.ok ? "missing" : "failed");
    });
    return () => {
      current = false;
    };
  }, [attempt, loaded, projectId, projects]);

  if (project)
    return (
      <>
        <p className="text-text-secondary">{copy.projectCreated(projectName(project.name, t))}</p>
        {children(project)}
      </>
    );
  if (problem === null)
    return (
      <div role="status">
        <span className="sr-only">{copy.projectLoading}</span>
        <Skeleton kind="text-block" />
      </div>
    );
  return (
    <Banner
      role="alert"
      variant="error"
      title={problem === "missing" ? copy.projectMissing : copy.projectLoadFailed}
    >
      <Button
        size="md"
        className="mt-ui-8"
        onClick={problem === "missing" ? onDiscard : () => setAttempt((value) => value + 1)}
      >
        {problem === "missing" ? copy.startAnother : t.common.retry}
      </Button>
    </Banner>
  );
}

function WizardActions({
  onBack,
  nextLabel,
  onNext,
  submit = false,
  loading = false,
}: {
  onBack: (() => void) | null;
  nextLabel: string;
  onNext?: () => void;
  submit?: boolean;
  loading?: boolean;
}) {
  const t = useMessages();
  return (
    <div className="mt-ui-12 flex flex-wrap items-center justify-between gap-ui-8">
      <Button asChild variant="ghost" size="md">
        <a href="/">{t.newProject.cancel}</a>
      </Button>
      <div className="flex flex-wrap gap-ui-8">
        {onBack ? (
          <Button variant="secondary" size="md" onClick={onBack} disabled={loading}>
            {t.common.back}
          </Button>
        ) : null}
        <Button
          type={submit ? "submit" : "button"}
          variant="primary"
          size="md"
          loading={loading}
          onClick={submit ? undefined : onNext}
        >
          {nextLabel}
        </Button>
      </div>
    </div>
  );
}
