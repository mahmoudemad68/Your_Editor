"use client";

import { useMessages } from "../i18n";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { ScenarioTitle } from "./scenario-title";

/** Demo entry page: explains the demo and lets the visitor choose a sample scenario. */
export function DemoEntry({ scenarios }: { scenarios: readonly DemoScenarioSummary[] }) {
  const t = useMessages();
  const languages: Record<string, string> = { en: t.demo.spokenEnglish, ar: t.demo.spokenArabic };
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-5xl min-w-0 px-4 py-8 md:px-8"
    >
      <h1 className="text-2xl font-semibold tracking-tight">{t.demo.entryTitle}</h1>
      <p className="mt-2 max-w-prose text-muted">{t.demo.entryBody}</p>
      <h2 className="mt-8 text-lg font-semibold">{t.demo.scenarios}</h2>
      <ul className="mt-4 grid gap-4 md:grid-cols-2">
        {scenarios.map((scenario) => (
          <li
            key={scenario.scenarioId}
            className="flex min-w-0 flex-col rounded-lg border border-line bg-panel p-4"
          >
            <h3 className="overflow-anywhere font-semibold">
              <ScenarioTitle scenario={scenario} />
            </h3>
            <p className="mt-1 text-sm text-muted" lang="en" dir="auto">
              {scenario.description}
            </p>
            <p className="mt-2 text-xs text-muted">
              {t.demo.spokenLanguage}{" "}
              {scenario.languages
                .map((tag) => languages[tag] ?? tag)
                .join(t.demo.spokenConjunction)}
            </p>
            <p className="mt-1 text-xs text-muted" lang="en" dir="auto">
              {scenario.provenance.note}
            </p>
            <p className="mt-ui-16 flex flex-wrap items-center gap-ui-12">
              <a
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/editor`}
                className="inline-flex min-h-ui-44 items-center rounded-6 bg-accent px-ui-16 font-medium text-accent-ink"
              >
                {t.demo.open}
                <span className="sr-only">
                  : <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                href={`/demo/workspaces/${encodeURIComponent(scenario.scenarioId)}`}
                className="inline-flex min-h-ui-44 items-center rounded-6 border border-line px-ui-16 font-medium"
              >
                {t.demo.openWorkspace}
                <span className="sr-only">
                  : <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                className="inline-flex min-h-ui-36 items-center underline underline-offset-4"
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/media`}
              >
                {t.demo.mediaLibrary}
                <span className="sr-only">
                  {" "}
                  {t.demo.forScenario} <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                className="inline-flex min-h-ui-36 items-center underline underline-offset-4"
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/runs`}
              >
                {t.demo.runHistory}
                <span className="sr-only">
                  {" "}
                  {t.demo.forScenario} <ScenarioTitle scenario={scenario} />
                </span>
              </a>
            </p>
          </li>
        ))}
      </ul>
    </main>
  );
}
