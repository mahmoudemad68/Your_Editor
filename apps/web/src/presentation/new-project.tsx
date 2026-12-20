"use client";

import { CircleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ProjectApi } from "../project-contract";
import { autoDir, localizeWorkspaceMessage, useMessages } from "./i18n";
import { displayText } from "./text/display-text";
import { CreativeDefaults } from "./project-screen";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Progress } from "./ui/progress";

const inputClass =
  "ui-body mt-ui-4 block min-h-ui-44 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary aria-invalid:border-status-danger-text";

/**
 * New project wizard (Figma B/19–B/23). Only the name is sent to the Project API; the creative
 * setup step is a labelled demo-only preview because the live API stores no creative settings.
 */
export function NewProjectWizard({
  api,
  navigate = (path) => window.location.assign(path),
  projectHref = (id) => `/projects/${encodeURIComponent(id)}`,
  cancelHref = "/",
}: {
  api: ProjectApi;
  navigate?: (path: string) => void;
  projectHref?: (id: string) => string;
  cancelHref?: string;
}) {
  const t = useMessages();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus();
  }, [step]);

  function next() {
    if (step === 0) {
      if (name.trim().length === 0) {
        setNameError(t.dashboard.nameRequired);
        document.getElementById("new-project-name")?.focus();
        return;
      }
      setNameError(null);
    }
    setStep((value) => Math.min(value + 1, 2));
  }

  async function create() {
    setPending(true);
    setCreateError(null);
    const result = await api.createProject(name.trim());
    setPending(false);
    if (!result.ok) {
      setCreateError(
        result.status === 401
          ? t.dashboard.signInRequired
          : localizeWorkspaceMessage(result.message, t.language),
      );
      return;
    }
    navigate(projectHref(result.data.id));
  }

  const titles = [t.newProject.steps[0], t.newProject.steps[1], t.newProject.steps[2]];

  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <div className="mx-auto grid max-w-3xl gap-ui-24">
        <div>
          <p className="text-sm text-text-secondary">{t.newProject.stepOf(step + 1, 3)}</p>
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{t.newProject.title}</h1>
        </div>
        <Progress
          kind="stepper"
          label={t.newProject.title}
          stages={titles.map((title) => title ?? "")}
          currentStage={step}
          statusLabels={t.common.stepStatus}
        />
        <section
          aria-labelledby="wizard-step"
          className="grid gap-ui-16 rounded-12 border border-border-default bg-surface p-ui-20"
        >
          <h2
            id="wizard-step"
            ref={heading}
            tabIndex={-1}
            className="text-latin-heading-2 font-semibold outline-none"
          >
            {titles[step]}
          </h2>
          {step === 0 ? (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                next();
              }}
              className="grid gap-ui-4"
            >
              <p className="text-text-secondary">{t.newProject.nameIntro}</p>
              <label htmlFor="new-project-name" className="ui-label mt-ui-8 block">
                {t.dashboard.nameLabel}
              </label>
              <input
                id="new-project-name"
                value={name}
                dir={autoDir(name)}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                required
                enterKeyHint="next"
                aria-invalid={nameError !== null}
                aria-describedby={
                  nameError ? "new-project-help new-project-error" : "new-project-help"
                }
                className={inputClass}
              />
              <p id="new-project-help" className="ui-caption text-text-secondary">
                {t.newProject.nameHelp}
              </p>
              {nameError ? (
                <p
                  id="new-project-error"
                  role="alert"
                  className="ui-caption text-status-danger-text"
                >
                  {nameError}
                </p>
              ) : null}
              <WizardActions
                cancelHref={cancelHref}
                onBack={null}
                nextLabel={t.common.next}
                submit
              />
            </form>
          ) : null}
          {step === 1 ? (
            <div className="grid gap-ui-16">
              <p className="text-text-secondary">{t.newProject.setupIntro}</p>
              <CreativeDefaults live={false} />
              <WizardActions
                cancelHref={cancelHref}
                onBack={() => setStep(0)}
                nextLabel={t.common.next}
                onNext={next}
              />
            </div>
          ) : null}
          {step === 2 ? (
            <div className="grid gap-ui-16">
              <p className="text-text-secondary">{t.newProject.reviewIntro}</p>
              <dl className="grid gap-ui-8 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <dt className="text-text-secondary">{t.newProject.nameRow}</dt>
                <dd className="overflow-anywhere font-semibold">
                  <bdi dir="auto">{displayText(name.trim())}</bdi>
                </dd>
                <dt className="text-text-secondary">{t.newProject.setupRow}</dt>
                <dd>
                  <Badge tone="warning">{t.newProject.setupNotSaved}</Badge>
                </dd>
              </dl>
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
                    <strong className="block">{t.newProject.createError}</strong>
                    {createError}
                  </span>
                </div>
              ) : null}
              <WizardActions
                cancelHref={cancelHref}
                onBack={() => setStep(1)}
                nextLabel={pending ? t.newProject.creating : t.newProject.create}
                onNext={() => void create()}
                loading={pending}
              />
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function WizardActions({
  cancelHref,
  onBack,
  nextLabel,
  onNext,
  submit = false,
  loading = false,
}: {
  cancelHref: string;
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
        <a href={cancelHref}>{t.newProject.cancel}</a>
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
