"use client";

import { useEffect, useRef, useState } from "react";
import type { ProjectApi, ProjectRecord } from "../project-contract";
import { autoDir, localizeWorkspaceMessage, projectName, useMessages } from "./i18n";
import { Button } from "./ui/button";
import { Progress } from "./ui/progress";

const inputClass =
  "ui-body mt-ui-4 block min-h-ui-44 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary aria-invalid:border-status-danger-text";

/**
 * Skippable first-run setup (Figma A/12–A/15). Progress is not stored anywhere: the API has no
 * setup state, and the page says so. Creating the first project uses the live Project API.
 */
export function Onboarding({ api, demoEnabled }: { api: ProjectApi; demoEnabled: boolean }) {
  const t = useMessages();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<ProjectRecord | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);

  async function createProject() {
    if (name.trim().length === 0) {
      setError(t.dashboard.nameRequired);
      document.getElementById("onboarding-name")?.focus();
      return;
    }
    setPending(true);
    setError(null);
    const result = await api.createProject(name.trim());
    setPending(false);
    if (!result.ok) {
      setError(
        result.status === 401
          ? t.dashboard.signInRequired
          : localizeWorkspaceMessage(result.message, t.language),
      );
      return;
    }
    setCreated(result.data);
    setStep(2);
  }

  const steps = t.onboarding.steps;
  const titles = [
    t.onboarding.welcomeTitle,
    t.onboarding.projectTitle,
    t.onboarding.uploadTitle,
    t.onboarding.demoTitle,
  ];
  const next = () => setStep((value) => Math.min(value + 1, 3));
  const back = () => setStep((value) => Math.max(value - 1, 0));

  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <div className="mx-auto grid max-w-3xl gap-ui-20">
        <div className="flex flex-wrap items-end justify-between gap-ui-12">
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{t.onboarding.title}</h1>
          <Button asChild variant="ghost" size="md">
            <a href="/">{t.onboarding.skip}</a>
          </Button>
        </div>
        <p className="text-sm text-text-secondary">{t.onboarding.progressNote}</p>
        <Progress
          kind="stepper"
          label={t.onboarding.title}
          stages={[...steps]}
          currentStage={step}
          statusLabels={t.common.stepStatus}
        />
        <section
          aria-labelledby="onboarding-step"
          className="grid gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-20"
        >
          <h2
            id="onboarding-step"
            ref={heading}
            tabIndex={-1}
            className="text-latin-heading-2 font-semibold outline-none"
          >
            {titles[step]}
          </h2>
          {step === 0 ? (
            <>
              <p className="text-text-secondary">{t.onboarding.welcomeBody}</p>
              <div className="flex flex-wrap gap-ui-8">
                <Button variant="primary" size="md" onClick={next}>
                  {t.common.next}
                </Button>
              </div>
            </>
          ) : null}
          {step === 1 ? (
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void createProject();
              }}
              className="grid gap-ui-4"
            >
              <p className="text-text-secondary">{t.onboarding.projectBody}</p>
              <label htmlFor="onboarding-name" className="ui-label mt-ui-8 block">
                {t.dashboard.nameLabel}
              </label>
              <input
                id="onboarding-name"
                value={name}
                dir={autoDir(name)}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                required
                aria-invalid={error !== null}
                aria-describedby={error ? "onboarding-error" : undefined}
                className={inputClass}
              />
              {error ? (
                <p
                  id="onboarding-error"
                  role="alert"
                  className="ui-caption overflow-anywhere text-status-danger-text"
                >
                  {error}
                </p>
              ) : null}
              <div className="mt-ui-12 flex flex-wrap gap-ui-8">
                <Button variant="secondary" size="md" onClick={back} disabled={pending}>
                  {t.common.back}
                </Button>
                <Button variant="ghost" size="md" onClick={next} disabled={pending}>
                  {t.onboarding.later}
                </Button>
                <Button type="submit" variant="primary" size="md" loading={pending}>
                  {t.onboarding.createAndContinue}
                </Button>
              </div>
            </form>
          ) : null}
          {step === 2 ? (
            <>
              {created ? (
                <p role="status" className="overflow-anywhere text-status-success-text">
                  {t.onboarding.created(projectName(created.name, t))}
                </p>
              ) : null}
              <p className="text-text-secondary">{t.onboarding.uploadBody}</p>
              <div className="flex flex-wrap gap-ui-8">
                <Button variant="secondary" size="md" onClick={back}>
                  {t.common.back}
                </Button>
                <Button asChild variant="ghost" size="md">
                  <a href={created ? `/projects/${encodeURIComponent(created.id)}` : "/"}>
                    {created ? t.onboarding.openProject : t.onboarding.openProjects}
                  </a>
                </Button>
                <Button variant="primary" size="md" onClick={next}>
                  {t.common.next}
                </Button>
              </div>
            </>
          ) : null}
          {step === 3 ? (
            <>
              <p className="text-text-secondary">
                {demoEnabled ? t.onboarding.demoBody : t.onboarding.demoUnavailable}
              </p>
              <div className="flex flex-wrap gap-ui-8">
                <Button variant="secondary" size="md" onClick={back}>
                  {t.common.back}
                </Button>
                {demoEnabled ? (
                  <Button asChild variant="ghost" size="md">
                    <a href="/demo">{t.welcome.exploreDemo}</a>
                  </Button>
                ) : null}
                <Button asChild variant="primary" size="md">
                  <a href="/">{t.onboarding.finish}</a>
                </Button>
              </div>
            </>
          ) : null}
        </section>
      </div>
    </main>
  );
}
